import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { toolUseBody } from "./history-distill.ts";
import type { DistillRow } from "./history-distill.ts";
import { loadSqlite } from "./history-store.ts";
import type {
    HistoryIngestRequest,
    HistoryQuarantineEntry,
    HistorySessionRecord,
    HistoryStore,
} from "./history-store.ts";
import type { HistorySyncReport } from "./history-sync.ts";

/**
 * Feeds opencode's sessions into the history archive, reading opencode's own sqlite file.
 *
 * opencode keeps its sessions in a database rather than in transcript files, so the byte cursor of
 * `history-sync.ts` becomes the highest `session_message.seq` ingested per session. The database is
 * opened read-only and its content is untrusted JSON: every value reaching SQL is bound, and nothing
 * read from it names a path. Only the `session_v2` and `session_message` tables are read; opencode's
 * legacy `message`, `session` and `session_part` tables are ignored.
 *
 * Reaches `node:sqlite` only through `loadSqlite`, so this module may be imported where the binding
 * is absent and fails only when a sync actually runs.
 */

/** Waits this long on a locked database; opencode writes concurrently, though WAL readers rarely block. */
const BUSY_TIMEOUT_MS = 5000;

const FIRST_PROMPT_MAX_CHARS = 200;

/** How long an unfinished assistant row may sit untouched before it counts as abandoned, not streaming. */
const STREAMING_GRACE_MS = 60 * 60 * 1000;

const SELECT_SESSIONS_SQL =
    "SELECT id, directory, title, parent_id, agent, time_created, time_updated FROM session_v2";

// Over EVERY message type, not just the indexed ones: the cursor moves past `idle` and `system` rows
// too, so a session that only gained ignored rows is up to date after one pass instead of forever.
const SELECT_MAX_SEQ_SQL = "SELECT session_id, MAX(seq) AS max_seq FROM session_message GROUP BY session_id";

// The upper bound pins the read to the max seq this pass observed, so a message opencode writes
// mid-pass lands in the next one and the cursor never claims a row that was not read.
const SELECT_MESSAGES_SQL = `SELECT id, type, seq, time_created, time_updated, data FROM session_message
    WHERE session_id = ? AND seq > ? AND seq <= ? AND type IN ('user', 'assistant')
    ORDER BY seq`;

const SELECT_FIRST_USER_MESSAGE_SQL = `SELECT data FROM session_message
    WHERE session_id = ? AND type = 'user'
    ORDER BY seq
    LIMIT 1`;

type OpencodeDatabase = InstanceType<Awaited<ReturnType<typeof loadSqlite>>["DatabaseSync"]>;

type JsonRecord = Record<string, unknown>;

/** Where opencode's database is, and which archive to feed. */
export interface OpencodeSyncOptions {
    readonly store: HistoryStore;
    /** Environment to resolve `XDG_DATA_HOME` from. Defaults to `process.env`. */
    readonly env?: Record<string, string | undefined>;
    /** Home directory to fall back to. Defaults to `os.homedir()`. */
    readonly home?: string;
    /** Clock for the streaming grace window, in epoch milliseconds. Defaults to `Date.now()`. */
    readonly now?: number;
}

interface OpencodeSession {
    readonly id: string;
    readonly directory: string;
    readonly title: string | undefined;
    readonly parentId: string | null;
    readonly agent: string | undefined;
    readonly timeCreated: number;
    readonly timeUpdated: number;
}

/** What every row of one message shares; the row-specific parts are added by {@link makeRow}. */
type RowContext = Omit<DistillRow, "id" | "role" | "kind" | "body">;

interface DistilledParts {
    readonly rows: DistillRow[];
    readonly skipped: number;
}

/**
 * Resolves opencode's database: `$XDG_DATA_HOME/opencode/opencode.db`, else
 * `~/.local/share/opencode/opencode.db`, which is where opencode itself puts it on macOS and Linux.
 */
export function resolveOpencodeDatabasePath(
    options: { readonly env?: Record<string, string | undefined>; readonly home?: string } = {},
): string {
    const env = options.env ?? process.env;
    const configured = (env["XDG_DATA_HOME"] ?? "").trim();
    const dataHome = configured === "" ? join(options.home ?? homedir(), ".local", "share") : configured;

    return join(dataHome, "opencode", "opencode.db");
}

/**
 * Ingests every opencode session that gained messages since the archive last saw it.
 *
 * A missing database means opencode is not installed and yields an empty report. `filesScanned`
 * counts sessions, `skipped` counts message parts deliberately not indexed (reasoning, unknown part
 * types), and a malformed message goes to quarantine rather than into `skipped`.
 *
 * @throws Error when `node:sqlite` is unavailable, the database cannot be opened or has no
 *         `session_v2` table, or the store fails for a reason other than a busy lock.
 */
export async function syncOpencode(options: OpencodeSyncOptions): Promise<HistorySyncReport> {
    const startedAt = Date.now();
    const databasePath = resolveOpencodeDatabasePath(options);
    const totals = { filesScanned: 0, rowsAdded: 0, quarantined: 0, skipped: 0, redactions: 0, changed: false };

    if (existsSync(databasePath)) {
        const sqlite = await loadSqlite();
        const db = new sqlite.DatabaseSync(databasePath, { readOnly: true });

        try {
            db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
            const sessions = readSessions(db);

            for (const row of db.prepare(SELECT_MAX_SEQ_SQL).all()) {
                const session = sessions.get(String(row["session_id"]));
                const maxSeq = row["max_seq"];
                if (session === undefined || typeof maxSeq !== "number") {
                    continue;
                }

                totals.filesScanned += 1;
                const outcome = syncSession(db, options.store, sessions, session, maxSeq, options.now ?? Date.now());
                if (outcome !== undefined) {
                    totals.changed = true;
                    totals.rowsAdded += outcome.rowsAdded;
                    totals.quarantined += outcome.quarantined;
                    totals.skipped += outcome.skipped;
                    totals.redactions += outcome.redactions;
                }
            }
        } finally {
            db.close();
        }
    }

    return {
        filesScanned: totals.filesScanned,
        filesVanished: 0,
        filesFailed: 0,
        rowsAdded: totals.rowsAdded,
        quarantined: totals.quarantined,
        skipped: totals.skipped,
        redactions: totals.redactions,
        elapsedMillis: Date.now() - startedAt,
        changed: totals.changed,
    };
}

function readSessions(db: OpencodeDatabase): Map<string, OpencodeSession> {
    const sessions = new Map<string, OpencodeSession>();

    for (const row of db.prepare(SELECT_SESSIONS_SQL).all()) {
        const id = row["id"];
        if (typeof id !== "string") {
            continue;
        }

        const title = row["title"];
        const parentId = row["parent_id"];
        const agent = row["agent"];
        sessions.set(id, {
            id,
            directory: typeof row["directory"] === "string" ? row["directory"] : "",
            title: typeof title === "string" ? title : undefined,
            parentId: typeof parentId === "string" ? parentId : null,
            agent: typeof agent === "string" ? agent : undefined,
            timeCreated: toNumber(row["time_created"]),
            timeUpdated: toNumber(row["time_updated"]),
        });
    }

    return sessions;
}

/**
 * Walks `parent_id` up to the top, so a subagent's turns read under their parent's session id. The
 * visited set guards a cycle in untrusted data; a parent that is missing ends the walk at the orphan.
 */
function resolveRootId(sessions: ReadonlyMap<string, OpencodeSession>, session: OpencodeSession): string {
    const visited = new Set<string>([session.id]);
    let current = session;

    while (current.parentId !== null) {
        const parent = sessions.get(current.parentId);
        if (parent === undefined || visited.has(parent.id)) {
            break;
        }

        visited.add(parent.id);
        current = parent;
    }

    return current.id;
}

interface SessionOutcome {
    readonly rowsAdded: number;
    readonly quarantined: number;
    readonly skipped: number;
    readonly redactions: number;
}

/**
 * Hands one session's new messages to the store. Returns undefined when the session is up to date
 * and no store call was made.
 */
function syncSession(
    db: OpencodeDatabase,
    store: HistoryStore,
    sessions: ReadonlyMap<string, OpencodeSession>,
    session: OpencodeSession,
    maxSeq: number,
    now: number,
): SessionOutcome | undefined {
    const transcriptKey = `opencode:${session.id}`;
    // opencode numbers a session's messages from 0, so "nothing read yet" sits one below that.
    const priorCursor = store.getManifestEntry(transcriptKey)?.cursor ?? -1;
    if (maxSeq <= priorCursor) {
        return undefined;
    }

    const rootId = resolveRootId(sessions, session);
    const isSubagent = session.parentId !== null;
    const sessionContext = {
        sessionId: rootId,
        projectPath: session.directory,
        isSubagent,
        agentType: isSubagent ? session.agent : undefined,
    };

    const rows: DistillRow[] = [];
    const quarantined: HistoryQuarantineEntry[] = [];
    let skipped = 0;
    let cursor = maxSeq;
    for (const message of db.prepare(SELECT_MESSAGES_SQL).all(session.id, priorCursor, maxSeq)) {
        const raw = String(message["data"]);
        const parsed = parseJson(raw);

        // opencode updates an assistant row in place while it streams, so a row read mid-answer would
        // be archived half written and never read again past the cursor. Stop before it; the next
        // pass picks it up once `time.completed` is set. A row stuck unfinished past the grace window
        // (a crashed run) is taken as it is, so it cannot hold the session back forever.
        if (message["type"] === "assistant" && parsed !== undefined && isStreaming(parsed.value, message, now)) {
            cursor = toNumber(message["seq"]) - 1;
            break;
        }
        if (parsed === undefined) {
            quarantined.push({
                sessionId: rootId,
                projectPath: session.directory,
                sourcePath: transcriptKey,
                raw,
            });
            continue;
        }

        const context: RowContext = { ...sessionContext, ts: toNumber(message["time_created"]) };
        const messageId = String(message["id"]);
        const distilled = message["type"] === "user"
            ? distillUser(messageId, parsed.value, context)
            : distillAssistant(messageId, parsed.value, context);
        rows.push(...distilled.rows);
        skipped += distilled.skipped;
    }

    // A subagent shares its root's session id, so a record from it would overwrite the parent's title
    // (the same rule as `history-sync.ts` applies to Claude Code subagent transcripts).
    const record: HistorySessionRecord | undefined = isSubagent
        ? undefined
        : {
            sessionId: rootId,
            projectPath: session.directory,
            title: session.title,
            firstPrompt: readFirstPrompt(db, session.id),
            mtime: session.timeUpdated,
            isSubagent: false,
            agentType: undefined,
            source: "opencode",
        };

    const request: HistoryIngestRequest = {
        transcriptKey,
        sessionId: rootId,
        source: "opencode",
        priorCursor,
        cursor,
        headFingerprint: String(session.timeCreated),
        rows,
        quarantined,
        session: record,
    };
    if (cursor <= priorCursor) {
        return undefined;
    }
    const result = store.ingest(request);

    return {
        rowsAdded: result.rowsAdded,
        quarantined: result.quarantined,
        skipped,
        redactions: Object.values(result.redactions).reduce((sum, count) => sum + (count ?? 0), 0),
    };
}

/**
 * The session's first user text, read apart from the delta: the store's session upsert overwrites
 * `first_prompt` on every ingest, so a pass that only carries later messages must not blank it.
 */
function readFirstPrompt(db: OpencodeDatabase, sessionId: string): string {
    const raw = db.prepare(SELECT_FIRST_USER_MESSAGE_SQL).get(sessionId)?.["data"];
    const parsed = typeof raw === "string" ? parseJson(raw) : undefined;
    const text = isRecord(parsed?.value) ? parsed.value["text"] : undefined;

    return typeof text === "string" ? text.slice(0, FIRST_PROMPT_MAX_CHARS) : "";
}

function distillUser(messageId: string, data: unknown, context: RowContext): DistilledParts {
    const text = isRecord(data) ? data["text"] : undefined;
    if (typeof text !== "string" || text.trim() === "") {
        return { rows: [], skipped: 1 };
    }

    return { rows: [makeRow(context, `opencode:${messageId}:prose`, "user", "prose", text)], skipped: 0 };
}

/**
 * Text parts become prose rows and tool parts a `tool_use` row (plus a `tool_error` row when the
 * call failed). Reasoning and any part type this build does not know are counted as skipped.
 */
function distillAssistant(messageId: string, data: unknown, context: RowContext): DistilledParts {
    const content = isRecord(data) ? data["content"] : undefined;
    if (!Array.isArray(content)) {
        return { rows: [], skipped: 1 };
    }

    const rows: DistillRow[] = [];
    let skipped = 0;
    content.forEach((part: unknown, index) => {
        if (!isRecord(part)) {
            skipped += 1;
            return;
        }

        const text = part["text"];
        if (part["type"] === "text" && typeof text === "string") {
            rows.push(makeRow(context, `opencode:${messageId}:prose:${index}`, "assistant", "prose", text));
            return;
        }

        const name = part["name"];
        const state = part["state"];
        if (part["type"] !== "tool" || typeof name !== "string" || !isRecord(state)) {
            skipped += 1;
            return;
        }

        const body = toolUseBody(name, state["input"]);
        if (body === undefined) {
            skipped += 1;
            return;
        }
        rows.push(makeRow(context, `opencode:${messageId}:tool_use:${index}`, "assistant", "tool_use", body));
        if (state["status"] === "error") {
            const message = describeError(state["error"]);
            rows.push(makeRow(context, `opencode:${messageId}:tool_error:${index}`, "user", "tool_error", message));
        }
    });

    return { rows, skipped };
}

function isStreaming(data: unknown, message: Record<string, unknown>, now: number): boolean {
    const time = isRecord(data) ? data["time"] : undefined;
    const completed = isRecord(time) ? time["completed"] : undefined;

    return completed === undefined && now - toNumber(message["time_updated"]) < STREAMING_GRACE_MS;
}

/** The error's own message when it has one, else its string form: opencode's error shape is not fixed. */
function describeError(error: unknown): string {
    if (typeof error === "string") {
        return error;
    }

    if (isRecord(error) && typeof error["message"] === "string") {
        return error["message"];
    }

    return JSON.stringify(error) ?? "";
}

function makeRow(
    context: RowContext,
    id: string,
    role: DistillRow["role"],
    kind: DistillRow["kind"],
    body: string,
): DistillRow {
    return { ...context, id, role, kind, body };
}

/** JSON.parse that reports malformed input as undefined, wrapping the value so a literal `null` still parses. */
function parseJson(raw: string): { readonly value: unknown } | undefined {
    try {
        return { value: JSON.parse(raw) as unknown };
    } catch {
        return undefined;
    }
}

function isRecord(value: unknown): value is JsonRecord {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toNumber(value: unknown): number {
    return typeof value === "number" ? value : 0;
}
