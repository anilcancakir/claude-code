import {
    closeSync,
    fstatSync,
    openSync,
    readdirSync,
    readFileSync,
    readSync,
    renameSync,
    rmSync,
    statSync,
    utimesSync,
    writeSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { uptime } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { resolveRetention } from "./history-retention.ts";
import { resolveProjectsRoot } from "./history-search.ts";
import { openHistoryStore } from "./history-store.ts";
import type { HistoryStoreOptions } from "./history-store.ts";
import { syncArchive } from "./history-sync.ts";
import { isErrno, psList, relaunchDetached } from "./lease.ts";

/**
 * Keeps the transcripts Claude Code writes from filling the disk, one project folder at a time.
 *
 * A resume starts at a session's last compaction, so what stands before it is dead weight: in a
 * long session 95% of the file and more, most of it screenshots. This drops it, removes the
 * subagent files that ended before it, and removes sessions past an age. The history archive keeps
 * the text, so no file is touched that the archive has not read to its end.
 */

export interface TranscriptTrimInput {
    /** A direct child of the projects root, named or as a path. */
    project: string;
    /** Sessions untouched for this many days are removed whole. */
    days: number;
    /** A session to treat as live: a hook runs before Claude Code has registered the one it starts. */
    session?: string;
    dryRun?: boolean;
    detach?: boolean;
}

/** Everything that touches the host, injectable so tests stay inside a scratch root. */
export interface TranscriptTrimDeps {
    projectsRoot: string;
    now: () => number;
    /** When the machine booted: a process that ran before it can hold no file any more. */
    bootedAt: number;
    /** Session ids a running Claude Code process owns. Throws when that cannot be told. */
    liveSessions: () => ReadonlySet<string>;
    /** Reads the project's transcripts into the history archive. A throw stops the trim before it starts. */
    archive: (projectDir: string) => Promise<ProjectArchive>;
    /** Starts `ac <argv>` in a new session with no stdio and returns without waiting for it. */
    spawnDetached: (argv: string[]) => void;
}

/** The history archive as a trim needs it, open for the length of one run. */
export interface ProjectArchive {
    /** Whether the archive has read `path` up to `size` bytes, its whole length. */
    hasRead: (path: string, size: number) => boolean;
    /** Makes the next sync read `path` from its start, which a file cut in the middle needs. */
    forget: (path: string) => void;
    close: () => void;
}

export type TranscriptTrimStatus = "trimmed" | "removed" | "kept" | "would trim" | "would remove";

export interface TranscriptTrimOutcome {
    path: string;
    status: TranscriptTrimStatus;
    reason: string;
    savedBytes: number;
}

export interface TranscriptTrimReport {
    outcomes: TranscriptTrimOutcome[];
    savedBytes: number;
    detached: boolean;
}

export class TranscriptTrimError extends Error {}

const HOUR_MILLIS = 3_600_000;
const DAY_MILLIS = 24 * HOUR_MILLIS;
/** How long a file must rest while the machine stays up before it counts as finished. */
const QUIET_MILLIS = DAY_MILLIS;
const SESSION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;
const CAME_BACK = "came back into use during the trim";
const READ_BYTES = 4 * 1024 * 1024;
/** Every record names its type and subtype near its start; a quoted one deeper in is conversation text. */
const BOUNDARY_WINDOW_BYTES = 3_000;
const BOUNDARY_MARK = Buffer.from('"compact_boundary"');

/** What a killed run leaves behind; `rewrite` names it. */
const DRAFT_FILE = /\.jsonl\.trim-\d+$/;
const SUBAGENT_FILE = /^agent-(a[0-9a-f]{16})\.jsonl$/;
const SUBAGENT_ID = /a[0-9a-f]{16}/g;

/** Conversation and request records: the bulk, and never read again once a compaction follows them. */
const DROPPED_TYPES = new Set([
    "user",
    "assistant",
    "attachment",
    "system",
    "api-request",
    "api-request-blob",
    "api-request-route",
    "api-request-shape",
    "call-started",
    "queue-operation",
]);

/** Session settings written again on every turn, where only the newest line counts. */
const LAST_ONLY_TYPES = new Set([
    "last-prompt",
    "mode",
    "permission-mode",
    "atis-latch",
    "ai-title",
    "custom-title",
    "agent-name",
    "session-owner",
    "worktree-state",
    "relocated",
    "cost-state",
    "tools-used",
]);

/** Attachments of the same kind: a resume takes the system prompt and the reply language from them. */
const LAST_ONLY_ATTACHMENTS = new Set([
    "prompt_snapshot",
    "language",
]);

interface TranscriptRecord {
    type?: string;
    subtype?: string;
    uuid?: string;
    parentUuid?: string | null;
    timestamp?: string;
    isMeta?: boolean;
    isCompactSummary?: boolean;
    isSidechain?: boolean;
    turnOrigin?: string;
    toolUseResult?: unknown;
    attachment?: { type?: string; origin?: { kind?: string } };
    compactMetadata?: {
        preservedSegment?: unknown;
        preservedMessages?: { uuids?: string[]; allUuids?: string[] };
    };
    id?: string;
    base?: string;
    tail?: string[];
    hash?: string;
    shapeHash?: string;
}

interface Boundary {
    line: number;
    record: TranscriptRecord;
    /** The messages from before the compaction that it carried over: they are still in context. */
    preserved: ReadonlySet<string>;
    /** Subagents the session's context still names: a message to one reads its file again. */
    namedAgents: ReadonlySet<string>;
}

interface TrimPlan {
    /** Every line from the last compaction on is kept, whatever it holds. */
    from: number;
    /** Lines before it that are kept too. */
    keep: ReadonlySet<number>;
}

export function defaultTranscriptTrimDeps(
    archive: TranscriptTrimDeps["archive"],
): TranscriptTrimDeps {
    const projectsRoot = resolveProjectsRoot();
    return {
        projectsRoot,
        now: Date.now,
        bootedAt: Date.now() - uptime() * 1_000,
        liveSessions: () => readLiveSessions(join(dirname(projectsRoot), "sessions"), psList().map((entry) => entry.pid)),
        archive,
        spawnDetached: relaunchDetached,
    };
}

/**
 * Reads one project's transcripts into the history archive and returns the check a trim asks. Only
 * that project is walked, under the same root a search uses, so both share one read position per file.
 *
 * @throws TranscriptTrimError when the archive was written by a newer version and cannot take them.
 */
export async function archiveProject(
    projectDir: string,
    options: HistoryStoreOptions = { retention: resolveRetention() },
): Promise<ProjectArchive> {
    const root = dirname(projectDir);
    const store = await openHistoryStore(options);
    try {
        if (!store.writable) {
            throw new TranscriptTrimError("the history archive is read only: a newer ac wrote it");
        }
        const files = listFiles(projectDir).map((file) => file.path).filter((path) => path.endsWith(".jsonl"));
        await syncArchive({
            root,
            store,
            fs: { listSessionFiles: () => Promise.resolve(files) },
        });
    } catch (error) {
        store.close();
        throw error;
    }
    return {
        hasRead: (path, size) => store.getManifestEntry(relative(root, path))?.cursor === size,
        forget: (path) => store.forgetTranscript(relative(root, path)),
        close: store.close,
    };
}

/**
 * Trims one project's transcripts. A session file is left alone while a live process owns it, though
 * that session's finished subagents go. Any file is left alone until it is quiet (unchanged for a day,
 * or since before the last boot) and read into the archive to its end. `dryRun` reports the same
 * verdicts without changing anything but the archive; `detach` relaunches the trim in the background
 * and returns at once.
 *
 * @throws TranscriptTrimError on a project that is not a folder of the projects root, or days below 1.
 */
export async function trimTranscripts(
    input: TranscriptTrimInput,
    deps: TranscriptTrimDeps,
): Promise<TranscriptTrimReport> {
    // 1. A wrong folder or age would delete the wrong sessions, so both are settled first.
    if (!Number.isInteger(input.days) || input.days < 1) {
        throw new TranscriptTrimError(`days must be a whole number from 1, not ${input.days}`);
    }
    const projectDir = resolve(deps.projectsRoot, input.project);
    if (dirname(projectDir) !== resolve(deps.projectsRoot)) {
        throw new TranscriptTrimError(`${JSON.stringify(input.project)} is not a folder of ${deps.projectsRoot}`);
    }

    // 2. Hand the real work to a detached child, so a hook never waits for it.
    if (input.detach === true) {
        deps.spawnDetached([
            "transcript",
            "trim",
            "--project",
            projectDir,
            "--days",
            String(input.days),
            ...(input.session === undefined ? [] : ["--session", input.session]),
            ...(input.dryRun === true ? ["--dry-run"] : []),
        ]);
        return {
            outcomes: [],
            savedBytes: 0,
            detached: true,
        };
    }

    // 3. The archive reads everything before the first byte goes.
    const archive = await deps.archive(projectDir);
    const run = new TrimRun(input, deps, archive);
    try {
        for (const name of readdirSync(projectDir).sort()) {
            const session = SESSION_FILE.exec(name)?.[1];
            if (session !== undefined) {
                run.session(join(projectDir, name), session);
            } else if (DRAFT_FILE.test(name)) {
                run.draft(join(projectDir, name));
            }
        }
    } finally {
        archive.close();
    }

    return {
        outcomes: run.outcomes,
        savedBytes: run.outcomes.reduce((total, outcome) => total + outcome.savedBytes, 0),
        detached: false,
    };
}

/** One pass over a project: its inputs, and the verdicts gathered so far. */
class TrimRun {
    readonly outcomes: TranscriptTrimOutcome[] = [];

    private readonly input: TranscriptTrimInput;
    private readonly deps: TranscriptTrimDeps;
    private readonly archive: ProjectArchive;

    constructor(input: TranscriptTrimInput, deps: TranscriptTrimDeps, archive: ProjectArchive) {
        this.input = input;
        this.deps = deps;
        this.archive = archive;
    }

    /** A draft lives for seconds, so one that rested was left by a run that was killed. */
    draft(path: string): void {
        const stats = statOrUndefined(path);
        if (stats === undefined || this.deps.now() - lastTouched(stats) < QUIET_MILLIS) {
            return;
        }
        if (this.input.dryRun !== true) {
            rmSync(path, { force: true });
        }
        this.outcomes.push({
            path,
            status: this.input.dryRun === true ? "would remove" : "removed",
            reason: "left by an interrupted trim",
            savedBytes: stats.size,
        });
    }

    session(path: string, session: string): void {
        const stats = statOrUndefined(path);
        if (stats === undefined) {
            return;
        }
        const folder = path.slice(0, -".jsonl".length);
        const live = this.isLive(session);
        const agents = listFiles(join(folder, "subagents")).filter((file) => file.path.endsWith(".jsonl"));

        // 1. Past the age: the session, its subagents and its stored tool output go together.
        const newest = Math.max(lastTouched(stats), ...agents.map((agent) => lastTouched(agent.stats)));
        if (!live && this.deps.now() - newest > this.input.days * DAY_MILLIS) {
            this.removeSession({ path, stats }, session, folder, agents);
            return;
        }

        // 2. Without a compaction the whole file is what a resume reads.
        const boundary = findLastBoundary(path);
        if (boundary === undefined) {
            this.keep(path, "no compaction yet");
            return;
        }

        // 3. Subagents that ended before the last compaction, a live session's own included.
        const compactedAt = Date.parse(boundary.record.timestamp ?? "");
        for (const agent of agents) {
            const id = SUBAGENT_FILE.exec(basename(agent.path))?.[1];
            // Written so that a compaction without a time (NaN) spares every subagent.
            if (id === undefined || !(agent.stats.mtimeMs < compactedAt)) {
                continue;
            }
            if (boundary.namedAgents.has(id)) {
                this.keep(agent.path, "the session's context still names it");
                continue;
            }
            this.removeAgent(agent, live);
        }

        // 4. The session file itself.
        if (live) {
            this.keep(path, "a running Claude Code process owns this session");
            return;
        }
        this.trimSession(path, stats, session, boundary);
    }

    private removeSession(main: FoundFile, session: string, folder: string, agents: FoundFile[]): void {
        const { path, stats } = main;
        const files = [main, ...agents];
        const reason = files.map((file) => this.unfinished(file, false)).find(Boolean);
        if (reason !== undefined) {
            this.keep(path, reason);
            return;
        }
        const savedBytes = stats.size + listFiles(folder).reduce((total, file) => total + file.stats.size, 0);
        if (this.input.dryRun !== true) {
            if (!files.every(isUnchanged) || this.isLive(session)) {
                this.keep(path, CAME_BACK);
                return;
            }
            rmSync(folder, {
                force: true,
                recursive: true,
            });
            rmSync(path, { force: true });
        }
        this.outcomes.push({
            path,
            status: this.input.dryRun === true ? "would remove" : "removed",
            reason: `unused for over ${this.input.days} days`,
            savedBytes,
        });
    }

    private removeAgent(agent: FoundFile, live: boolean): void {
        const reason = this.unfinished(agent, live);
        if (reason !== undefined) {
            this.keep(agent.path, reason);
            return;
        }
        if (this.input.dryRun !== true) {
            if (!isUnchanged(agent)) {
                this.keep(agent.path, CAME_BACK);
                return;
            }
            rmSync(agent.path, { force: true });
            rmSync(agent.path.replace(/\.jsonl$/, ".meta.json"), { force: true });
        }
        this.outcomes.push({
            path: agent.path,
            status: this.input.dryRun === true ? "would remove" : "removed",
            reason: "ended before the session's last compaction",
            savedBytes: agent.stats.size,
        });
    }

    private trimSession(path: string, stats: Stats, session: string, boundary: Boundary): void {
        const reason = this.unfinished({ path, stats }, false);
        if (reason !== undefined) {
            this.keep(path, reason);
            return;
        }
        const plan = planTrim(path, boundary);
        if (typeof plan === "string") {
            this.keep(path, plan);
            return;
        }
        const size = this.input.dryRun === true
            ? countKept(path, plan)
            : this.rewrite(path, stats, session, plan);
        if (size === undefined) {
            this.keep(path, CAME_BACK);
            return;
        }
        if (size === stats.size) {
            this.keep(path, "nothing left before the last compaction");
            return;
        }
        this.outcomes.push({
            path,
            status: this.input.dryRun === true ? "would trim" : "trimmed",
            reason: "kept from the last compaction on",
            savedBytes: stats.size - size,
        });
    }

    /**
     * Writes the kept lines beside the file and swaps them in, with the file's own mode and times:
     * the resume list sorts by them. Undefined when the session changed or was opened meanwhile.
     */
    private rewrite(path: string, before: Stats, session: string, plan: TrimPlan): number | undefined {
        const draft = `${path}.trim-${process.pid}`;
        try {
            const size = writeKept(path, plan, draft, before.mode & 0o777);
            if (size === before.size) {
                return size;
            }
            utimesSync(draft, before.atimeMs / 1_000, before.mtimeMs / 1_000);
            if (!isUnchanged({ path, stats: before }) || this.isLive(session)) {
                return undefined;
            }
            // Before the swap, so a busy archive stops the trim instead of leaving a cut file with its old position.
            this.archive.forget(path);
            renameSync(draft, path);
            return size;
        } finally {
            rmSync(draft, { force: true });
        }
    }

    private isLive(session: string): boolean {
        return session === this.input.session || this.deps.liveSessions().has(session);
    }

    /**
     * Why the file may still be in use or unread, or undefined when it may go. A boot ends the wait,
     * because nothing from before it still runs, but not for a session already open again.
     */
    private unfinished(file: FoundFile, live: boolean): string | undefined {
        const rested = this.deps.now() - lastTouched(file.stats);
        const fromBeforeBoot = lastTouched(file.stats) < this.deps.bootedAt;
        if (rested < QUIET_MILLIS && (live || !fromBeforeBoot)) {
            return `changed ${Math.max(0, Math.floor(rested / HOUR_MILLIS))} h ago, minimum 24 h`;
        }
        return this.archive.hasRead(file.path, file.stats.size)
            ? undefined
            : "not read into the history archive to its end";
    }

    private keep(path: string, reason: string): void {
        this.outcomes.push({
            path,
            status: "kept",
            reason,
            savedBytes: 0,
        });
    }
}

/**
 * Decides which lines from before the last compaction stay, or names why the file is left alone.
 * What stays is what something still reads: the messages the compaction carried over, the user's own
 * requests (the `session-start-user-requests.sh` hook lists them again after every compaction), the
 * request records a later request builds on, the newest line of each session setting, and every
 * type this code does not know.
 */
function planTrim(path: string, boundary: Boundary): TrimPlan | string {
    const { preserved } = boundary;
    if (preserved.size === 0 && boundary.record.compactMetadata?.preservedSegment !== undefined) {
        return "the compaction names a preserved segment without its messages";
    }

    const keep = new Set<number>();
    const newestSetting = new Map<string, number>();
    const requests = new Map<string, { line: number; record: TranscriptRecord }>();
    const contents = new Map<string, number>();
    // A kept prompt counts as well: what stood above it goes, so a resume through it would break off there.
    const behind = new Set<string>();
    const laterRequests: TranscriptRecord[] = [];
    let line = -1;
    for (const bytes of readLines(path)) {
        line += 1;
        const record = parseRecord(bytes);
        if (record === undefined) {
            return `line ${line + 1} is not a JSON record`;
        }
        const type = record.type ?? "";
        if (line >= boundary.line) {
            if (typeof record.parentUuid === "string" && behind.has(record.parentUuid)) {
                return "a message after the last compaction continues one from before it";
            }
            if (type === "api-request") {
                laterRequests.push(record);
            }
            continue;
        }

        if (record.uuid !== undefined && preserved.has(record.uuid)) {
            keep.add(line);
        } else if (isTypedByUser(record)) {
            keep.add(line);
        } else if (LAST_ONLY_TYPES.has(type)) {
            newestSetting.set(type, line);
        } else if (LAST_ONLY_ATTACHMENTS.has(record.attachment?.type ?? "")) {
            newestSetting.set(`attachment ${record.attachment?.type}`, line);
        } else if (!DROPPED_TYPES.has(type)) {
            keep.add(line);
        } else if (type === "api-request" && record.id !== undefined) {
            requests.set(record.id, {
                line,
                record: {
                    base: record.base,
                    tail: record.tail,
                    shapeHash: record.shapeHash,
                },
            });
        } else if (type === "api-request-blob" || type === "api-request-shape") {
            contents.set(record.hash ?? record.shapeHash ?? "", line);
        }
        if (record.uuid !== undefined && !preserved.has(record.uuid)) {
            behind.add(record.uuid);
        }
    }

    newestSetting.forEach((settingLine) => keep.add(settingLine));
    keepRequestChain(laterRequests, requests, contents, keep);
    return {
        from: boundary.line,
        keep,
    };
}

/** A request record names the one it extends and the hashes of what it added, so the chain is followed back. */
function keepRequestChain(
    pending: TranscriptRecord[],
    requests: Map<string, { line: number; record: TranscriptRecord }>,
    contents: Map<string, number>,
    keep: Set<number>,
): void {
    for (let request = pending.pop(); request !== undefined; request = pending.pop()) {
        for (const hash of [...(request.tail ?? []), request.shapeHash ?? ""]) {
            const line = contents.get(hash);
            if (line !== undefined) {
                keep.add(line);
            }
        }
        const base = requests.get(request.base ?? "");
        if (base !== undefined && !keep.has(base.line)) {
            keep.add(base.line);
            pending.push(base.record);
        }
    }
}

/** A typed prompt, one queued while the model worked, or an answered question; the hook's own test. */
function isTypedByUser(record: TranscriptRecord): boolean {
    if (record.type === "attachment") {
        return record.attachment?.type === "queued_command" && record.attachment.origin?.kind === "human";
    }
    if (record.type !== "user") {
        return false;
    }
    if (record.toolUseResult !== undefined) {
        return typeof record.toolUseResult === "object"
            && record.toolUseResult !== null
            && "answers" in record.toolUseResult;
    }
    return record.isMeta !== true
        && record.isCompactSummary !== true
        && record.isSidechain !== true
        && (record.turnOrigin ?? "human") === "human";
}

function findLastBoundary(path: string): Boundary | undefined {
    let last: Boundary | undefined;
    let namedAgents = new Set<string>();
    let line = -1;
    for (const bytes of readLines(path)) {
        line += 1;
        if (last !== undefined) {
            collectAgentIds(bytes, namedAgents);
        }
        if (!bytes.subarray(0, BOUNDARY_WINDOW_BYTES).includes(BOUNDARY_MARK)) {
            continue;
        }
        const record = parseRecord(bytes);
        if (record?.type === "system" && record.subtype === "compact_boundary") {
            const messages = record.compactMetadata?.preservedMessages;
            namedAgents = new Set();
            collectAgentIds(bytes, namedAgents);
            last = {
                line,
                record,
                preserved: new Set(messages?.allUuids ?? messages?.uuids ?? []),
                namedAgents,
            };
        }
    }
    if (last !== undefined && last.preserved.size > 0) {
        collectPreservedAgentIds(path, last, namedAgents);
    }
    return last;
}

/** The carried-over messages stand before the boundary that names them, hence the second read. */
function collectPreservedAgentIds(path: string, boundary: Boundary, namedAgents: Set<string>): void {
    let line = -1;
    for (const bytes of readLines(path)) {
        line += 1;
        if (line === boundary.line) {
            return;
        }
        if (boundary.preserved.has(parseRecord(bytes)?.uuid ?? "")) {
            collectAgentIds(bytes, namedAgents);
        }
    }
}

function collectAgentIds(bytes: Buffer, into: Set<string>): void {
    // latin1 maps byte to character, which is all an ASCII id needs and the cheapest decode.
    bytes.toString("latin1").match(SUBAGENT_ID)?.forEach((id) => into.add(id));
}

function* keptLines(path: string, plan: TrimPlan): Generator<Buffer> {
    let line = -1;
    for (const bytes of readLines(path)) {
        line += 1;
        if (line >= plan.from || plan.keep.has(line)) {
            yield bytes;
        }
    }
}

function countKept(path: string, plan: TrimPlan): number {
    let size = 0;
    for (const bytes of keptLines(path, plan)) {
        size += bytes.length;
    }
    return size;
}

function writeKept(path: string, plan: TrimPlan, draft: string, mode: number): number {
    // `wx` refuses a file that is already there, so a second run never writes into this one's draft.
    const target = openSync(draft, "wx", mode);
    try {
        for (const bytes of keptLines(path, plan)) {
            for (let written = 0; written < bytes.length;) {
                written += writeSync(target, bytes, written);
            }
        }
        return fstatSync(target).size;
    } finally {
        closeSync(target);
    }
}

/** Yields each line with its newline, reading in chunks: transcripts pass the 2 GB a single read allows. */
function* readLines(path: string): Generator<Buffer> {
    const file = openSync(path, "r");
    try {
        let pending: Buffer[] = [];
        for (;;) {
            const chunk = Buffer.allocUnsafe(READ_BYTES);
            const length = readSync(file, chunk, 0, READ_BYTES, null);
            if (length === 0) {
                break;
            }
            let start = 0;
            for (
                let end = chunk.indexOf(10);
                end !== -1 && end < length;
                end = chunk.indexOf(10, start)
            ) {
                const rest = chunk.subarray(start, end + 1);
                yield pending.length === 0 ? rest : Buffer.concat([...pending, rest]);
                pending = [];
                start = end + 1;
            }
            if (start < length) {
                pending.push(chunk.subarray(start, length));
            }
        }
        if (pending.length > 0) {
            yield Buffer.concat(pending);
        }
    } finally {
        closeSync(file);
    }
}

/** An empty line is an empty record: Claude Code skips it, and so nothing depends on it. */
function parseRecord(bytes: Buffer): TranscriptRecord | undefined {
    const text = bytes.toString("utf8").trim();
    if (text === "") {
        return { type: "system" };
    }
    try {
        const value: unknown = JSON.parse(text);
        return typeof value === "object" && value !== null ? value : undefined;
    } catch (error) {
        if (error instanceof SyntaxError) {
            return undefined;
        }
        throw error;
    }
}

/**
 * The sessions of running Claude Code processes, from the `<pid>.json` file each one keeps. An
 * unreadable file of a running process throws: without it nobody can say which session is in use.
 */
export function readLiveSessions(sessionsDir: string, runningPids: number[]): ReadonlySet<string> {
    const running = new Set(runningPids);
    const live = new Set<string>();
    for (const name of readdirSync(sessionsDir)) {
        const pid = Number(/^(\d+)\.json$/.exec(name)?.[1] ?? Number.NaN);
        if (!running.has(pid)) {
            continue;
        }
        const text = readTextOrUndefined(join(sessionsDir, name));
        if (text === undefined) {
            // The process ended after the listing and took its file with it.
            continue;
        }
        const { sessionId } = JSON.parse(text) as { sessionId?: unknown };
        if (typeof sessionId !== "string") {
            throw new TranscriptTrimError(`${name} names no session`);
        }
        live.add(sessionId);
    }
    return live;
}

interface FoundFile {
    path: string;
    stats: Stats;
}

/** Every regular file below `dir`, symlinks left out; empty when the folder does not exist. */
function listFiles(dir: string): FoundFile[] {
    let entries;
    try {
        entries = readdirSync(dir, {
            recursive: true,
            withFileTypes: true,
        });
    } catch (error) {
        if (isErrno(error, "ENOENT")) {
            return [];
        }
        throw error;
    }
    return entries.filter((entry) => entry.isFile()).flatMap((entry) => {
        const path = join(entry.parentPath, entry.name);
        const stats = statOrUndefined(path);
        return stats === undefined ? [] : [{
            path,
            stats,
        }];
    });
}

function statOrUndefined(path: string): Stats | undefined {
    return undefinedWhenGone(() => statSync(path));
}

function readTextOrUndefined(path: string): string | undefined {
    return undefinedWhenGone(() => readFileSync(path, "utf8"));
}

function undefinedWhenGone<T>(read: () => T): T | undefined {
    try {
        return read();
    } catch (error) {
        if (isErrno(error, "ENOENT")) {
            return undefined;
        }
        throw error;
    }
}

/** The change time counts too: a file copied or restored moments ago carries an old modification time. */
function lastTouched(stats: Stats): number {
    return Math.max(stats.mtimeMs, stats.ctimeMs);
}

function isUnchanged(file: FoundFile): boolean {
    const now = statOrUndefined(file.path);
    return now !== undefined
        && now.ino === file.stats.ino
        && now.size === file.stats.size
        && now.mtimeMs === file.stats.mtimeMs;
}
