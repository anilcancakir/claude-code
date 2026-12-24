import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { existsSync, readFileSync, statSync, watch } from "node:fs";
import type { Dirent, FSWatcher, Stats } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Largest header block accepted before the parser gives up on framing, in bytes. */
export const MAX_HEADER_BYTES: number = 64 * 1024;

/** Largest declared body accepted before the parser gives up on framing, in bytes. */
export const MAX_BODY_BYTES: number = 64 * 1024 * 1024;

const HEADER_TERMINATOR: string = "\r\n\r\n";
const DIRECTORY_DEBOUNCE_MS: number = 150;
const WATCH_BATCH_MS: number = 300;
const LOG_PREFIX: string = "[ac-lsp-proxy]";

/**
 * One unit of client input. A `message` is a complete frame whose `raw` bytes are exactly what
 * arrived (header and body); a `raw` event carries bytes forwarded without framing once the parser
 * has fallen back to passthrough.
 */
export type FrameEvent =
    | { kind: "message"; raw: Buffer; body: Buffer }
    | { kind: "raw"; raw: Buffer };

/**
 * Incremental `Content-Length` framing parser for one byte stream.
 *
 * Contract: every byte pushed comes back out exactly once, in order, either inside a `message`
 * event or a `raw` event, except the tail of an incomplete frame, which `drain` hands back.
 * On a malformed header or one past the caps it switches to raw passthrough for good and records
 * the reason in `failure`; it never throws and never withholds bytes after that point.
 */
export class FrameParser {
    /** Why framing was abandoned, set once when the parser enters passthrough. */
    public failure: string | undefined;

    private chunks: Buffer[] = [];
    private length: number = 0;
    private frameLength: number | undefined;
    private bodyStart: number = 0;

    public push(chunk: Buffer): FrameEvent[] {
        if (this.failure !== undefined) {
            return [
                {
                    kind: "raw",
                    raw: chunk,
                },
            ];
        }

        this.chunks.push(chunk);
        this.length += chunk.length;
        const events: FrameEvent[] = [];

        // Concatenation is deferred until a whole frame is buffered so a large body arriving in many
        // chunks is copied once rather than once per chunk.
        while (this.length > 0 && (this.frameLength === undefined || this.length >= this.frameLength)) {
            const buffer = this.collapse();

            if (this.frameLength === undefined) {
                const failure = this.readHeader(buffer);
                if (failure !== undefined) {
                    return [...events, this.abandon(failure)];
                }
                if (this.frameLength === undefined) {
                    break;
                }
                continue;
            }

            events.push({
                kind: "message",
                raw: buffer.subarray(0, this.frameLength),
                body: buffer.subarray(this.bodyStart, this.frameLength),
            });
            const rest = buffer.subarray(this.frameLength);
            this.chunks = rest.length > 0 ? [rest] : [];
            this.length = rest.length;
            this.frameLength = undefined;
        }

        return events;
    }

    /** Returns and forgets the buffered bytes of an incomplete frame, for forwarding at end of input. */
    public drain(): Buffer {
        const rest = this.collapse();
        this.chunks = [];
        this.length = 0;
        this.frameLength = undefined;
        return rest;
    }

    /** Sets `frameLength` when a full header is buffered; returns a failure reason when it is unusable. */
    private readHeader(buffer: Buffer): string | undefined {
        const end = buffer.indexOf(HEADER_TERMINATOR);
        if (end === -1) {
            return buffer.length > MAX_HEADER_BYTES ? "header block exceeds 64 KiB" : undefined;
        }
        if (end > MAX_HEADER_BYTES) {
            return "header block exceeds 64 KiB";
        }

        let contentLength: number | undefined;
        for (const line of buffer.subarray(0, end).toString("latin1").split("\r\n")) {
            const colon = line.indexOf(":");
            if (colon === -1) {
                return `malformed header line "${line.slice(0, 80)}"`;
            }
            if (line.slice(0, colon).trim().toLowerCase() !== "content-length") {
                continue;
            }
            const value = line.slice(colon + 1).trim();
            if (!/^\d+$/.test(value)) {
                return `malformed Content-Length "${value.slice(0, 80)}"`;
            }
            contentLength = Number(value);
        }

        if (contentLength === undefined) {
            return "header block without Content-Length";
        }
        if (contentLength > MAX_BODY_BYTES) {
            return "body exceeds 64 MiB";
        }

        this.bodyStart = end + HEADER_TERMINATOR.length;
        this.frameLength = this.bodyStart + contentLength;
        return undefined;
    }

    private abandon(reason: string): FrameEvent {
        this.failure = reason;
        return {
            kind: "raw",
            raw: this.drain(),
        };
    }

    private collapse(): Buffer {
        if (this.chunks.length !== 1) {
            this.chunks = [Buffer.concat(this.chunks, this.length)];
        }
        return this.chunks[0]!;
    }
}

/** Wraps a JSON body in one `Content-Length` frame, so a single `write` carries a whole message. */
export function frameMessage(body: string): Buffer {
    const bytes = Buffer.from(body, "utf8");
    return Buffer.concat([
        Buffer.from(`Content-Length: ${bytes.length}${HEADER_TERMINATOR}`, "latin1"),
        bytes,
    ]);
}

/** LSP position: zero-based line and UTF-16 code unit offset, which is a JS string index. */
interface Position {
    line: number;
    character: number;
}

/** One `contentChanges` entry: a range edit, or a full replacement when `range` is absent. */
export interface ContentChange {
    range?: {
        start: Position;
        end: Position;
    };
    text: string;
}

/**
 * Applies a `didChange` change list in order. Line breaks are `\n`, `\r\n` or `\r` as LSP defines;
 * a character past the line end clamps to the line end and a line past the end clamps to the text end.
 */
export function applyContentChanges(text: string, changes: ContentChange[]): string {
    let current = text;
    for (const change of changes) {
        if (change.range === undefined) {
            current = change.text;
            continue;
        }
        const start = offsetAt(current, change.range.start);
        const end = offsetAt(current, change.range.end);
        current = current.slice(0, start) + change.text + current.slice(Math.max(start, end));
    }
    return current;
}

function offsetAt(text: string, position: Position): number {
    let lineStart = 0;
    for (let line = 0; line < position.line; line++) {
        const breakAt = nextLineBreak(text, lineStart);
        if (breakAt === -1) {
            return text.length;
        }
        lineStart = breakAt + (text.startsWith("\r\n", breakAt) ? 2 : 1);
    }
    const lineEnd = nextLineBreak(text, lineStart);
    const limit = lineEnd === -1 ? text.length : lineEnd;
    return Math.min(lineStart + Math.max(position.character, 0), limit);
}

function nextLineBreak(text: string, from: number): number {
    for (let index = from; index < text.length; index++) {
        const code = text.charCodeAt(index);
        if (code === 10 || code === 13) {
            return index;
        }
    }
    return -1;
}

/** Last observed modification time (ms) and size (bytes) of a file. */
export interface FileStamp {
    mtimeMs: number;
    size: number;
}

/**
 * A document the client holds open. `path` is set only for `file:` URIs; `stamp` is the disk state
 * at the last sweep that looked, undefined until the first one, so the first sweep always reads.
 */
export interface TrackedDocument {
    uri: string;
    path: string | undefined;
    /** As the client's didOpen named it, so a restarted server can be sent the same didOpen. */
    languageId: string;
    text: string;
    version: number;
    stamp: FileStamp | undefined;
}

/** The subset of a JSON-RPC message the proxy reads; every field is optional because nothing is validated. */
export interface ClientMessage {
    id?: unknown;
    method?: unknown;
    params?: any;
    result?: unknown;
}

/**
 * The client's view of open documents, rebuilt from the didOpen, didChange and didClose it sends.
 * `version` is the highest version seen from the client or from a synthetic didChange, so a
 * synthetic version is always above anything the server has been told.
 */
export class DocumentTable {
    private readonly documents: Map<string, TrackedDocument> = new Map();

    public apply(message: ClientMessage): void {
        const textDocument = message.params?.textDocument;
        const uri: unknown = textDocument?.uri;
        if (typeof uri !== "string") {
            return;
        }

        switch (message.method) {
            case "textDocument/didOpen":
                this.documents.set(uri, {
                    uri,
                    path: filePathOf(uri),
                    languageId: String(textDocument.languageId ?? ""),
                    text: String(textDocument.text ?? ""),
                    version: Number(textDocument.version ?? 0),
                    stamp: undefined,
                });
                return;
            case "textDocument/didChange": {
                const document = this.documents.get(uri);
                if (document === undefined) {
                    return;
                }
                document.text = applyContentChanges(document.text, message.params.contentChanges ?? []);
                document.version = Math.max(document.version, Number(textDocument.version ?? 0));
                // The stamp belongs to the text the last sweep read; the client's text replaces it, so
                // the next sweep has to read again even if the disk has not moved since.
                document.stamp = undefined;
                return;
            }
            case "textDocument/didClose":
                this.documents.delete(uri);
                return;
        }
    }

    public get(uri: string): TrackedDocument | undefined {
        return this.documents.get(uri);
    }

    public all(): IterableIterator<TrackedDocument> {
        return this.documents.values();
    }

    /** Parent directories of every open `file:` document, which is the set the idle watchers cover. */
    public directories(): Set<string> {
        const directories = new Set<string>();
        for (const document of this.documents.values()) {
            if (document.path !== undefined) {
                directories.add(dirname(document.path));
            }
        }
        return directories;
    }
}

const DOCUMENT_SYNC_METHODS: ReadonlySet<unknown> = new Set([
    "textDocument/didOpen",
    "textDocument/didChange",
    "textDocument/didClose",
]);

/**
 * The URI a client message sets the text of, which the sweep must leave alone because the message is
 * itself the newer word on that document. A request such as hover names a URI without carrying its
 * text, so it returns undefined there: that document is exactly the one that has to be synced first.
 */
export function syncedUri(message: ClientMessage): string | undefined {
    const uri: unknown = message.params?.textDocument?.uri;
    return DOCUMENT_SYNC_METHODS.has(message.method) && typeof uri === "string" ? uri : undefined;
}

const EDIT_METHODS: ReadonlySet<unknown> = new Set([
    ...DOCUMENT_SYNC_METHODS,
    "textDocument/didSave",
]);

/** The URI of a document the client just opened, changed, saved or closed: activity in its project. */
export function editedUri(message: ClientMessage): string | undefined {
    const uri: unknown = message.params?.textDocument?.uri;
    return EDIT_METHODS.has(message.method) && typeof uri === "string" ? uri : undefined;
}

function filePathOf(uri: string): string | undefined {
    return uri.startsWith("file:") ? fileURLToPath(uri) : undefined;
}

/** Disk access for the sweep. `undefined` means the file is gone or unreadable; the sweep then sends nothing. */
export interface SweepDeps {
    stat(path: string): FileStamp | undefined;
    readText(path: string): string | undefined;
}

/** Narrows a sweep: `skipUri` is the document the current client message sets, `directory` a watcher's directory. */
export interface SweepOptions {
    skipUri?: string;
    directory?: string;
    /** Called with the URI of each document the sweep sends a didChange for. */
    onChange?: (uri: string) => void;
}

/**
 * Brings the server's copy of every open document in line with the disk.
 *
 * Returns JSON bodies of full-text `textDocument/didChange` notifications, one per document whose
 * disk text differs from the tracked text, and updates the table to match. A file is read only when
 * its mtime or size moved since the last look, so an idle sweep costs one stat per document.
 */
export function sweepDocuments(table: DocumentTable, deps: SweepDeps, options: SweepOptions): string[] {
    const bodies: string[] = [];
    for (const document of table.all()) {
        if (document.path === undefined || document.uri === options.skipUri) {
            continue;
        }
        if (options.directory !== undefined && dirname(document.path) !== options.directory) {
            continue;
        }

        // 1. A matching stamp means the disk has not moved since the last look.
        const stamp = deps.stat(document.path);
        if (stamp === undefined || sameStamp(stamp, document.stamp)) {
            continue;
        }
        document.stamp = stamp;

        // 2. A touched but identical file (a formatter with nothing to change, the same blob checked out) is no news.
        const text = deps.readText(document.path);
        if (text === undefined || text === document.text) {
            continue;
        }

        // 3. Full text, no range: Dart and intelephense both accept it and neither checks versions.
        document.text = text;
        document.version += 1;
        options.onChange?.(document.uri);
        bodies.push(JSON.stringify({
            jsonrpc: "2.0",
            method: "textDocument/didChange",
            params: {
                textDocument: {
                    uri: document.uri,
                    version: document.version,
                },
                contentChanges: [
                    {
                        text,
                    },
                ],
            },
        }));
    }
    return bodies;
}

function sameStamp(current: FileStamp, previous: FileStamp | undefined): boolean {
    return previous !== undefined && previous.mtimeMs === current.mtimeMs && previous.size === current.size;
}

/**
 * `FileChangeType` from the LSP specification. A const object rather than an `enum` because the
 * integration test runs this file under Node's type stripping, which rejects enums.
 */
export const FileChangeType = {
    Created: 1,
    Changed: 2,
    Deleted: 3,
} as const;

export type FileChangeType = (typeof FileChangeType)[keyof typeof FileChangeType];

/** Path segments under which a change is never reported: tool caches, build output and other checkouts. */
const IGNORED_SEGMENTS: ReadonlySet<string> = new Set([
    ".git",
    "node_modules",
    ".dart_tool",
    "build",
    "storage",
    ".idea",
    ".worktrees",
]);

/** Adjacent segment pairs that are ignored; `vendor/composer` is regenerated wholesale by every install. */
const IGNORED_SEQUENCES: readonly (readonly [string, string])[] = [
    [
        ".claude",
        "worktrees",
    ],
    [
        ".ac",
        "worktrees",
    ],
    [
        "vendor",
        "composer",
    ],
];

/** Whether a path relative to the watched root lies in an ignored directory; a directory walk prunes on it. */
export function isIgnoredPath(relativePath: string): boolean {
    const segments = relativePath.split(/[\\/]/);
    for (let index = 0; index < segments.length; index++) {
        const segment = segments[index]!;
        if (IGNORED_SEGMENTS.has(segment)) {
            return true;
        }
        if (IGNORED_SEQUENCES.some(([first, second]) => segment === first && segments[index + 1] === second)) {
            return true;
        }
    }
    return false;
}

/** Whether a path relative to the watched root is worth a `didChangeWatchedFiles` entry. */
export function isReportablePath(relativePath: string, extensions: readonly string[]): boolean {
    return extensions.some((extension) => relativePath.endsWith(extension)) && !isIgnoredPath(relativePath);
}

/**
 * Whether a watch failure means the process or the kernel is out of watch handles (`EMFILE`,
 * `ENOSPC` for inotify's `max_user_watches`), as opposed to one directory being gone or unreadable.
 */
export function isWatchLimitError(error: unknown): boolean {
    const code: unknown = (error as NodeJS.ErrnoException | undefined)?.code;
    return code === "EMFILE" || code === "ENOSPC";
}

/** Logs `message` under `key` at most once per process. */
export type OnceLogger = (key: string, message: string) => void;

/**
 * Watches a directory tree with one non-recursive `fs.watch` per directory, for platforms where
 * Node's `recursive: true` is not a single kernel handle (Linux walks the tree synchronously, arms a
 * watch per directory or per file including ignored trees, and leaks the armed ones when a watch
 * throws mid-walk).
 *
 * Contract: the walk is asynchronous, one `readdir` per directory, so it never blocks the relay.
 * Ignored directories are pruned before descending and symlinked directories are not followed.
 * `onEvent` receives the event name and the absolute path. A directory that appears later is walked
 * and every file found inside it is reported as a `rename`, since its files may predate its watch.
 * A watch that fails because a directory vanished or is unreadable skips that directory only; on
 * `EMFILE` or `ENOSPC` no further watches are added, the ones armed stay, and the failure is logged once.
 */
export class DirectoryTreeWatcher {
    private readonly root: string;
    private readonly onEvent: (eventType: string, path: string) => void;
    private readonly log: OnceLogger;
    private readonly watchers: Map<string, FSWatcher> = new Map();
    private exhausted: boolean = false;
    private closed: boolean = false;

    public constructor(root: string, onEvent: (eventType: string, path: string) => void, log: OnceLogger) {
        this.root = root;
        this.onEvent = onEvent;
        this.log = log;
    }

    /** Walks the tree from the root; resolves once every directory found so far is watched. */
    public start(): Promise<void> {
        return this.walk(this.root, false);
    }

    public watchedDirectories(): string[] {
        return [...this.watchers.keys()];
    }

    public close(): void {
        this.closed = true;
        for (const watcher of this.watchers.values()) {
            watcher.close();
        }
        this.watchers.clear();
    }

    private async walk(start: string, announceFiles: boolean): Promise<void> {
        const queue: string[] = [
            start,
        ];
        for (let directory = queue.shift(); directory !== undefined; directory = queue.shift()) {
            if (this.closed || this.exhausted || this.watchers.has(directory) || !this.watchDirectory(directory)) {
                continue;
            }

            let entries: Dirent[];
            try {
                entries = await readdir(directory, {
                    withFileTypes: true,
                });
            } catch (error) {
                this.log("tree-readdir", `skipping an unreadable directory ${directory}: ${errorMessage(error)}`);
                continue;
            }

            for (const entry of entries) {
                const path = join(directory, entry.name);
                if (entry.isDirectory() && !isIgnoredPath(relative(this.root, path))) {
                    queue.push(path);
                } else if (announceFiles && entry.isFile() && !this.closed) {
                    this.onEvent("rename", path);
                }
            }
        }
    }

    /** Arms one directory's watch; returns false when it could not be armed. */
    private watchDirectory(directory: string): boolean {
        try {
            const watcher = watch(directory, (eventType, filename) => {
                if (filename !== null) {
                    this.handleEvent(eventType, join(directory, filename));
                }
            });
            watcher.on("error", (error) => this.handleWatchFailure(directory, error));
            this.watchers.set(directory, watcher);
            return true;
        } catch (error) {
            this.handleWatchFailure(directory, error);
            return false;
        }
    }

    private handleEvent(eventType: string, path: string): void {
        if (this.closed) {
            return;
        }
        this.onEvent(eventType, path);
        if (eventType !== "rename" || isIgnoredPath(relative(this.root, path))) {
            return;
        }

        let stats: Stats | undefined;
        try {
            stats = statSync(path, {
                throwIfNoEntry: false,
            });
        } catch (error) {
            this.log("tree-stat", `cannot tell whether ${path} is a new directory: ${errorMessage(error)}`);
            return;
        }
        if (stats?.isDirectory() === true) {
            void this.walk(path, true);
            return;
        }
        if (stats === undefined) {
            this.forget(path);
        }
    }

    /** Closes the watches of a directory that is gone, and of everything that was under it. */
    private forget(path: string): void {
        for (const [directory, watcher] of this.watchers) {
            if (directory === path || directory.startsWith(`${path}${sep}`)) {
                watcher.close();
                this.watchers.delete(directory);
            }
        }
    }

    private handleWatchFailure(directory: string, error: unknown): void {
        this.watchers.get(directory)?.close();
        this.watchers.delete(directory);
        if (isWatchLimitError(error)) {
            this.exhausted = true;
            this.log(
                "tree-limit",
                `out of watch handles, no further workspace directories watched: ${errorMessage(error)}`,
            );
            return;
        }
        this.log("tree-skip", `skipping a directory that cannot be watched ${directory}: ${errorMessage(error)}`);
    }
}

/** Maps an `fs.watch` event onto an LSP change type; `exists` is checked when the event arrives. */
export function watchEventType(eventType: string, exists: boolean): FileChangeType {
    if (!exists) {
        return FileChangeType.Deleted;
    }
    return eventType === "rename" ? FileChangeType.Created : FileChangeType.Changed;
}

/** Collects watched-file changes for one notification; a URI recorded twice keeps its latest type. */
export class WatchedFileBatch {
    private readonly changes: Map<string, FileChangeType> = new Map();

    public record(uri: string, type: FileChangeType): void {
        this.changes.set(uri, type);
    }

    /** Returns the batch in first-seen order and starts a new one. */
    public take(): { uri: string; type: FileChangeType }[] {
        const changes = [...this.changes].map(([uri, type]) => ({
            uri,
            type,
        }));
        this.changes.clear();
        return changes;
    }

    public get size(): number {
        return this.changes.size;
    }
}

/** Picks the directory to watch from `initialize` params: first workspace folder, then `rootUri`, then the cwd. */
export function resolveWorkspaceRoot(params: any, cwd: string): string {
    const candidates: unknown[] = [
        params?.workspaceFolders?.[0]?.uri,
        params?.rootUri,
    ];
    for (const candidate of candidates) {
        if (typeof candidate === "string" && candidate.startsWith("file:")) {
            return fileURLToPath(candidate);
        }
    }
    return cwd;
}

/**
 * The `initialize` params re-rooted at the project that holds their workspace root (see `findProjectRoot`),
 * or undefined when the root already is one or has no `.git` above it. Claude Code roots a server at the
 * session's working directory, which drifts into a package or a plan directory after a `cd`: a server
 * rooted there indexes that subtree alone and reports the rest of the application as undefined. A
 * repository at `home` (a dotfiles checkout) is never a root: it would index the whole home directory.
 */
export function rootAtProject(params: any, cwd: string, exists: (path: string) => boolean, home: string = homedir()): any {
    const root = resolveWorkspaceRoot(params, cwd);
    const project = projectOfDirectory(root, exists);
    if (project === root || project === home || project === dirname(project)) {
        return undefined;
    }
    const uri = pathToFileURL(project).href;
    return {
        ...params,
        rootUri: uri,
        rootPath: project,
        workspaceFolders: [{ uri, name: basename(project) }],
    };
}

/** Turns `7`, `7.4` or `7.4.33` into the three-part form Intelephense compares against. */
function fullVersion(version: string): string {
    const parts = version.split(".");
    while (parts.length < 3) {
        parts.push("0");
    }
    return parts.join(".");
}

/** Orders two three-part versions numerically. */
function compareVersions(left: string, right: string): number {
    const a = left.split(".").map(Number);
    const b = right.split(".").map(Number);
    for (let index = 0; index < 3; index++) {
        const difference = (a[index] ?? 0) - (b[index] ?? 0);
        if (difference !== 0) {
            return difference;
        }
    }
    return 0;
}

/**
 * The PHP version a project targets, read from the text of its `composer.json`: `config.platform.php` when
 * set, since it pins the PHP the project runs on, else the lowest version `require.php` allows. A version
 * behind `<`, `<=` or `!=` is an upper bound or an exclusion, never the floor. Undefined when the manifest
 * names no lower bound; throws when the text is not JSON.
 */
export function composerPhpVersion(text: string): string | undefined {
    const manifest: unknown = JSON.parse(text);
    if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
        return undefined;
    }
    const { config, require } = manifest as { config?: any; require?: any };
    const candidates = [
        config?.platform?.php,
        require?.php,
    ];
    for (const constraint of candidates) {
        if (typeof constraint !== "string") {
            continue;
        }
        const floors = constraintFloors(constraint).sort(compareVersions);
        if (floors[0] !== undefined) {
            return floors[0];
        }
    }
    return undefined;
}

/**
 * Every version in a Composer constraint that is not an upper bound or an exclusion, in three-part form. A
 * token is read up to its third number, so a stability or distribution suffix (`7.4.0-beta1`, `^8.0@RC2`,
 * `8.1.2-1ubuntu2.14`) never reads as a version of its own; an operator written apart (`< 8.0`) still binds
 * to the version after it.
 */
function constraintFloors(constraint: string): string[] {
    const floors: string[] = [];
    let pendingOperator: string | undefined;
    for (const token of constraint.split(/[\s,|]+/)) {
        if (/^(<=?|>=?|!=|==?|\^|~)$/.test(token)) {
            pendingOperator = token;
            continue;
        }
        const match = /^(<=?|>=?|!=|==?|\^|~)?v?(\d+(?:\.\d+){0,2})/.exec(token);
        const operator = match?.[1] ?? pendingOperator;
        pendingOperator = undefined;
        if (match === null || operator?.startsWith("<") || operator === "!=") {
            continue;
        }
        floors.push(fullVersion(match[2]!));
    }
    return floors;
}

/** Intelephense's own configuration directory, which holds its default `workspace` cache directory. */
export function intelephenseConfigHome(): string {
    const base = process.platform === "win32"
        ? process.env.APPDATA ?? homedir()
        : process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
    return join(base, "intelephense");
}

/**
 * `initialize` params whose `initializationOptions.storagePath` is a workspace cache directory for `version`
 * alone (`<configHome>/workspace-php-<version>`); undefined when the client chose a storage path. Intelephense
 * keys a workspace cache by its folders only and reads it back whatever the version, so an index built for
 * PHP 8.5 keeps PHP 8 functions defined after the project moves to 7.4.
 */
export function withPhpVersionStorage(params: any, version: string, configHome: string): any {
    const options = typeof params?.initializationOptions === "object" && params.initializationOptions !== null
        ? params.initializationOptions
        : {};
    if (options.storagePath !== undefined) {
        return undefined;
    }
    return {
        ...params,
        initializationOptions: {
            ...options,
            storagePath: join(configHome, `workspace-php-${version}`),
        },
    };
}

/** The `intelephense` settings section with `environment.phpVersion` added; undefined when it names one. */
function intelephenseWithPhpVersion(section: any, version: string): object | undefined {
    const settings = typeof section === "object" && section !== null ? section : {};
    const environment = settings.environment ?? {};
    if (environment.phpVersion !== undefined) {
        return undefined;
    }
    return {
        ...settings,
        environment: {
            ...environment,
            phpVersion: version,
        },
    };
}

/**
 * The client's answer to a server's `workspace/configuration` request with `intelephense.environment.phpVersion`
 * set to `version` in each `intelephense` or root section, every other setting kept; undefined when nothing
 * changes. Intelephense reads its settings from this answer alone once the client declares the configuration
 * capability (Claude Code does for a server with `settings`), and without a version it checks every project as
 * its newest PHP, so a PHP 8 function in a PHP 7.4 project goes unreported.
 */
export function configurationWithPhpVersion(items: unknown, result: unknown, version: string): unknown[] | undefined {
    if (!Array.isArray(items) || !Array.isArray(result) || items.length !== result.length) {
        return undefined;
    }
    let changed = false;
    const answered = result.map((value: any, index) => {
        const section: unknown = items[index]?.section;
        if (section === "intelephense") {
            const configured = intelephenseWithPhpVersion(value, version);
            changed ||= configured !== undefined;
            return configured ?? value;
        }
        if ((section === undefined || section === "") && typeof value === "object" && value !== null) {
            const configured = intelephenseWithPhpVersion(value.intelephense, version);
            changed ||= configured !== undefined;
            return configured === undefined ? value : { ...value, intelephense: configured };
        }
        return value;
    });
    return changed ? answered : undefined;
}

/** Quiet time a project needs before its held diagnostics are forwarded, in ms. */
export const DEFAULT_SETTLE_MS: number = 6000;

/** Longest a diagnostic set is held in a project that never goes quiet, in ms. */
export const DEFAULT_MAX_HOLD_MS: number = 300_000;

/** The `textDocument/publishDiagnostics` params the gate reads. */
export interface PublishedDiagnostics {
    uri?: unknown;
    diagnostics?: unknown;
}

/** Clock and disk access for the gate, injected so a test can drive time and the filesystem. */
export interface GateDeps {
    now(): number;
    fileExists(path: string): boolean;
    projectOf(path: string): string;
}

interface HeldDiagnostics {
    raw: Buffer;
    path: string;
    project: string;
    firstHeld: number;
    lastOffer: number;
}

/**
 * The nearest ancestor directory holding a `.git` entry (a directory in a checkout, a file in a
 * worktree), which is what separates one worktree's activity from another's; the file's own
 * directory when there is none.
 */
export function findProjectRoot(path: string, exists: (path: string) => boolean): string {
    let directory = dirname(path);
    for (;;) {
        if (exists(join(directory, ".git"))) {
            return directory;
        }
        const parent = dirname(directory);
        if (parent === directory) {
            return dirname(path);
        }
        directory = parent;
    }
}

/** `findProjectRoot` for a directory rather than a file: the directory itself counts. */
export function projectOfDirectory(directory: string, exists: (path: string) => boolean): string {
    return findProjectRoot(join(directory, "_"), exists);
}

/** One kind of diagnostic that costs an agent tokens and tells it nothing about its code. */
export interface NoiseRule {
    /** A diagnostic is matched by its code (compared as text), by its message, or by either. */
    codes?: readonly string[];
    message?: RegExp;
    /** A matched diagnostic whose message also matches this is kept: the real error a noisy code covers. */
    keep?: RegExp;
    /** The rule applies only while none of these entries exists in any ancestor directory of the file. */
    missing?: readonly string[];
    /** The rule applies only while at least one of these entries exists in an ancestor directory of the file. */
    requires?: readonly string[];
    /**
     * `missing` and `requires` look only from the file's directory up to its project root (`findProjectRoot`).
     * A server rooted at a worktree never sees the checkout above it, so that checkout's `vendor` must not count.
     */
    withinProject?: boolean;
    /** The rule applies only when some diagnostic of the same publish has a message matching this. */
    alongside?: RegExp;
    /**
     * The rule applies only to a file outside the project the server is rooted in, such as a worktree
     * opened from the main checkout: the server indexed the other project, so every symbol the file's own
     * tree defines is unknown to it.
     */
    foreignProject?: boolean;
}

/** An Intelephense type mismatch whose value is a builtin type, which no missing class hierarchy can explain. */
const PHP_BUILTIN_MISMATCH: RegExp = /\. Found '(?:int|float|string|bool|true|false|null|array|callable|iterable|object|mixed|void)'\.$/;

/** What the Dart analyzer reports about names it would have found behind a `package:` import that does not resolve. */
const DART_UNRESOLVED_CODES: readonly string[] = [
    "undefined_annotation",
    "undefined_class",
    "undefined_constructor_in_initializer",
    "undefined_function",
    "undefined_getter",
    "undefined_identifier",
    "undefined_method",
    "undefined_operator",
    "undefined_setter",
    "undefined_super_member",
    "cast_to_non_type",
    "const_initialized_with_non_constant_value",
    "creation_with_non_type",
    "extends_non_class",
    "implements_non_class",
    "mixin_of_non_class",
    "mixin_with_non_class_superclass",
    "non_type_as_type_argument",
    "non_type_in_catch_clause",
    "override_on_non_overriding_member",
    "super_formal_parameter_without_associated_named",
    "super_formal_parameter_without_associated_positional",
    "type_test_with_undefined_name",
];

/**
 * Rule sets chosen with `--profile`. Each names diagnostics that are symptoms of a missing environment
 * (dependencies never installed, a package never built) or false positives of the server, not of the code.
 */
export const NOISE_PROFILES: Readonly<Record<string, readonly NoiseRule[]>> = {
    // intelephense: a project that lists its dependencies (composer.json) but has no vendor directory yet,
    // such as a fresh git worktree before `composer install`, cannot resolve Laravel, PHPUnit or Carbon, so
    // every symbol from them is undefined. P1009 type, P1010 function, P1011 constant, P1012 class constant,
    // P1013 method, P1014 property. A project without composer.json has no dependencies to miss, so there
    // these stay real errors. Only the worktree's own tree counts: the main checkout above it has a vendor,
    // but a server rooted at the worktree cannot see it.
    // The same codes on a file outside the server's project (a worktree under .claude/worktrees, .ac/worktrees
    // or beside the checkout): the index holds the other project, so the worktree's own classes are undefined.
    // P1006 (type mismatch) goes with them when the value is a class: without the class's parents the server
    // reports `throw new` of a RuntimeException subclass as "Expected type 'Throwable'". A builtin value
    // (`Found 'string'`, `Found 'null'`) needs no hierarchy, so that mismatch stays a real error.
    php: [
        {
            codes: ["P1006", "P1009", "P1010", "P1011", "P1012", "P1013", "P1014"],
            keep: PHP_BUILTIN_MISMATCH,
            requires: ["composer.json"],
            missing: ["vendor"],
            withinProject: true,
        },
        {
            codes: ["P1006", "P1009", "P1010", "P1011", "P1012", "P1013", "P1014"],
            keep: PHP_BUILTIN_MISMATCH,
            foreignProject: true,
        },
    ],
    // dart language-server: until `pub get` writes .dart_tool/package_config.json, no `package:` import resolves,
    // Flutter's own included, so every name behind one is undefined. A relative import that cannot be found
    // stays an error, because that one is a typo, and so does an undefined name in a file whose imports resolve.
    dart: [
        {
            message: /^(?:Target of URI doesn't exist: 'package:|The URI 'package:)/,
            requires: ["pubspec.yaml"],
            missing: [".dart_tool/package_config.json"],
            withinProject: true,
        },
        {
            codes: DART_UNRESOLVED_CODES,
            alongside: /^Target of URI doesn't exist: 'package:/,
            requires: ["pubspec.yaml"],
            missing: [".dart_tool/package_config.json"],
            withinProject: true,
        },
    ],
    // pyrefly: it reads the packages of one interpreter, and a script often runs in another (`uv run --with`,
    // Blender's own Python, a second project's environment), so a module it cannot find says nothing about the
    // code. A project's own .venv is no signal: the ones measured did not hold what their scripts import. A
    // misspelt import fails the first time the file runs.
    python: [
        {
            codes: ["missing-import", "missing-source-for-stubs"],
        },
    ],
    // gopls: a file of a module outside the workspace is checked on its own, so every name its package defines in
    // another file is undefined and no dependency is found. A go.work can bring that module into the workspace.
    go: [
        {
            codes: ["UndeclaredName", "BrokenImport", "MissingFieldOrMethod"],
            message: /^This file is within module .* which is not included in your workspace/,
            missing: ["go.work"],
            foreignProject: true,
        },
    ],
    // tsserver: every bare import and every Node global is an error until a node_modules exists above
    // the file, which is where it resolves them from. A relative import that cannot be found stays an
    // error, because that one is a typo.
    typescript: [
        {
            codes: [
                "2307", "2792", "7016", "2688", "2580", "2591", "2581",
                "2592", "2582", "2593", "2867", "2868", "7026",
            ],
            keep: /module '[./]/,
            missing: ["node_modules"],
        },
    ],
    // sourcekit-lsp: the package-name error is raised for a file compiled with fallback settings and
    // is never about the code; a missing module is the same symptom in a project with no build description
    // (no Package.swift, compile_commands.json or buildServer.json, an Xcode project). A Swift package
    // creates its own `.build` within a fraction of a second, so that is no signal; in a package the module
    // is found once indexing has built it, and the gate holds the transient publish until then.
    swift: [
        {
            message: /^The package access level used on/,
        },
        {
            message: /^No such module '/,
            missing: ["Package.swift", "compile_commands.json", "buildServer.json"],
        },
    ],
};

/** What `filterDiagnostics` drops: everything less severe than `maxSeverity` and whatever a rule matches. */
export interface DiagnosticFilterOptions {
    /** LSP severity numbers: 1 error, 2 warning, 3 information, 4 hint. */
    maxSeverity: number;
    rules: readonly NoiseRule[];
    /** Whether `name` exists in `path`'s directory or any directory above it, up to and including `ceiling` when given. */
    hasAncestorEntry(path: string, name: string, ceiling?: string): boolean;
    /** The project root of `path` (see `findProjectRoot`). */
    projectOf(path: string): string;
    /** The project the server is rooted in, once `initialize` has named it; `foreignProject` rules wait for it. */
    workspaceProject?: string;
}

interface LspDiagnostic {
    severity?: unknown;
    code?: unknown;
    message?: unknown;
}

/**
 * Whether `path` belongs to a git project the server has not indexed: one outside the server's project, or
 * inside it under a directory the index skips (`isIgnoredPath`, the worktree directories). A directory with
 * no `.git` is part of whatever holds it, and a nested repository the index walks into is indexed.
 */
function isForeignProject(path: string, options: DiagnosticFilterOptions): boolean {
    const workspace = options.workspaceProject;
    const project = options.projectOf(path);
    if (workspace === undefined || project === workspace || !options.hasAncestorEntry(join(project, "_"), ".git", project)) {
        return false;
    }
    const inside = relative(workspace, project);
    return inside.startsWith("..") || isAbsolute(inside) || isIgnoredPath(inside);
}

function isNoise(
    diagnostic: LspDiagnostic,
    published: readonly LspDiagnostic[],
    path: string,
    options: DiagnosticFilterOptions,
): boolean {
    const severity = typeof diagnostic.severity === "number" ? diagnostic.severity : 1;
    if (severity > options.maxSeverity) {
        return true;
    }

    const message = String(diagnostic.message ?? "");
    const code = String(diagnostic.code ?? "");
    return options.rules.some((rule) => {
        const matched = rule.codes?.includes(code) === true || rule.message?.test(message) === true;
        if (!matched || rule.keep?.test(message) === true) {
            return false;
        }
        const { alongside } = rule;
        if (alongside !== undefined && !published.some((other) => alongside.test(String(other.message ?? "")))) {
            return false;
        }
        if (rule.foreignProject === true && !isForeignProject(path, options)) {
            return false;
        }
        const ceiling = rule.withinProject === true ? options.projectOf(path) : undefined;
        if (rule.requires !== undefined && !rule.requires.some((name) => options.hasAncestorEntry(path, name, ceiling))) {
            return false;
        }
        return rule.missing === undefined || rule.missing.every((name) => !options.hasAncestorEntry(path, name, ceiling));
    });
}

/**
 * Returns the params without the diagnostics an agent gains nothing from, or undefined when nothing was
 * dropped, so the caller can keep forwarding the server's own bytes. A publish for a URI that is not a
 * local file is left alone.
 */
export function filterDiagnostics(
    params: PublishedDiagnostics,
    options: DiagnosticFilterOptions,
): PublishedDiagnostics | undefined {
    const uri = params.uri;
    if (typeof uri !== "string" || !uri.startsWith("file:") || !Array.isArray(params.diagnostics)) {
        return undefined;
    }

    let path: string;
    try {
        path = fileURLToPath(uri);
    } catch {
        return undefined;
    }
    const diagnostics = params.diagnostics as LspDiagnostic[];
    const kept = diagnostics.filter((diagnostic) => !isNoise(diagnostic, diagnostics, path, options));
    return kept.length === diagnostics.length ? undefined : {
        ...params,
        diagnostics: kept,
    };
}

/**
 * Whether `name` exists in `path`'s directory or any directory above it, which is how a resolver finds
 * `node_modules`; the walk ends at `ceiling` (inclusive) when one is given.
 */
export function ancestorEntryOnDisk(path: string, name: string, ceiling?: string): boolean {
    for (let directory = dirname(path); ; directory = dirname(directory)) {
        if (existsSync(join(directory, name))) {
            return true;
        }
        if (directory === ceiling || dirname(directory) === directory) {
            return false;
        }
    }
}

/**
 * Decides when a server's `publishDiagnostics` reaches the client.
 *
 * Claude Code keeps every non-empty publish as pending until its next turn and never withdraws one,
 * so a diagnostic that the server retracts a second later is still shown, and the model learns to
 * call every diagnostic stale. The gate therefore holds a non-empty set for a file until its project
 * (see `findProjectRoot`) has been quiet for `settleMs`, counted from the last client edit, synced
 * disk change or republish for that file. A newer publish replaces the held one, an empty publish
 * drops it, and a set whose file no longer exists is dropped, because a deleted worktree's files
 * stay open in the server and it keeps republishing errors for them. A set held for `maxHoldMs` is
 * forwarded regardless, so a project that never goes quiet still hears about a real error.
 *
 * While the server says it is busy (see `setBusy`), a held set is not released for being quiet: a
 * server that is still indexing publishes errors about symbols it has not read yet. When the server
 * goes idle again the quiet time starts over, so the republish that follows can replace the set.
 *
 * Contract: only non-empty publishes for existing `file:` URIs are ever held. Everything else is
 * returned at once, byte for byte, and `settleMs <= 0` turns holding off but keeps the deleted-file drop.
 */
export class DiagnosticGate {
    private readonly deps: GateDeps;
    private readonly settleMs: number;
    private readonly maxHoldMs: number;
    private readonly held: Map<string, HeldDiagnostics> = new Map();
    private readonly activity: Map<string, number> = new Map();
    private busy = false;
    private idleSince = 0;

    public constructor(deps: GateDeps, settleMs: number, maxHoldMs: number) {
        this.deps = deps;
        this.settleMs = settleMs;
        this.maxHoldMs = maxHoldMs;
    }

    public get size(): number {
        return this.held.size;
    }

    /** Takes one server publish (`raw` is the whole frame) and returns the frames to forward now. */
    public offer(raw: Buffer, params: PublishedDiagnostics): Buffer[] {
        const uri = params.uri;
        if (typeof uri !== "string" || !uri.startsWith("file:")) {
            return [raw];
        }
        if (!Array.isArray(params.diagnostics) || params.diagnostics.length === 0) {
            this.held.delete(uri);
            return [raw];
        }

        let path: string;
        try {
            path = fileURLToPath(uri);
        } catch {
            return [raw];
        }
        if (!this.deps.fileExists(path)) {
            this.held.delete(uri);
            return [];
        }
        if (this.settleMs <= 0) {
            return [raw];
        }

        // A copy: `raw` is a view into the parser's buffer, which would stay alive for as long as the set is held.
        const now = this.deps.now();
        this.held.set(uri, {
            raw: Buffer.from(raw),
            path,
            project: this.deps.projectOf(path),
            firstHeld: this.held.get(uri)?.firstHeld ?? now,
            lastOffer: now,
        });
        return [];
    }

    /** The server's latest word on whether it is busy; the last call wins, so an unpaired notice cannot stack. */
    public setBusy(busy: boolean): void {
        if (this.busy && !busy) {
            this.idleSince = this.deps.now();
        }
        this.busy = busy;
    }

    /** Records an edit, a synced disk change or a watcher event for the file's project. */
    public touch(uri: string): void {
        if (!uri.startsWith("file:")) {
            return;
        }
        try {
            this.activity.set(this.deps.projectOf(fileURLToPath(uri)), this.deps.now());
        } catch {
            // A URI that is not a local path has no project to mark.
        }
    }

    /** Returns the held frames whose project has gone quiet or whose hold ran out, and forgets them. */
    public release(): Buffer[] {
        const now = this.deps.now();
        const frames: Buffer[] = [];
        for (const [uri, held] of this.held) {
            if (!this.deps.fileExists(held.path)) {
                this.held.delete(uri);
            } else if (now >= this.dueAt(held)) {
                frames.push(held.raw);
                this.held.delete(uri);
            }
        }
        return frames;
    }

    /** Returns every held frame whose file still exists, oldest first, and forgets them all. */
    public flush(): Buffer[] {
        const frames: Buffer[] = [];
        for (const held of this.held.values()) {
            if (this.deps.fileExists(held.path)) {
                frames.push(held.raw);
            }
        }
        this.held.clear();
        return frames;
    }

    /** Milliseconds until the earliest held set could be due; undefined when nothing is held. */
    public nextWake(): number | undefined {
        let earliest: number | undefined;
        for (const held of this.held.values()) {
            const due = this.dueAt(held);
            earliest = earliest === undefined ? due : Math.min(earliest, due);
        }
        return earliest === undefined ? undefined : Math.max(0, earliest - this.deps.now());
    }

    private dueAt(held: HeldDiagnostics): number {
        const limit = held.firstHeld + this.maxHoldMs;
        if (this.busy) {
            return limit;
        }
        const quiet = Math.max(held.lastOffer, this.activity.get(held.project) ?? 0, this.idleSince) + this.settleMs;
        return Math.min(quiet, limit);
    }
}

/** Parsed command line: proxy flags, then the server command after `--`. */
export interface ProxyOptions {
    watchRoot: boolean;
    /** Re-root `initialize` at the project holding the client's root (see `rootAtProject`). */
    gitRoot: boolean;
    /** Tell Intelephense the PHP version the workspace's `composer.json` targets (see `composerPhpVersion`). */
    composerPhp: boolean;
    extensions: string[];
    settleMs: number;
    maxHoldMs: number;
    maxSeverity: number;
    profiles: string[];
    /** Notification methods with which the server says it started and finished indexing. */
    busy?: BusyMethods;
    /** Quiet time after which the server is stopped until the next client message; undefined when off. */
    idleMs?: number;
    command: string;
    args: string[];
}

/** The two notifications a server sends around work during which its diagnostics are not yet trustworthy. */
export interface BusyMethods {
    start: string;
    end: string;
}

/**
 * Returns a reader that tells, for a server message body, whether it is the `start` or the `end`
 * notification. The method name has to appear in the bytes first, so a large response never reaches the
 * JSON parser; a request or a response that merely quotes the name does not count.
 */
export function createBusyReader(busy: BusyMethods): (body: Buffer) => "start" | "end" | undefined {
    const start = Buffer.from(JSON.stringify(busy.start));
    const end = Buffer.from(JSON.stringify(busy.end));
    return (body) => {
        if (!body.includes(start) && !body.includes(end)) {
            return undefined;
        }
        try {
            const message = JSON.parse(body.toString("utf8")) as ClientMessage;
            if (message.id !== undefined) {
                return undefined;
            }
            return message.method === busy.start ? "start" : message.method === busy.end ? "end" : undefined;
        } catch {
            return undefined;
        }
    };
}

/** Largest delay a Node timer takes; a larger one is clamped to 1 ms and would spin the gate's timer. */
const MAX_TIMER_MS: number = 2_147_483_647;

function parseMilliseconds(flag: string, value: string | undefined): number {
    if (value === undefined || !/^\d+$/.test(value) || Number(value) > MAX_TIMER_MS) {
        throw new Error(`"${flag}" needs a whole number of milliseconds up to ${MAX_TIMER_MS}`);
    }
    return Number(value);
}

/**
 * Parses `[--watch-root] [--git-root] [--composer-php] [--ext <.ext>]... [--settle <ms>] [--max-hold <ms>]
 * [--max-severity <1-4>] [--profile <name>]... [--busy <start>,<end>] [--idle <ms>] -- <command> [args...]`;
 * throws an Error naming the problem. `--idle 0` is the same as no `--idle`.
 */
export function parseProxyArgs(argv: string[]): ProxyOptions {
    const separator = argv.indexOf("--");
    if (separator === -1) {
        throw new Error("missing \"--\" before the server command");
    }
    const command = argv[separator + 1];
    if (command === undefined) {
        throw new Error("missing server command after \"--\"");
    }

    let watchRoot = false;
    let gitRoot = false;
    let composerPhp = false;
    let settleMs = DEFAULT_SETTLE_MS;
    let maxHoldMs = DEFAULT_MAX_HOLD_MS;
    let maxSeverity = 4;
    let busy: BusyMethods | undefined;
    let idleMs: number | undefined;
    const profiles: string[] = [];
    const extensions: string[] = [];
    const flags = argv.slice(0, separator);
    for (let index = 0; index < flags.length; index++) {
        const flag = flags[index];
        if (flag === "--watch-root") {
            watchRoot = true;
            continue;
        }
        if (flag === "--git-root") {
            gitRoot = true;
            continue;
        }
        if (flag === "--composer-php") {
            composerPhp = true;
            continue;
        }
        if (flag === "--ext" && flags[index + 1] !== undefined) {
            extensions.push(flags[++index]!);
            continue;
        }
        if (flag === "--settle") {
            settleMs = parseMilliseconds(flag, flags[++index]);
            continue;
        }
        if (flag === "--max-hold") {
            maxHoldMs = parseMilliseconds(flag, flags[++index]);
            continue;
        }
        if (flag === "--max-severity") {
            const value = flags[++index];
            if (value === undefined || !/^[1-4]$/.test(value)) {
                throw new Error("\"--max-severity\" needs 1 (errors), 2 (and warnings), 3 (and information) or 4 (everything)");
            }
            maxSeverity = Number(value);
            continue;
        }
        if (flag === "--profile") {
            const name = flags[++index];
            if (name === undefined || !Object.hasOwn(NOISE_PROFILES, name)) {
                throw new Error(`"--profile" needs one of: ${Object.keys(NOISE_PROFILES).join(", ")}`);
            }
            profiles.push(name);
            continue;
        }
        if (flag === "--busy") {
            const match = /^([^\s,"]+),([^\s,"]+)$/.exec(flags[++index] ?? "");
            if (match === null || match[1] === match[2]) {
                throw new Error("\"--busy\" needs two different notification methods, <start>,<end>");
            }
            busy = { start: match[1]!, end: match[2]! };
            continue;
        }
        if (flag === "--idle") {
            const ms = parseMilliseconds(flag, flags[++index]);
            idleMs = ms > 0 ? ms : undefined;
            continue;
        }
        throw new Error(`unknown or incomplete option "${flag}"`);
    }

    return {
        watchRoot,
        gitRoot,
        composerPhp,
        extensions: extensions.length > 0 ? extensions : [".php"],
        settleMs,
        maxHoldMs,
        maxSeverity,
        profiles,
        busy,
        idleMs,
        command,
        args: argv.slice(separator + 2),
    };
}

/** Writes each distinct key's message to stderr once, so a recurring failure cannot flood the client's log. */
function createOnceLogger(): OnceLogger {
    const seen = new Set<string>();
    return (key: string, message: string): void => {
        if (seen.has(key)) {
            return;
        }
        seen.add(key);
        process.stderr.write(`${LOG_PREFIX} ${message}\n`);
    };
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Real disk access. Failures other than a missing file are logged once and read as "nothing to send". */
function diskDeps(log: OnceLogger): SweepDeps {
    return {
        stat: (path: string): FileStamp | undefined => {
            try {
                const stats = statSync(path, {
                    throwIfNoEntry: false,
                });
                return stats === undefined ? undefined : {
                    mtimeMs: stats.mtimeMs,
                    size: stats.size,
                };
            } catch (error) {
                log("stat", `stat failed, skipping sync for ${path}: ${errorMessage(error)}`);
                return undefined;
            }
        },
        readText: (path: string): string | undefined => {
            try {
                return readFileSync(path, "utf8");
            } catch (error) {
                log("read", `read failed, skipping sync for ${path}: ${errorMessage(error)}`);
                return undefined;
            }
        },
    };
}

/** Real clock and disk for the gate; a directory's project root is looked up once. */
function diskGateDeps(): GateDeps {
    const roots = new Map<string, string>();
    return {
        now: (): number => Date.now(),
        fileExists: (path: string): boolean => existsSync(path),
        projectOf: (path: string): string => {
            const directory = dirname(path);
            let root = roots.get(directory);
            if (root === undefined) {
                root = findProjectRoot(path, existsSync);
                roots.set(directory, root);
            }
            return root;
        },
    };
}

// Both spellings parse to the same method name. sourcekit-lsp writes the escaped one (`\/`, as Foundation's
// JSONEncoder does), and a search for the plain one alone would forward its diagnostics raw and at once.
const PUBLISH_MARKERS: Buffer[] = [
    Buffer.from("\"textDocument/publishDiagnostics\""),
    Buffer.from("\"textDocument\\/publishDiagnostics\""),
];

/** A `textDocument/publishDiagnostics` notification as parsed from a server's body. */
export interface PublishMessage {
    method: "textDocument/publishDiagnostics";
    params: PublishedDiagnostics;
    [key: string]: unknown;
}

/**
 * The parsed `textDocument/publishDiagnostics` notification in a body, or undefined for any other
 * message. Large responses never reach the JSON parser: the method name has to appear in the bytes
 * first, and a body that is not JSON is simply forwarded untouched by the caller.
 */
export function publishMessage(body: Buffer): PublishMessage | undefined {
    if (!PUBLISH_MARKERS.some((marker) => body.includes(marker))) {
        return undefined;
    }
    try {
        const message = JSON.parse(body.toString("utf8")) as ClientMessage;
        return message.method === "textDocument/publishDiagnostics" && typeof message.params === "object" && message.params !== null
            ? message as PublishMessage
            : undefined;
    } catch {
        return undefined;
    }
}

/**
 * The proxy's working directory, or the path it was started with when that directory is already gone, such as a
 * worktree removed before the session first touched a file there; `process.cwd()` throws for one.
 */
function workingDirectory(): string {
    try {
        return process.cwd();
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            throw error;
        }
        return process.env.PWD ?? homedir();
    }
}

/** Where the server child is in an idle stop and restart; always `running` without `--idle`. */
type ServerState = "running" | "stopping" | "stopped" | "starting";

type ServerProcess = ChildProcessByStdio<Writable, Readable, null>;

/** How long a stopping server gets to exit after `shutdown` before SIGTERM, in ms. */
const SHUTDOWN_GRACE_MS: number = 5000;

/** How long a stopping server gets after SIGTERM before SIGKILL, in ms. */
const TERMINATE_GRACE_MS: number = 3000;

/** How many times a server may die on its own within `SERVER_DEATH_WINDOW_MS` before the proxy gives up on it. */
const MAX_SERVER_DEATHS: number = 3;

/** The span server deaths are counted over, in ms. */
const SERVER_DEATH_WINDOW_MS: number = 600_000;

/** LSP `RequestFailed`: a valid request the server could not carry out. */
const REQUEST_FAILED: number = -32803;

/**
 * Runs the proxy: `[--watch-root] [--git-root] [--composer-php] [--ext .php]... [--settle <ms>] [--max-hold <ms>]
 * [--max-severity <1-4>] [--profile <name>]... [--busy <start>,<end>] [--idle <ms>] -- <server command> [args...]`.
 *
 * Spawns the server and relays both directions. Client messages are forwarded byte for byte, except an
 * initialize re-rooted by `--git-root` and a configuration answer given the project's PHP version by
 * `--composer-php`; before
 * each one, and 150 ms after any change in a directory holding an open document, the proxy writes
 * full-text didChange notifications for open documents whose disk text moved. With `--watch-root`
 * it also turns changes under the workspace root into batched `workspace/didChangeWatchedFiles`.
 * Server output is forwarded byte for byte too, except `textDocument/publishDiagnostics`: diagnostics
 * less severe than `--max-severity` or matched by a `--profile` are removed, and the gate drops sets
 * for deleted files and holds the rest until the project goes quiet. Server stderr passes through untouched; the
 * proxy exits with the server's exit code, or 1 when the server dies on a signal or cannot be spawned, and 2 on
 * a bad command line.
 *
 * With `--idle`, a server that has had no client message for that long, owes no answer and is not busy
 * is shut down while the proxy stays: Claude Code never restarts a server that exits cleanly, so the
 * next client message starts a new one, which is sent the stored initialize, initialized, configuration
 * and a didOpen per open document before the queued messages. While no server runs, a client shutdown
 * is answered by the proxy and exit, stdin end or a signal end the proxy with 0. A server that dies on its own
 * is treated the same way: its open requests are answered with an error and the next client message starts a new
 * one, until it has died more than `MAX_SERVER_DEATHS` times in `SERVER_DEATH_WINDOW_MS`.
 */
export function runLspProxy(argv: string[]): void {
    let options: ProxyOptions;
    try {
        options = parseProxyArgs(argv);
    } catch (error) {
        process.stderr.write(
            `${LOG_PREFIX} ${errorMessage(error)}\n`
            + "usage: lsp-proxy [--watch-root] [--git-root] [--composer-php] [--ext .php]... [--settle <ms>] [--max-hold <ms>] [--max-severity <1-4>] [--profile <name>]... [--busy <start>,<end>] [--idle <ms>] -- <server command> [args...]\n",
        );
        process.exit(2);
    }

    const log = createOnceLogger();
    const deps = diskDeps(log);
    const table = new DocumentTable();
    const parser = new FrameParser();
    // One server and one parser per child: a parser's failure is sticky and a restarted server starts a fresh stream.
    let server: ServerProcess;
    let serverParser = new FrameParser();
    const gateDeps = diskGateDeps();
    const gate = new DiagnosticGate(gateDeps, options.settleMs, options.maxHoldMs);
    const filterOptions: DiagnosticFilterOptions = {
        maxSeverity: options.maxSeverity,
        rules: options.profiles.flatMap((name) => NOISE_PROFILES[name] ?? []),
        hasAncestorEntry: ancestorEntryOnDisk,
        projectOf: gateDeps.projectOf,
    };
    const busyEdge = options.busy === undefined ? undefined : createBusyReader(options.busy);
    let gateTimer: NodeJS.Timeout | undefined;
    let gateClosed = false;

    const idleMs = options.idleMs ?? 0;
    const tracksIdle = idleMs > 0;
    let state: ServerState = "running";
    let idleTimer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let serverBusy = false;
    let clientEnded = false;
    // Set once the session itself is ending, so the server's exit is expected and ends the proxy.
    let ending = false;
    let serverDeaths: number[] = [];
    const launchDirectory = workingDirectory();
    // Ids the other side has yet to answer; a server is never stopped while either set holds one.
    const clientRequests = new Set<unknown>();
    const serverRequests = new Set<unknown>();
    const queued: { event: FrameEvent; message: ClientMessage | undefined }[] = [];
    // What Claude Code told the server once and will never repeat to a restarted one.
    let initializeParams: unknown;
    let initializedFrame: Buffer | undefined;
    let configurationFrame: Buffer | undefined;
    // String ids cannot collide with Claude Code's numeric ones; replies to them never reach the client.
    let proxyRequests = 0;
    let initializeId: string | undefined;
    let shutdownId: string | undefined;
    // Read once at initialize, so a restarted server is told the same version.
    let phpVersion: string | undefined;
    // Items of each workspace/configuration request the server has sent, by id, until the client answers it.
    const configurationRequests = new Map<unknown, unknown>();
    const configurationMethod = Buffer.from(JSON.stringify("workspace/configuration"));

    // A project without a composer.json is not a PHP project to tell anything about; any other failure is logged.
    const readComposerPhpVersion = (root: string): string | undefined => {
        const manifest = join(root, "composer.json");
        if (!existsSync(manifest)) {
            return undefined;
        }
        try {
            return composerPhpVersion(readFileSync(manifest, "utf8"));
        } catch (error) {
            const reason = errorMessage(error);
            log("composer-php", `leaving the PHP version to the server, cannot read ${manifest}: ${reason}`);
            return undefined;
        }
    };

    const directoryWatchers = new Map<string, FSWatcher>();
    const directoryTimers = new Map<string, NodeJS.Timeout>();
    let directoryWatchDisabled = false;
    let rootWatcher: { close(): void } | undefined;
    let pendingRoot: string | undefined;
    let batchTimer: NodeJS.Timeout | undefined;
    const batch = new WatchedFileBatch();
    let finished = false;

    // Once framing is abandoned the proxy can no longer tell where a message ends, so a synthetic
    // frame could land inside a client message; from then on it is a plain pipe.
    const passthrough = (): boolean => parser.failure !== undefined;

    // One write per framed message: Node queues writes in call order, so a synthetic message can never
    // land inside a forwarded one.
    const toServer = (bytes: Buffer): void => {
        if (!server.stdin.write(bytes)) {
            process.stdin.pause();
        }
    };

    // Without a running server the table still follows the disk, and the restart's didOpen carries the text.
    const writeSweep = (sweepOptions: SweepOptions): void => {
        if (passthrough()) {
            return;
        }
        const synced = {
            ...sweepOptions,
            onChange: (uri: string): void => gate.touch(uri),
        };
        const bodies = sweepDocuments(table, deps, synced);
        if (state !== "running") {
            return;
        }
        for (const body of bodies) {
            toServer(frameMessage(body));
        }
    };

    const closeDirectoryWatcher = (directory: string): void => {
        directoryWatchers.get(directory)?.close();
        directoryWatchers.delete(directory);
        clearTimeout(directoryTimers.get(directory));
        directoryTimers.delete(directory);
    };

    const disableDirectoryWatching = (reason: string): void => {
        log("directory-watch", `directory watching disabled, syncing on client messages only: ${reason}`);
        directoryWatchDisabled = true;
        for (const directory of [...directoryWatchers.keys()]) {
            closeDirectoryWatcher(directory);
        }
    };

    // Only running out of handles turns watching off; a directory that vanished in a branch switch costs
    // just its own watch, and the next reconcile tries it again.
    const handleDirectoryWatchFailure = (directory: string, error: unknown): void => {
        if (isWatchLimitError(error)) {
            disableDirectoryWatching(errorMessage(error));
            return;
        }
        closeDirectoryWatcher(directory);
        log("directory-skip", `cannot watch ${directory}, syncing it on client messages: ${errorMessage(error)}`);
    };

    const watchDirectory = (directory: string): void => {
        try {
            const watcher = watch(directory, () => {
                clearTimeout(directoryTimers.get(directory));
                directoryTimers.set(directory, setTimeout(() => {
                    directoryTimers.delete(directory);
                    writeSweep({
                        directory,
                    });
                }, DIRECTORY_DEBOUNCE_MS));
            });
            watcher.on("error", (error) => handleDirectoryWatchFailure(directory, error));
            directoryWatchers.set(directory, watcher);
        } catch (error) {
            handleDirectoryWatchFailure(directory, error);
        }
    };

    const reconcileDirectoryWatchers = (): void => {
        if (directoryWatchDisabled) {
            return;
        }
        const wanted = table.directories();
        for (const directory of [...directoryWatchers.keys()]) {
            if (!wanted.has(directory)) {
                closeDirectoryWatcher(directory);
            }
        }
        for (const directory of wanted) {
            if (!directoryWatchers.has(directory) && !directoryWatchDisabled) {
                watchDirectory(directory);
            }
        }
    };

    const flushBatch = (): void => {
        batchTimer = undefined;
        const changes = batch.take();
        // A restarted server reads the disk itself, so a batch with no server to take it is dropped.
        if (changes.length === 0 || passthrough() || state !== "running") {
            return;
        }
        toServer(frameMessage(JSON.stringify({
            jsonrpc: "2.0",
            method: "workspace/didChangeWatchedFiles",
            params: {
                changes,
            },
        })));
    };

    const recordTreeEvent = (root: string, eventType: string, path: string): void => {
        if (!isReportablePath(relative(root, path), options.extensions)) {
            return;
        }
        const uri = pathToFileURL(path).href;
        gate.touch(uri);
        batch.record(uri, watchEventType(eventType, existsSync(path)));
        batchTimer ??= setTimeout(flushBatch, WATCH_BATCH_MS);
    };

    // Recursive fs.watch is one FSEvents or ReadDirectoryChangesW handle on macOS and Windows; on
    // Linux it is a synchronous walk arming a watch per entry, so the tree watcher walks it instead.
    const watchRoot = (root: string): void => {
        if (process.platform === "linux") {
            const tree = new DirectoryTreeWatcher(
                root,
                (eventType, path) => recordTreeEvent(root, eventType, path),
                log,
            );
            rootWatcher = tree;
            void tree.start();
            return;
        }
        try {
            const watcher = watch(root, {
                recursive: true,
            }, (eventType, filename) => {
                if (filename !== null) {
                    recordTreeEvent(root, eventType, join(root, filename));
                }
            });
            watcher.on("error", (error) => {
                log("root-watch", `workspace watching stopped: ${errorMessage(error)}`);
                watcher.close();
            });
            rootWatcher = watcher;
        } catch (error) {
            log("root-watch", `workspace watching unavailable for ${root}: ${errorMessage(error)}`);
        }
    };

    const stopWatching = (): void => {
        for (const directory of [...directoryWatchers.keys()]) {
            closeDirectoryWatcher(directory);
        }
        directoryWatchDisabled = true;
        rootWatcher?.close();
        rootWatcher = undefined;
        pendingRoot = undefined;
        clearTimeout(batchTimer);
        batchTimer = undefined;
    };

    const parseClientBody = (body: Buffer): ClientMessage | undefined => {
        try {
            return JSON.parse(body.toString("utf8")) as ClientMessage;
        } catch (error) {
            log("json", `forwarding a client body that is not JSON untracked: ${errorMessage(error)}`);
            return undefined;
        }
    };

    const canIdleStop = (): boolean => tracksIdle
        && state === "running"
        && initializedFrame !== undefined
        && !passthrough()
        && serverParser.failure === undefined;

    const restartIdleClock = (): void => {
        clearTimeout(idleTimer);
        idleTimer = undefined;
        if (canIdleStop()) {
            idleTimer = setTimeout(stopWhenIdle, idleMs);
        }
    };

    const stopWhenIdle = (): void => {
        idleTimer = undefined;
        if (!canIdleStop()) {
            return;
        }
        // A held diagnostic set waits for its release, which would otherwise be lost with the server.
        if (clientRequests.size > 0 || serverRequests.size > 0 || serverBusy || gateTimer !== undefined) {
            idleTimer = setTimeout(stopWhenIdle, idleMs);
            return;
        }
        stopServer();
    };

    const proxyRequestId = (method: string): string => `ac-lsp-proxy:${method}:${++proxyRequests}`;

    // The proxy stays: Claude Code never restarts a server whose process exits cleanly, so only the child goes.
    const stopServer = (): void => {
        state = "stopping";
        log("idle-stop", `stopping the language server after ${idleMs} ms without client messages`);
        shutdownId = proxyRequestId("shutdown");
        toServer(frameMessage(JSON.stringify({
            jsonrpc: "2.0",
            id: shutdownId,
            method: "shutdown",
        })));
        const child = server;
        killTimer = setTimeout(() => {
            child.kill("SIGTERM");
            killTimer = setTimeout(() => child.kill("SIGKILL"), TERMINATE_GRACE_MS);
        }, SHUTDOWN_GRACE_MS);
    };

    const restartServer = (): void => {
        state = "starting";
        log("restart", "restarting the language server for a client message");
        startServer();
        // The specification allows nothing else to reach the server until it has answered initialize.
        initializeId = proxyRequestId("initialize");
        toServer(frameMessage(JSON.stringify({
            jsonrpc: "2.0",
            id: initializeId,
            method: "initialize",
            params: initializeParams,
        })));
    };

    // Claude Code keeps its own open-file list and never sends didOpen twice, so the proxy replays the session.
    const replaySession = (): void => {
        state = "running";
        toServer(initializedFrame!);
        if (configurationFrame !== undefined) {
            toServer(configurationFrame);
        }

        // Disk first: each didOpen then carries the current text under a version no lower than the old server saw.
        sweepDocuments(table, deps, {
            onChange: (uri: string): void => gate.touch(uri),
        });
        for (const document of table.all()) {
            toServer(frameMessage(JSON.stringify({
                jsonrpc: "2.0",
                method: "textDocument/didOpen",
                params: {
                    textDocument: {
                        uri: document.uri,
                        languageId: document.languageId,
                        version: document.version,
                        text: document.text,
                    },
                },
            })));
        }

        for (const entry of queued.splice(0)) {
            acceptClient(entry.event, entry.message);
        }
        if (clientEnded) {
            server.stdin.end();
        }
        restartIdleClock();
    };

    const serverStopped = (): void => {
        clearTimeout(killTimer);
        killTimer = undefined;
        state = "stopped";
        shutdownId = undefined;
        clientRequests.clear();
        serverRequests.clear();
        configurationRequests.clear();

        // The next server republishes what it still finds and has not started indexing, so nothing held survives.
        clearTimeout(gateTimer);
        gateTimer = undefined;
        gate.flush();
        gate.setBusy(false);
        serverBusy = false;

        // A write the old server never drained may have paused the client.
        process.stdin.resume();
        if (clientEnded) {
            finish(0);
            return;
        }
        for (const entry of queued.splice(0)) {
            acceptClient(entry.event, entry.message);
        }
    };

    // Claude Code shows a non-zero exit as a crash and never restarts a server that exits with 0, so a server that
    // was killed, or fell over once, is replaced behind the proxy. One that keeps dying is Claude Code's to report.
    const survivesServerDeath = (): boolean => tracksIdle
        && !ending
        && initializedFrame !== undefined
        && !passthrough()
        && serverParser.failure === undefined
        && serverDeaths.filter((at) => Date.now() - at < SERVER_DEATH_WINDOW_MS).length < MAX_SERVER_DEATHS;

    const recoverFromServerDeath = (cause: string): void => {
        serverDeaths = [...serverDeaths.filter((at) => Date.now() - at < SERVER_DEATH_WINDOW_MS), Date.now()];
        process.stderr.write(`${LOG_PREFIX} the language server died (${cause}); the next client message restarts it\n`);
        for (const id of clientRequests) {
            toClient(frameMessage(JSON.stringify({
                jsonrpc: "2.0",
                id,
                error: {
                    code: REQUEST_FAILED,
                    message: "The language server stopped before it answered. Try again.",
                },
            })));
        }
        initializeId = undefined;
        serverStopped();
    };

    const recordSession = (raw: Buffer, message: ClientMessage): void => {
        if (message.id !== undefined && message.method === undefined) {
            serverRequests.delete(message.id);
        } else if (message.id !== undefined) {
            clientRequests.add(message.id);
        }
        // Copies: `raw` is a view into the parser's buffer, which would otherwise stay alive for the session.
        if (message.method === "shutdown" || message.method === "exit") {
            ending = true;
        } else if (message.method === "initialize") {
            initializeParams = message.params;
        } else if (message.method === "initialized") {
            initializedFrame = Buffer.from(raw);
        } else if (message.method === "workspace/didChangeConfiguration") {
            configurationFrame = Buffer.from(raw);
        }
    };

    const handleMessage = (raw: Buffer, message: ClientMessage | undefined): void => {
        // 1. Sync the server before it sees the message, so a hover or diagnostics pull reads current text.
        writeSweep({
            skipUri: message === undefined ? undefined : syncedUri(message),
        });

        // 2. Forward the client's own bytes untouched, except an initialize re-rooted by --git-root and a
        //    configuration answer given the project's PHP version by --composer-php; only a client message counts
        //    as activity.
        if (message?.method === "initialize") {
            const rerooted = options.gitRoot ? rootAtProject(message.params, launchDirectory, existsSync) : undefined;
            if (rerooted !== undefined) {
                message.params = rerooted;
                raw = frameMessage(JSON.stringify(message));
            }
            const workspaceRoot = resolveWorkspaceRoot(message.params, launchDirectory);
            filterOptions.workspaceProject = projectOfDirectory(workspaceRoot, existsSync);
            phpVersion = options.composerPhp ? readComposerPhpVersion(workspaceRoot) : undefined;
            const stored = phpVersion === undefined
                ? undefined
                : withPhpVersionStorage(message.params, phpVersion, intelephenseConfigHome());
            if (stored !== undefined) {
                message.params = stored;
                raw = frameMessage(JSON.stringify(message));
            }
        }
        const asked = message?.method === undefined ? configurationRequests.get(message?.id) : undefined;
        if (asked !== undefined && message !== undefined) {
            configurationRequests.delete(message.id);
            const result = configurationWithPhpVersion(asked, message.result, phpVersion!);
            if (result !== undefined) {
                message.result = result;
                raw = frameMessage(JSON.stringify(message));
            }
        }
        toServer(raw);
        if (tracksIdle) {
            if (message !== undefined) {
                recordSession(raw, message);
            }
            restartIdleClock();
        }

        // 3. Track what the client just told the server, then cover any new or emptied directory.
        if (message === undefined) {
            return;
        }
        table.apply(message);
        const edited = editedUri(message);
        if (edited !== undefined) {
            gate.touch(edited);
        }
        reconcileDirectoryWatchers();

        // 4. The root comes from initialize, but watching waits for initialized: a server must not get a
        //    notification before it has answered initialize.
        if (!options.watchRoot) {
            return;
        }
        if (message.method === "initialize" && pendingRoot === undefined && rootWatcher === undefined) {
            pendingRoot = resolveWorkspaceRoot(message.params, launchDirectory);
        } else if (message.method === "initialized" && pendingRoot !== undefined) {
            watchRoot(pendingRoot);
            pendingRoot = undefined;
        }
    };

    const relayClient = (event: FrameEvent, message: ClientMessage | undefined): void => {
        if (event.kind === "raw") {
            log("framing", `framing abandoned, passing client bytes through raw: ${parser.failure}`);
            stopWatching();
            toServer(event.raw);
            return;
        }
        handleMessage(event.raw, message);
    };

    const acceptClient = (event: FrameEvent, message: ClientMessage | undefined): void => {
        if (state === "running") {
            relayClient(event, message);
            return;
        }
        // A reply is neither a request nor a notification, so the new server may have it before initialize is done.
        if (state === "starting" && message?.method === undefined && serverRequests.has(message?.id)) {
            relayClient(event, message);
            return;
        }
        // Any other reply answers a server that is gone, and its id could match a request of the new one.
        if (state === "starting" && message?.method === undefined && message?.id !== undefined) {
            return;
        }
        if (state !== "stopped") {
            queued.push({
                event,
                message,
            });
            return;
        }

        // Stopped: ending the session needs no server, and a cancel or a reply has nobody left to reach.
        if (message?.method === "shutdown" && message.id !== undefined) {
            toClient(frameMessage(JSON.stringify({
                jsonrpc: "2.0",
                id: message.id,
                result: null,
            })));
            return;
        }
        if (message?.method === "exit") {
            finish(0);
            return;
        }
        if (message?.method === "$/cancelRequest" || (message?.id !== undefined && message.method === undefined)) {
            return;
        }
        queued.push({
            event,
            message,
        });
        restartServer();
    };

    process.stdin.on("data", (chunk: Buffer) => {
        for (const event of parser.push(chunk)) {
            acceptClient(event, event.kind === "message" ? parseClientBody(event.body) : undefined);
        }
    });
    process.stdin.on("end", () => {
        const rest = parser.drain();
        ending = true;
        if (state === "stopped") {
            finish(0);
            return;
        }
        // The tail of an incomplete frame means nothing to a server that has yet to be (re)started.
        if (state !== "running") {
            clientEnded = true;
            return;
        }
        if (rest.length > 0) {
            toServer(rest);
        }
        server.stdin.end();
    });

    // A whole frame per write, like toServer, so a released diagnostic never lands inside a forwarded one.
    const toClient = (bytes: Buffer): void => {
        if (!process.stdout.write(bytes)) {
            server.stdout.pause();
        }
    };
    process.stdout.on("drain", () => server.stdout.resume());

    // Called when the server's byte stream stops being whole frames (framing abandoned, or the stream
    // ended): everything held is older than what follows and the stream is at a frame boundary now, so
    // it goes out first, and nothing is held again, because a later write could land inside a frame.
    const closeGate = (): void => {
        gateClosed = true;
        clearTimeout(gateTimer);
        gateTimer = undefined;
        for (const frame of gate.flush()) {
            toClient(frame);
        }
    };

    const armGate = (): void => {
        clearTimeout(gateTimer);
        gateTimer = undefined;
        const wait = gate.nextWake();
        if (wait === undefined || gateClosed) {
            return;
        }
        gateTimer = setTimeout(() => {
            gateTimer = undefined;
            for (const frame of gate.release()) {
                toClient(frame);
            }
            armGate();
        }, wait);
    };

    // Tracks request ids for the idle stop; returns true for a reply to the proxy's own request, which the
    // client never asked for and must not see.
    const consumeServerMessage = (body: Buffer): boolean => {
        let message: ClientMessage | null;
        try {
            message = JSON.parse(body.toString("utf8")) as ClientMessage | null;
        } catch {
            // Not JSON: forwarded untouched like any other body the proxy does not read.
            return false;
        }
        const id = message?.id;
        if (id === undefined) {
            return false;
        }
        if (message?.method !== undefined) {
            serverRequests.add(id);
            return false;
        }
        if (id === initializeId) {
            initializeId = undefined;
            replaySession();
            return true;
        }
        if (id === shutdownId) {
            shutdownId = undefined;
            toServer(frameMessage(JSON.stringify({
                jsonrpc: "2.0",
                method: "exit",
            })));
            server.stdin.end();
            return true;
        }
        clientRequests.delete(id);
        return false;
    };

    // Only a request counts; a notification or a response that merely quotes the method name does not.
    const recordConfigurationRequest = (body: Buffer): void => {
        try {
            const message = JSON.parse(body.toString("utf8")) as ClientMessage | null;
            const items: unknown = message?.params?.items;
            if (message?.method === "workspace/configuration" && message.id !== undefined && Array.isArray(items)) {
                configurationRequests.set(message.id, items);
            }
        } catch {
            // Not JSON: forwarded untouched like any other body the proxy does not read.
        }
    };

    const readServer = (chunk: Buffer): void => {
        for (const event of serverParser.push(chunk)) {
            if (event.kind === "raw") {
                log("server-framing", `framing abandoned on server output, passing it through raw: ${serverParser.failure}`);
                closeGate();
                toClient(event.raw);
                continue;
            }
            if (tracksIdle && consumeServerMessage(event.body)) {
                continue;
            }
            if (phpVersion !== undefined && event.body.includes(configurationMethod)) {
                recordConfigurationRequest(event.body);
            }
            const published = publishMessage(event.body);
            if (published === undefined) {
                const edge = busyEdge?.(event.body);
                if (edge !== undefined) {
                    gate.setBusy(edge === "start");
                    serverBusy = edge === "start";
                }
                toClient(event.raw);
                continue;
            }
            // Only a publish that lost diagnostics is re-serialized; every other one stays the server's own bytes.
            const kept = filterDiagnostics(published.params, filterOptions);
            const frame = kept === undefined
                ? event.raw
                : frameMessage(JSON.stringify({ ...published, params: kept }));
            for (const out of gate.offer(frame, kept ?? published.params)) {
                toClient(out);
            }
        }
        armGate();
    };

    // A server being stopped ends its output too, but the gate stays open for the next one; the tail of
    // a frame it never finished is dropped with it. The same holds for a dead server that will be replaced.
    const endServerOutput = (): void => {
        if (state === "stopping" || survivesServerDeath()) {
            return;
        }
        closeGate();
        const rest = serverParser.drain();
        if (rest.length > 0) {
            toClient(rest);
        }
    };

    // Exits are by the server's own code once it cannot be replaced; a stopping server is not the session ending.
    const serverClosed = (code: number | null, signal: NodeJS.Signals | null): void => {
        if (state === "stopping") {
            serverStopped();
            return;
        }
        if (survivesServerDeath()) {
            recoverFromServerDeath(signal ?? `exit code ${code}`);
            return;
        }
        if (state === "starting") {
            log("restart-failed", "the restarted language server exited before answering initialize");
        }
        // A server that quit for good is never reported as 0, which Claude Code would neither show nor restart.
        finish(tracksIdle && !ending ? code || 1 : code ?? 1);
    };

    // The launch directory can be a worktree that was removed since; a server with no working directory dies at start.
    const serverDirectory = (): string => {
        let directory = launchDirectory;
        while (!existsSync(directory)) {
            directory = dirname(directory);
        }
        return directory;
    };

    const startServer = (): void => {
        server = spawn(options.command, options.args, {
            cwd: serverDirectory(),
            stdio: [
                "pipe",
                "pipe",
                "inherit",
            ],
        });
        serverParser = new FrameParser();
        gateClosed = false;
        server.stdin.on("drain", () => process.stdin.resume());
        server.stdin.on("error", (error) => {
            log("server-stdin", `writing to the server failed: ${errorMessage(error)}`);
        });
        server.stdout.on("data", readServer);
        server.stdout.on("end", endServerOutput);
        server.on("error", (error) => {
            log("spawn", `server process failed: ${errorMessage(error)}`);
            finish(1);
        });
        server.on("close", serverClosed);
    };

    // With no server left to stop, the proxy itself is all that remains to end.
    const terminate = (signal: NodeJS.Signals): void => {
        ending = true;
        if (state === "stopped") {
            finish(0);
            return;
        }
        server.kill(signal);
        if (state === "stopping") {
            finish(0);
        }
    };

    // EPIPE here means the client has gone; with nobody to answer, the server is stopped and its exit
    // ends the proxy, instead of an uncaught stream error doing so.
    process.stdout.on("error", (error) => {
        log("stdout", `writing to the client failed, stopping the server: ${errorMessage(error)}`);
        terminate("SIGTERM");
    });

    const finish = (code: number): void => {
        if (finished) {
            return;
        }
        finished = true;
        stopWatching();
        clearTimeout(gateTimer);
        gateTimer = undefined;
        if (process.stdout.destroyed) {
            process.exit(code);
        }
        // Exit only once stdout has flushed, or the server's last replies are lost on a pipe.
        process.stdout.write("", () => process.exit(code));
    };

    startServer();

    for (const signal of ["SIGTERM", "SIGINT"] as const) {
        process.on(signal, () => {
            terminate(signal);
        });
    }
}
