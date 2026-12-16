import {
    appendFileSync,
    closeSync,
    constants,
    existsSync,
    mkdirSync,
    openSync,
    readFileSync,
    renameSync,
    statSync,
    truncateSync,
    unlinkSync,
    writeFileSync,
    writeSync,
} from "node:fs";
import { join } from "node:path";
import { ID_PATTERN, parseHub, ReviewError } from "./review-model.ts";
import type { Draft, Hub, Lang, ReviewEvent } from "./review-model.ts";
import { renderReadme } from "./review-readme.ts";

/** An event as a caller describes it; the store assigns `seq` and `at`. */
export type EventInput = Omit<ReviewEvent, "seq" | "at">;

/**
 * What a `transact` callback hands back: its result, the event recording the change, and the draft
 * key the change settles (an answer clears the draft it was typed in).
 */
export interface Transaction<T> {
    result: T;
    event: EventInput;
    clearDraft?: string;
}

/** How `init` treated the project `.gitignore`. */
export type GitignoreOutcome = "patched" | "unchanged" | "absent";

const INNER_GITIGNORE = [
    "draft.json",
    "server.json",
    ".lock",
    "*.tmp",
].join("\n") + "\n";

/** The `.ac/` folders a project commits: the hub, and the design files its README links to. */
const TRACKED_DIRS = [
    "review",
    "design",
] as const;
const LOCK_RETRY_MS = 25;
const LOCK_TIMEOUT_MS = 5_000;
const LOCK_STALE_MS = 30_000;
const sleepCell = new Int32Array(new SharedArrayBuffer(4));

/**
 * The `.ac/review/` directory of one project: `hub.json` (the committed document), `events.jsonl`
 * (the committed append-only log an agent tails) and the local-only `draft.json`. Every write runs
 * under `.lock`, and a hub change goes through a sibling temp file and a rename, so a reader never
 * sees a half-written document. All I/O is synchronous.
 */
export class ReviewStore {
    readonly dir: string;
    readonly hubPath: string;
    readonly eventsPath: string;
    readonly draftPath: string;
    readonly lockPath: string;
    private readonly clock: () => Date;

    constructor(readonly root: string, opts: { now?: () => Date } = {}) {
        this.dir = join(root, ".ac", "review");
        this.hubPath = join(this.dir, "hub.json");
        this.eventsPath = join(this.dir, "events.jsonl");
        this.draftPath = join(this.dir, "draft.json");
        this.lockPath = join(this.dir, ".lock");
        this.clock = opts.now ?? (() => new Date());
    }

    /**
     * Creates the review directory, its `.gitignore` and an empty hub at round 1. An existing
     * `hub.json` is never overwritten, so a repeated init is safe; `created` says whether this call
     * wrote it. An existing hub still gets its `README.md` regenerated. The project `.gitignore` is patched so an ignored `.ac/` still lets `.ac/review/` in.
     */
    static init(
        root: string,
        opts: { title: string; lang: Lang; now?: () => Date },
    ): { store: ReviewStore; created: boolean; gitignore: GitignoreOutcome } {
        const store = new ReviewStore(root, { now: opts.now });
        mkdirSync(store.dir, { recursive: true });
        writeFileSync(join(store.dir, ".gitignore"), INNER_GITIGNORE, "utf8");
        const created = store.withLock(() => {
            if (store.exists()) {
                store.writeReadme(store.read());
                return false;
            }
            store.writeHub({
                version: 1,
                title: opts.title,
                lang: opts.lang,
                round: 1,
                groups: [],
                items: [],
                decisions: [],
            });
            return true;
        });
        return {
            store,
            created,
            gitignore: patchProjectGitignore(join(root, ".gitignore")),
        };
    }

    /** The store's current time as ISO-8601 UTC at seconds precision. */
    timestamp(): string {
        return this.clock().toISOString().replace(/\.\d{3}Z$/, "Z");
    }

    exists(): boolean {
        return existsSync(this.hubPath);
    }

    /** Reads and validates `hub.json`; a missing or malformed document throws ReviewError. */
    read(): Hub {
        let raw: string;
        try {
            raw = readFileSync(this.hubPath, "utf8");
        } catch (error) {
            if (isErrno(error, "ENOENT")) {
                throw new ReviewError(`no review hub at ${this.dir}; run \`ac review init\``);
            }
            throw error;
        }
        let value: unknown;
        try {
            value = JSON.parse(raw);
        } catch (error) {
            if (error instanceof SyntaxError) {
                throw new ReviewError(`${this.hubPath}: invalid JSON (${error.message})`);
            }
            throw error;
        }
        return parseHub(value, this.hubPath);
    }

    /** Runs `fn` on the hub under the lock and writes the document back; a throw writes nothing. */
    mutate<T>(fn: (hub: Hub) => T): T {
        return this.withLock(() => {
            const hub = this.read();
            const result = fn(hub);
            this.writeHub(hub);
            return result;
        });
    }

    /** Rewrites README.md from the current hub, for a change outside it such as a still that now exists. */
    refreshReadme(): void {
        this.withLock(() => this.writeReadme(this.read()));
    }

    /** Appends one event under the lock and returns it with its `seq` and `at`. */
    append(event: EventInput): ReviewEvent {
        return this.withLock(() => this.appendUnlocked(event));
    }

    /**
     * Applies a hub change and appends the event recording it under one lock acquisition, so the
     * log never shows a change the hub lacks or the reverse. A throw from `fn` writes nothing.
     */
    transact<T>(fn: (hub: Hub) => Transaction<T>): T {
        return this.withLock(() => {
            const hub = this.read();
            const { result, event, clearDraft } = fn(hub);
            this.writeHub(hub);
            this.appendUnlocked(event);
            if (clearDraft !== undefined) {
                this.writeDraftUnlocked(clearDraft, null);
            }
            return result;
        });
    }

    /** The events after `seq` `after`, oldest first. A trailing line still being written is skipped. */
    events(after: number): ReviewEvent[] {
        return this.completeLines()
            .slice(after)
            .map((line) => JSON.parse(line) as ReviewEvent);
    }

    lastSeq(): number {
        return this.completeLines().length;
    }

    /** The unsent drafts keyed by `${target}:${id}`. */
    readDraft(): Record<string, Draft> {
        let raw: string;
        try {
            raw = readFileSync(this.draftPath, "utf8");
        } catch (error) {
            if (isErrno(error, "ENOENT")) {
                return {};
            }
            throw error;
        }
        return JSON.parse(raw) as Record<string, Draft>;
    }

    /** Stores the draft for `key` (`${target}:${id}`), or deletes it when `draft` is null. */
    writeDraft(key: string, draft: Draft | null): void {
        const [target, id, ...rest] = key.split(":");
        if (rest.length > 0 || (target !== "item" && target !== "decision") || !ID_PATTERN.test(id ?? "")) {
            throw new ReviewError(`draft key must be item:<id> or decision:<id>, got "${key}"`);
        }
        this.withLock(() => this.writeDraftUnlocked(key, draft));
    }

    private writeDraftUnlocked(key: string, draft: Draft | null): void {
        const drafts = this.readDraft();
        if (draft === null) {
            if (!(key in drafts)) {
                return;
            }
            delete drafts[key];
        } else {
            drafts[key] = draft;
        }
        writeAtomic(this.draftPath, JSON.stringify(drafts, null, 2) + "\n");
    }

    private appendUnlocked(input: EventInput): ReviewEvent {
        this.dropPartialLine();
        const event: ReviewEvent = {
            seq: this.lastSeq() + 1,
            at: this.timestamp(),
            ...input,
        };
        appendFileSync(this.eventsPath, JSON.stringify(event) + "\n", "utf8");
        return event;
    }

    /**
     * Cuts an unterminated last line. Only a lock holder appends, so under the lock such a line is
     * what a writer that crashed mid-append left; appending after it would fuse two events into one
     * line that no reader can parse.
     */
    private dropPartialLine(): void {
        const size = statSync(this.eventsPath, { throwIfNoEntry: false })?.size ?? 0;
        if (size === 0) {
            return;
        }
        const raw = readFileSync(this.eventsPath, "utf8");
        if (!raw.endsWith("\n")) {
            truncateSync(this.eventsPath, Buffer.byteLength(raw.slice(0, raw.lastIndexOf("\n") + 1)));
        }
    }

    /**
     * Renders the README before replacing `hub.json`, so a hub the renderer rejects is never
     * committed without its event.
     */
    private writeHub(hub: Hub): void {
        const readme = this.renderReadme(hub);
        writeAtomic(this.hubPath, JSON.stringify(hub, null, 2) + "\n");
        writeAtomic(this.readmePath, readme);
    }

    /** Regenerates the Markdown view GitHub shows beside `hub.json`; the caller holds the lock. */
    private writeReadme(hub: Hub): void {
        writeAtomic(this.readmePath, this.renderReadme(hub));
    }

    private renderReadme(hub: Hub): string {
        return renderReadme(hub, { exists: (path) => existsSync(join(this.root, path)) });
    }

    private get readmePath(): string {
        return join(this.dir, "README.md");
    }

    private completeLines(): string[] {
        let raw: string;
        try {
            raw = readFileSync(this.eventsPath, "utf8");
        } catch (error) {
            if (isErrno(error, "ENOENT")) {
                return [];
            }
            throw error;
        }
        // Every complete line ends in a newline, so the last split element is "" or a partial line.
        return raw.split("\n").slice(0, -1);
    }

    private withLock<T>(fn: () => T): T {
        this.acquireLock();
        try {
            return fn();
        } finally {
            unlinkIfPresent(this.lockPath);
        }
    }

    private acquireLock(): void {
        const deadline = Date.now() + LOCK_TIMEOUT_MS;
        for (;;) {
            try {
                const fd = openSync(this.lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
                try {
                    writeSync(fd, String(process.pid));
                } finally {
                    closeSync(fd);
                }
                return;
            } catch (error) {
                if (!isErrno(error, "EEXIST")) {
                    throw error;
                }
            }
            if (this.removeStaleLock()) {
                continue;
            }
            if (Date.now() >= deadline) {
                throw new ReviewError(`timed out after ${LOCK_TIMEOUT_MS} ms waiting for ${this.lockPath}`);
            }
            Atomics.wait(sleepCell, 0, 0, LOCK_RETRY_MS);
        }
    }

    /** Removes a lock older than the stale age or held by a dead pid; true when it is gone. */
    private removeStaleLock(): boolean {
        let modified: number;
        let holder: string;
        try {
            modified = statSync(this.lockPath).mtimeMs;
            holder = readFileSync(this.lockPath, "utf8");
        } catch (error) {
            if (isErrno(error, "ENOENT")) {
                return true;
            }
            throw error;
        }
        // An empty holder is a lock whose owner has not written its pid yet; only age retires it.
        const pid = Number.parseInt(holder, 10);
        const stale = Date.now() - modified > LOCK_STALE_MS || (Number.isInteger(pid) && !isAlive(pid));
        if (!stale) {
            return false;
        }
        // Two waiters can both judge the same lock stale; the second must not delete the fresh lock the
        // first created meanwhile. Renaming is atomic, so whoever moves the file away owns what it moved,
        // and a moved lock that is not the one judged stale is put back.
        const moved = `${this.lockPath}.${process.pid}.stale`;
        try {
            renameSync(this.lockPath, moved);
        } catch (error) {
            if (isErrno(error, "ENOENT")) {
                return true;
            }
            throw error;
        }
        if (readFileSync(moved, "utf8") !== holder) {
            renameSync(moved, this.lockPath);
            return false;
        }
        unlinkIfPresent(moved);
        return true;
    }
}

/**
 * Lets `.ac/review/` and `.ac/design/` through a project `.gitignore` that ignores `.ac/`: a
 * whole-directory rule becomes `.ac/*` (git cannot re-include a path whose parent directory is
 * excluded), and each `.ac/*` rule gains the negations no later line already carries. The README
 * the hub writes links to `.ac/design/` stills, so ignoring that folder breaks every image on GitHub.
 */
function patchProjectGitignore(path: string): GitignoreOutcome {
    let raw: string;
    try {
        raw = readFileSync(path, "utf8");
    } catch (error) {
        if (isErrno(error, "ENOENT")) {
            return "absent";
        }
        throw error;
    }
    const lines = raw.split("\n");
    const patched: string[] = [];
    let changed = false;
    for (const [index, line] of lines.entries()) {
        const rule = line.trimEnd();
        const wholeDir = [".ac/", ".ac", "/.ac/", "/.ac"].includes(rule);
        if (!wholeDir && rule !== ".ac/*" && rule !== "/.ac/*") {
            patched.push(line);
            continue;
        }
        patched.push(wholeDir ? (rule.startsWith("/") ? "/.ac/*" : ".ac/*") : line);
        const later = lines.slice(index + 1).map((next) => next.trimEnd());
        const missing = TRACKED_DIRS.filter((dir) => !later.some((next) => isNegationOf(next, dir)));
        patched.push(...missing.map((dir) => `!.ac/${dir}/`));
        changed ||= wholeDir || missing.length > 0;
    }
    if (!changed) {
        return "unchanged";
    }
    writeFileSync(path, patched.join("\n"), "utf8");
    return "patched";
}

function isNegationOf(rule: string, dir: string): boolean {
    return [
        `!.ac/${dir}/`,
        `!.ac/${dir}`,
        `!/.ac/${dir}/`,
        `!/.ac/${dir}`,
    ].includes(rule);
}

/** Writes through a sibling temp file and a rename, so the target is either old or new, never partial. */
function writeAtomic(path: string, content: string): void {
    const temporary = `${path}.${process.pid}.tmp`;
    // The caller holds the lock, so a leftover temp of this pid is a crash remnant and is truncated.
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW;
    const fd = openSync(temporary, flags, 0o644);
    try {
        writeSync(fd, content);
    } finally {
        closeSync(fd);
    }
    renameSync(temporary, path);
}

/** Whether `pid` names a running process; one owned by another user counts as running. */
export function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        if (isErrno(error, "ESRCH")) {
            return false;
        }
        // EPERM: the process exists but belongs to another user.
        if (isErrno(error, "EPERM")) {
            return true;
        }
        throw error;
    }
}

/** Removes `path`; a file that is already gone counts as removed. */
export function unlinkIfPresent(path: string): void {
    try {
        unlinkSync(path);
    } catch (error) {
        if (!isErrno(error, "ENOENT")) {
            throw error;
        }
    }
}

export function isErrno(error: unknown, code: string): boolean {
    return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}
