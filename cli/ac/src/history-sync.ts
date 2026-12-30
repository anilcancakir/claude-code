import { open, readdir, stat as statAsync } from "node:fs/promises";
import { readFile as readFileAsync } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { decideRead, fingerprint, isUntouched, splitDelta } from "./history-cursor.ts";
import { distillLine, resolveSessionMeta } from "./history-distill.ts";
import type { DistillContext, DistillOutcome, DistillRow } from "./history-distill.ts";
import type {
    HistoryIngestRequest,
    HistoryQuarantineEntry,
    HistorySessionRecord,
    HistorySource,
    HistoryStore,
} from "./history-store.ts";

/**
 * The walk-plus-freshness-plus-incremental-ingest driver: `syncArchive` composes Step 4's read
 * decisions, Step 5's distiller and Step 7's store writes into one loop over every `*.jsonl`
 * transcript under a root, for whichever tool's on-disk format {@link HistoryTranscriptFormat} names.
 *
 * Both the filesystem and the store arrive injected through {@link HistorySyncOptions}, and this
 * module holds only an `import type` of `HistoryStore`, never a value import, so the `bun test`
 * suite can drive the whole loop against a fake store with no `node:sqlite` in the process.
 */

/** The window size Claude Code's own `readLiteMetadata` uses for both the head and tail probe. */
const HEAD_WINDOW_BYTES = 65536;
const TAIL_WINDOW_BYTES = 65536;

/**
 * How much of a body one read takes. A JavaScript string holds at most 512 MB and a session with many
 * screenshots passes 1 GB, so a whole body cannot be decoded at once.
 */
const BODY_WINDOW_BYTES = 64 * 1024 * 1024;

/** One file's size and last-modified time, the two facts `decideRead` and the mtime sort need. */
export interface HistoryFileStat {
    readonly size: number;
    readonly mtimeMs: number;
}

/** The subagent metadata a `.meta.json` sibling supplies, when it exists. */
export interface HistorySubagentMeta {
    readonly agentType: string | undefined;
    readonly description: string | undefined;
}

/** Lists every `*.jsonl` under `root`, without descending into a directory named in `skipped`. */
export type ListSessionFilesFn = (root: string, skipped?: ReadonlySet<string>) => Promise<readonly string[]>;
export type StatFileFn = (path: string) => Promise<HistoryFileStat>;
export type ReadFileRangeFn = (path: string, start: number, end: number) => Promise<Buffer>;
export type ReadSubagentMetaFn = (metaPath: string) => Promise<HistorySubagentMeta | undefined>;

/** Injected collaborators, so a test drives the whole loop against the Step 1 fixture with no IO against `~/.claude`. */
export interface HistorySyncDeps {
    readonly listSessionFiles?: ListSessionFilesFn;
    readonly statFile?: StatFileFn;
    readonly readFileRange?: ReadFileRangeFn;
    readonly readSubagentMeta?: ReadSubagentMetaFn;
}

/** One transcript file's identity, worked out from its path shape alone, with no content read required. */
export interface ClassifiedTranscript {
    readonly isSubagent: boolean;
    /** The manifest key: unique per FILE across every format sharing one archive. */
    readonly transcriptKey: string;
    /** A subagent transcript carries its PARENT session's id. */
    readonly sessionId: string;
}

/** The resolved collaborators a format's metadata resolver may read through. */
export interface HistoryTranscriptIo {
    readonly statFile: StatFileFn;
    readonly readFileRange: ReadFileRangeFn;
    readonly readSubagentMeta: ReadSubagentMetaFn;
}

/** What a format's metadata resolver is handed for one transcript that is about to be ingested. */
export interface TranscriptMetaRequest {
    readonly path: string;
    readonly transcript: ClassifiedTranscript;
    readonly size: number;
    /** The storage-time head window: bytes `[0, min(headWindowBytes, newCursor))`, all complete lines' worth. */
    readonly head: Buffer;
    readonly tailWindowBytes: number;
    readonly io: HistoryTranscriptIo;
}

/** Session metadata plus the subagent label, as one format resolves them. */
export interface TranscriptMeta {
    readonly projectPath: string | undefined;
    readonly title: string | undefined;
    readonly firstPrompt: string;
    readonly agentType: string | undefined;
}

/**
 * The per-format parts of a sync pass; the cursor, fingerprint and ingest loop around them is shared.
 *
 * `classify` returns `undefined` for a `*.jsonl` file that is not a transcript of this format, and such
 * a file is dropped before it is stat-ed or counted. `distillLine` gets the classification because a
 * format whose lines do not name their own session (Kiro) has to take it from the path.
 */
export interface HistoryTranscriptFormat {
    readonly source: HistorySource;
    /** Names of directories that never hold a transcript, so the walk stays out of them. */
    readonly skippedDirectories?: ReadonlySet<string>;
    classify(path: string, root: string): ClassifiedTranscript | undefined;
    resolveMeta(request: TranscriptMetaRequest): Promise<TranscriptMeta>;
    distillLine(line: string, ctx: DistillContext, transcript: ClassifiedTranscript): DistillOutcome;
}

/** What one `syncArchive` call needs: where to walk, which store to write to, and optional tuning. */
export interface HistorySyncOptions {
    readonly root: string;
    readonly store: HistoryStore;
    /** The on-disk format under `root`. Defaults to {@link claudeCodeTranscriptFormat}. */
    readonly format?: HistoryTranscriptFormat;
    readonly fs?: HistorySyncDeps;
    /**
     * Bounds how many of the discovered files this pass processes, applied AFTER the mtime-
     * descending sort. The prior art (`claude-historian` issue #70) applied its cap before the
     * sort and silently dropped the most recently modified sessions; this option exists so a
     * future bounded call (a CLI `--limit` flag, for instance) cannot repeat that mistake.
     */
    readonly maxFiles?: number;
    /** Overrides {@link HEAD_WINDOW_BYTES} for tests; production callers should leave this unset. */
    readonly headWindowBytes?: number;
    /** Overrides {@link TAIL_WINDOW_BYTES} for tests; production callers should leave this unset. */
    readonly tailWindowBytes?: number;
    /** Overrides {@link BODY_WINDOW_BYTES} for tests; production callers should leave this unset. */
    readonly bodyWindowBytes?: number;
}

/** The first transcript a pass could not read, with the filesystem error it hit. */
export interface HistorySyncFailure {
    readonly path: string;
    readonly message: string;
}

/** What one `syncArchive` pass accomplished. */
export interface HistorySyncReport {
    readonly filesScanned: number;
    readonly filesVanished: number;
    /**
     * Files whose own read failed with a filesystem error other than `ENOENT` (a permission
     * failure, an IO error), counted so one unreadable transcript degrades that file rather than
     * failing the whole pass and, through it, the search that triggered the pass. Optional for the
     * same reason as {@link HistorySyncReport.skipped}: a report literal written before this field
     * existed, in another module's test, still type-checks. `syncArchive` always sets it.
     */
    readonly filesFailed: number;
    /** Set whenever `filesFailed` is above zero: the first failed file in processing order. */
    readonly firstFailure?: HistorySyncFailure;
    readonly rowsAdded: number;
    readonly quarantined: number;
    /**
     * Lines whose every block was a type the distiller KNOWS and deliberately does not index
     * (`thinking`, `image`, a successful `tool_result`). Counted here, never handed to the store
     * as a {@link HistoryQuarantineEntry}: conflating the two is the defect that once turned a
     * 296 MB archive into 4 GB. Optional so a report literal built before this field existed
     * (a fake `syncArchive` stub in another step's test) still type-checks; `syncArchive` itself
     * always sets it.
     */
    readonly skipped: number;
    readonly redactions: number;
    readonly elapsedMillis: number;
    readonly changed: boolean;
}

/**
 * Reads the `code` off a thrown value, without an `any` cast, when it looks like a POSIX errno.
 *
 * The shape test matters more than it looks. A `libuv` errno is `ENOENT`, `EACCES`, `EIO`: capital
 * letters and digits only. Node's OWN error codes are also strings on the same property and also
 * start with `E`, `ERR_SQLITE_ERROR` among them, so a per-file catch that classified on the mere
 * presence of `code` would swallow a malformed-archive failure from the store and report it as one
 * unreadable transcript. The underscore is what separates the two families.
 */
function errnoCode(err: unknown): string | undefined {
    if (typeof err !== "object" || err === null || !("code" in err)) {
        return undefined;
    }

    const code = (err as { code?: unknown }).code;

    return typeof code === "string" && /^E[A-Z0-9]+$/.test(code) ? code : undefined;
}

export function isEnoentError(err: unknown): boolean {
    return errnoCode(err) === "ENOENT";
}

/** Recursively lists every `*.jsonl` file's absolute path under `root`, depth-first. */
async function defaultListSessionFiles(root: string, skipped?: ReadonlySet<string>): Promise<readonly string[]> {
    const results: string[] = [];

    async function walk(dir: string): Promise<void> {
        let entries;
        try {
            entries = await readdir(dir, { withFileTypes: true });
        } catch (err) {
            if (isEnoentError(err)) {
                return;
            }
            throw err;
        }

        for (const entry of entries) {
            const entryPath = join(dir, entry.name);
            if (entry.isDirectory()) {
                if (skipped?.has(entry.name) !== true) {
                    await walk(entryPath);
                }
            } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
                results.push(entryPath);
            }
        }
    }

    await walk(root);
    return results;
}

async function defaultStatFile(path: string): Promise<HistoryFileStat> {
    const stats = await statAsync(path);
    return { size: stats.size, mtimeMs: stats.mtimeMs };
}

/** Reads the byte range `[start, end)` from `path` through a single file handle. */
async function defaultReadFileRange(path: string, start: number, end: number): Promise<Buffer> {
    const length = Math.max(0, end - start);
    if (length === 0) {
        return Buffer.alloc(0);
    }

    const handle = await open(path, "r");
    try {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, start);
        return buffer.subarray(0, bytesRead);
    } finally {
        await handle.close();
    }
}

/**
 * Reads a subagent transcript's sibling `.meta.json`; a missing file is not an error, just no label.
 *
 * An unparseable file is not an error either, and that is a deliberate decision rather than a
 * swallowed failure: this file is read while another Claude Code session may be writing it as it
 * spawns subagents, so half a JSON document is a routine race. The worst outcome of ignoring it is
 * one subagent's rows carrying no `agentType`; the worst outcome of throwing is a whole sync pass,
 * and the search that triggered it, failing over a label. Only a `SyntaxError` is treated this way;
 * anything else `JSON.parse` could throw propagates.
 */
async function defaultReadSubagentMeta(metaPath: string): Promise<HistorySubagentMeta | undefined> {
    let raw: string;
    try {
        raw = await readFileAsync(metaPath, "utf8");
    } catch (err) {
        if (isEnoentError(err)) {
            return undefined;
        }
        throw err;
    }

    let parsed: { agentType?: unknown; description?: unknown };
    try {
        parsed = JSON.parse(raw) as { agentType?: unknown; description?: unknown };
    } catch (err) {
        if (err instanceof SyntaxError) {
            return undefined;
        }
        throw err;
    }

    return {
        agentType: typeof parsed.agentType === "string" ? parsed.agentType : undefined,
        description: typeof parsed.description === "string" ? parsed.description : undefined,
    };
}

/**
 * Classifies a `*.jsonl` path as a main transcript or a nested subagent transcript, and derives
 * the manifest key and the session id purely from the path shape.
 *
 * The `subagents/` PATH POSITION is the signal, not the filename pattern: a subagent id is
 * measured to be 17 characters starting with `a`, never a UUID, but keying detection on that
 * shape would be fragile against a future id format. A subagent transcript's `sessionId` is the
 * PARENT session id, recovered from the directory two levels up
 * (`<project>/<session-id>/subagents/agent-<id>.jsonl`), because a subagent transcript's own
 * lines carry their parent's session id, not one of their own.
 *
 * **The manifest key identifies a FILE, not a session, and that correction is the whole point of
 * this function taking `root`.** A byte cursor is only meaningful against one specific file, and a
 * session id does not name one: measured live on this machine, the session uuid
 * `3e19ee0b-d0bb-4aa1-9052-6ed71f290745` exists as a transcript under BOTH
 * `-Users-anilcan-Code-tools-myco-backup` (6,082,328 bytes) and `-Users-anilcan-Code-tools-myco`
 * (29,622 bytes). Sharing one manifest row between them has each pass read a cursor belonging to
 * the other file, and either flips that row forever (a 6 MB transcript re-read and re-distilled on
 * every single tool call) or, when the two files share their 64 KB head, starts an
 * `append-from-cursor` read mid-line in the other file and loses every line between the two cursors
 * with no error anywhere.
 *
 * The key is therefore the path RELATIVE to the walked root, not the absolute path: relocating the
 * whole `~/.claude` tree (`CLAUDE_CONFIG_DIR` points somewhere else) then keeps every key valid.
 * The plan's earlier "never key on the file path" rule rested on `"type":"relocated"` records
 * moving a session's directory, and that premise is measured false: a relocation writes
 * `{"type":"relocated","relocatedCwd":...}` INTO the existing transcript and leaves the file where
 * it is (verified on `-Users-anilcan-Code-fluttersdk-uptizm/3e57c0f1-...jsonl`, whose relocated cwd
 * has no project directory of its own), and the reference implementation never renames a transcript.
 * `dev:ino` from `stat` was the other candidate and is rejected in the report: it cannot survive a
 * backup restore, it inherits a stale cursor when an inode is recycled after a `cleanupPeriodDays`
 * deletion, and it would force `HistoryFileStat` to grow two fields that every injected `statFile`
 * fake in the suite would have to supply.
 */
function classifyClaudeCodeTranscript(path: string, root: string): ClassifiedTranscript {
    const parentDir = dirname(path);
    const transcriptKey = relative(root, path);

    if (basename(parentDir) === "subagents") {
        return {
            isSubagent: true,
            transcriptKey,
            sessionId: basename(dirname(parentDir)),
        };
    }

    return {
        isSubagent: false,
        transcriptKey,
        sessionId: basename(path, ".jsonl"),
    };
}

/**
 * Resolves title, first prompt and project path from the head and tail windows, and a subagent's label
 * from its sibling `.meta.json` (`agent-<id>.jsonl` beside `agent-<id>.meta.json`), never a per-row field.
 */
async function resolveClaudeCodeMeta(request: TranscriptMetaRequest): Promise<TranscriptMeta> {
    const tailLength = Math.min(request.tailWindowBytes, request.size);
    const tailStart = Math.max(0, request.size - tailLength);
    const tailBuffer = await request.io.readFileRange(request.path, tailStart, request.size);
    const meta = resolveSessionMeta(request.head.toString("utf8"), tailBuffer.toString("utf8"));

    const subagentMeta = request.transcript.isSubagent
        ? await request.io.readSubagentMeta(
            join(dirname(request.path), `${basename(request.path, ".jsonl")}.meta.json`),
        )
        : undefined;

    return {
        projectPath: meta.projectPath,
        title: meta.title,
        firstPrompt: meta.firstPrompt,
        agentType: subagentMeta?.agentType,
    };
}

/** Claude Code's `~/.claude/projects` layout: every `*.jsonl` under the root is a transcript. */
export const claudeCodeTranscriptFormat: HistoryTranscriptFormat = {
    source: "claude-code",
    classify: classifyClaudeCodeTranscript,
    resolveMeta: resolveClaudeCodeMeta,
    distillLine: (line: string, ctx: DistillContext): DistillOutcome => distillLine(line, ctx),
};

/** One transcript that stat succeeded on, paired with its stat, awaiting the mtime sort. */
interface StatedFile {
    readonly path: string;
    readonly transcript: ClassifiedTranscript;
    readonly stat: HistoryFileStat;
}

/**
 * Walks `root`, stats every discovered `*.jsonl` file the format classifies as a transcript, and
 * returns them sorted by mtime descending. A file that vanishes between the walk and its stat (a
 * genuine race: a `cleanupPeriodDays` sweep, a `relocated` move) is counted rather than treated as
 * fatal; any other stat failure propagates, because a narrow catch here must re-throw what it does
 * not recognize.
 */
async function walkAndStat(
    root: string,
    format: HistoryTranscriptFormat,
    listSessionFiles: ListSessionFilesFn,
    statFile: StatFileFn,
): Promise<{ readonly files: readonly StatedFile[]; readonly vanished: number }> {
    const candidates = await listSessionFiles(root, format.skippedDirectories);
    const files: StatedFile[] = [];
    let vanished = 0;

    for (const path of candidates) {
        const transcript = format.classify(path, root);
        if (transcript === undefined) {
            continue;
        }

        try {
            const stat = await statFile(path);
            files.push({ path, transcript, stat });
        } catch (err) {
            if (isEnoentError(err)) {
                vanished += 1;
                continue;
            }
            throw err;
        }
    }

    // Sort by mtime descending BEFORE any cap is applied. Capping first (the
    // `claude-historian` issue #70 bug) would keep whichever files the walk happened to list
    // first and silently drop the most recently modified sessions.
    files.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
    return { files, vanished };
}

/** What {@link processFile} accomplished for one transcript, folded into the pass totals by the caller. */
interface ProcessedFile {
    readonly ingested: boolean;
    readonly rowsAdded: number;
    readonly quarantined: number;
    readonly skipped: number;
    readonly redactions: number;
}

/** The offset just after the last newline in `[start, end)`, or `start` when that range holds none. */
async function findLastLineEnd(
    path: string,
    start: number,
    end: number,
    readFileRange: ReadFileRangeFn,
): Promise<number> {
    for (let until = end; until > start;) {
        const from = Math.max(start, until - TAIL_WINDOW_BYTES);
        const newline = (await readFileRange(path, from, until)).lastIndexOf(0x0a);
        if (newline !== -1) {
            return from + newline + 1;
        }
        until = from;
    }
    return start;
}

/**
 * Yields the lines of `[start, end)`, one window at a time; `end` must sit just after a newline. Yields
 * `undefined` and stops when the file was cut meanwhile, because the lines so far are then no whole body.
 */
async function* readLineWindows(
    path: string,
    start: number,
    end: number,
    windowBytes: number,
    readFileRange: ReadFileRangeFn,
): AsyncGenerator<readonly string[] | undefined> {
    let size = windowBytes;
    for (let from = start; from < end;) {
        const until = Math.min(from + size, end);
        const buffer = await readFileRange(path, from, until);
        if (buffer.length < until - from) {
            yield undefined;
            return;
        }
        const { lines, advanceBy } = splitDelta(buffer, false);
        if (advanceBy === 0 && until === end) {
            yield undefined;
            return;
        }
        // A line longer than the window needs a larger one.
        size = advanceBy === 0 ? size * 2 : windowBytes;
        from += advanceBy;
        yield lines;
    }
}

/** Sums every redaction count across every kind into one total for the report. */
function sumRedactionCounts(redactions: Partial<Record<string, number>>): number {
    let total = 0;
    for (const count of Object.values(redactions)) {
        total += count ?? 0;
    }
    return total;
}

/**
 * Processes one file: decides how much to read, distills the lines it gets, and hands the
 * result to the store in a single ingest call.
 *
 * The head fingerprint fed to `decideRead` is windowed against the file's PRIOR cursor, not its
 * current size: for a file smaller than {@link HEAD_WINDOW_BYTES}, windowing against current
 * size would pull newly appended bytes into the "head" on every pass, changing the fingerprint
 * on every legitimate append and forcing a full re-read forever. Windowing against the prior
 * cursor instead reads only bytes already known stable, so a clean append never perturbs it. The
 * fingerprint that gets STORED for the next comparison is windowed against the cursor this pass
 * produces, so the next pass's decision window lines up exactly with what was stored here.
 */
async function processFile(
    file: StatedFile,
    store: HistoryStore,
    deps: {
        readonly format: HistoryTranscriptFormat;
        readonly io: HistoryTranscriptIo;
        readonly headWindowBytes: number;
        readonly tailWindowBytes: number;
        readonly bodyWindowBytes: number;
    },
): Promise<ProcessedFile> {
    const classified = file.transcript;
    const manifestEntry = store.getManifestEntry(classified.transcriptKey);
    const priorCursor = manifestEntry?.cursor ?? 0;
    if (isUntouched(manifestEntry, file.stat)) {
        return { ingested: false, rowsAdded: 0, quarantined: 0, skipped: 0, redactions: 0 };
    }

    // 1. Decision-time head window: anchored to the prior cursor (or the whole file, on a first
    //    ingest, where decideRead ignores the fingerprint anyway) so growth past it never
    //    perturbs the up-to-date comparison.
    const decisionHeadLength = Math.min(
        deps.headWindowBytes,
        manifestEntry === undefined ? file.stat.size : priorCursor,
    );
    const decisionHeadBuffer = await deps.io.readFileRange(file.path, 0, decisionHeadLength);
    const decisionHeadFingerprint = fingerprint(decisionHeadBuffer);

    const decision = decideRead(manifestEntry, {
        size: file.stat.size,
        headFingerprint: decisionHeadFingerprint,
    });

    if (decision === "up-to-date") {
        return { ingested: false, rowsAdded: 0, quarantined: 0, skipped: 0, redactions: 0 };
    }

    // 2. Take only what is needed: the delta from the cursor when appending, the whole file on
    //    a full re-read, and in both cases nothing past the last complete line.
    const readStart = decision === "append-from-cursor" ? priorCursor : 0;
    const newCursor = await findLastLineEnd(file.path, readStart, file.stat.size, deps.io.readFileRange);

    // 3. A non-up-to-date decision does not guarantee new content: a file whose only unconsumed
    //    bytes are still a torn, newline-less tail advances by zero every single pass. Skip the
    //    write entirely rather than re-ingesting nothing forever.
    if (newCursor === readStart && newCursor === priorCursor) {
        return { ingested: false, rowsAdded: 0, quarantined: 0, skipped: 0, redactions: 0 };
    }

    // 4. Storage-time head window: anchored to the NEW cursor, so the next pass's decision
    //    window (bounded by the manifest's now-updated cursor) reads back these exact bytes.
    const storageHeadLength = Math.min(deps.headWindowBytes, newCursor);
    const storageHeadBuffer = storageHeadLength === decisionHeadLength
        ? decisionHeadBuffer
        : await deps.io.readFileRange(file.path, 0, storageHeadLength);
    const storageHeadFingerprint = fingerprint(storageHeadBuffer);

    // 5. Resolve session metadata and the subagent label the way this format stores them,
    //    reusing the head buffer already in hand.
    const meta = await deps.format.resolveMeta({
        path: file.path,
        transcript: classified,
        size: file.stat.size,
        head: storageHeadBuffer,
        tailWindowBytes: deps.tailWindowBytes,
        io: deps.io,
    });

    // 6. Distill every complete new line into rows, skipped lines and quarantine entries.
    const ctx: DistillContext = {
        projectPath: meta.projectPath ?? "",
        isSubagent: classified.isSubagent,
        agentType: meta.agentType,
    };

    const rows: DistillRow[] = [];
    const quarantined: HistoryQuarantineEntry[] = [];
    let skippedLines = 0;
    const windows = readLineWindows(file.path, readStart, newCursor, deps.bodyWindowBytes, deps.io.readFileRange);
    for await (const lines of windows) {
        if (lines === undefined) {
            // Cut while it was read. The next pass sees the new size and decides afresh.
            return { ingested: false, rowsAdded: 0, quarantined: 0, skipped: 0, redactions: 0 };
        }
        for (const line of lines) {
            const outcome = deps.format.distillLine(line, ctx, classified);
            if (outcome.outcome === "rows") {
                rows.push(...outcome.rows);
            } else if (outcome.outcome === "skipped") {
                // A block type the distiller KNOWS and deliberately does not index. Counted here,
                // never handed to the store: quarantining these is the defect this fixture's
                // correction exists to catch.
                skippedLines += 1;
            } else if (outcome.outcome === "quarantine") {
                quarantined.push({
                    sessionId: classified.sessionId,
                    projectPath: ctx.projectPath,
                    sourcePath: file.path,
                    raw: outcome.raw,
                });
            }
        }
    }

    // 7. A subagent transcript shares its parent's session id, so it must never write a session
    //    record: doing so would overwrite the parent MAIN session's already-resolved title with
    //    a subagent transcript's own (usually empty) title chain.
    const session: HistorySessionRecord | undefined = classified.isSubagent
        ? undefined
        : {
            sessionId: classified.sessionId,
            projectPath: meta.projectPath,
            title: meta.title,
            firstPrompt: meta.firstPrompt,
            mtime: file.stat.mtimeMs,
            isSubagent: false,
            agentType: undefined,
            source: deps.format.source,
        };

    const request: HistoryIngestRequest = {
        transcriptKey: classified.transcriptKey,
        sessionId: classified.sessionId,
        source: deps.format.source,
        priorCursor,
        cursor: newCursor,
        headFingerprint: storageHeadFingerprint,
        rows,
        quarantined,
        session,
    };

    const result = store.ingest(request);
    return {
        ingested: true,
        rowsAdded: result.rowsAdded,
        quarantined: result.quarantined,
        skipped: skippedLines,
        redactions: sumRedactionCounts(result.redactions),
    };
}

/**
 * Walks one tool's transcript root, decides which files need reading, distills their new lines
 * and hands them to the store, all inside one pass.
 *
 * @param opts The root to walk, the store to write into, and optional filesystem injection plus
 *             tuning knobs.
 * @returns A report of how much work this pass did and whether anything actually changed.
 */
export async function syncArchive(opts: HistorySyncOptions): Promise<HistorySyncReport> {
    const startedAt = Date.now();
    const format = opts.format ?? claudeCodeTranscriptFormat;
    const listSessionFiles = opts.fs?.listSessionFiles ?? defaultListSessionFiles;
    const io: HistoryTranscriptIo = {
        statFile: opts.fs?.statFile ?? defaultStatFile,
        readFileRange: opts.fs?.readFileRange ?? defaultReadFileRange,
        readSubagentMeta: opts.fs?.readSubagentMeta ?? defaultReadSubagentMeta,
    };
    const headWindowBytes = opts.headWindowBytes ?? HEAD_WINDOW_BYTES;
    const tailWindowBytes = opts.tailWindowBytes ?? TAIL_WINDOW_BYTES;
    const bodyWindowBytes = opts.bodyWindowBytes ?? BODY_WINDOW_BYTES;

    const { files, vanished } = await walkAndStat(opts.root, format, listSessionFiles, io.statFile);
    const selected = opts.maxFiles === undefined ? files : files.slice(0, opts.maxFiles);

    let rowsAdded = 0;
    let quarantined = 0;
    let skipped = 0;
    let redactions = 0;
    let changed = false;
    let vanishedMidRead = 0;
    let failed = 0;
    let firstFailure: HistorySyncFailure | undefined;

    for (const file of selected) {
        let outcome: ProcessedFile;
        try {
            outcome = await processFile(file, opts.store, {
                format,
                io,
                headWindowBytes,
                tailWindowBytes,
                bodyWindowBytes,
            });
        } catch (err) {
            // One file's filesystem failure is that file's failure. Both causes are reachable
            // rather than theoretical: a `cleanupPeriodDays` sweep takes a transcript between the
            // walk and the read (`ENOENT`, counted exactly as a stat-time disappearance is), and a
            // read can fail outright (`EACCES`, `EIO`). Anything that is not a POSIX errno is a
            // store or programming failure and must take the pass down rather than be counted: the
            // store already decides for itself which of its failures are degraded (`busy`) and
            // which are fatal, and burying a fatal one here would hide a broken archive.
            const code = errnoCode(err);
            if (code === undefined) {
                throw err;
            }
            if (code === "ENOENT") {
                vanishedMidRead += 1;
            } else {
                failed += 1;
                firstFailure ??= { path: file.path, message: err instanceof Error ? err.message : String(err) };
            }
            continue;
        }

        if (outcome.ingested) {
            changed = true;
        }
        rowsAdded += outcome.rowsAdded;
        quarantined += outcome.quarantined;
        skipped += outcome.skipped;
        redactions += outcome.redactions;
    }

    return {
        filesScanned: selected.length,
        filesVanished: vanished + vanishedMidRead,
        filesFailed: failed,
        ...(firstFailure === undefined ? {} : { firstFailure }),
        rowsAdded,
        quarantined,
        skipped,
        redactions,
        elapsedMillis: Date.now() - startedAt,
        changed,
    };
}
