import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { redact } from "./history-redact.ts";
import type { RedactKind } from "./history-redact.ts";
import { KEEP_FOREVER, cutoffOf, isExpired } from "./history-retention.ts";
import type { HistoryRetention } from "./history-retention.ts";
import type { HistoryManifestEntry } from "./history-cursor.ts";
import type { DistillRow } from "./history-distill.ts";
import type { SqlStatement } from "./history-query.ts";

/**
 * The only module that touches sqlite. Owns the archive's schema, its file permissions, its
 * connection pragmas, every write into it, and the single code path that removes rows from it.
 *
 * Three things about this module are load-bearing and each one is easy to get wrong invisibly.
 *
 * **The sqlite binding is reached exclusively through `await import` inside a function body.** A
 * top-level import would make an older Node fail to load this file, which cascades into the whole
 * MCP server failing to start, because `mcp.ts` is imported from the CLI entrypoint. Reached
 * dynamically, a Node without `node:sqlite` loses this one tool and keeps the other five. That is
 * also why no type in this file is imported from `node:sqlite`: a type-position import still puts
 * the specifier in the module's static text, so the structural interfaces below stand in for it.
 *
 * **The FTS5 index is external-content and SQLite does NOT maintain it.** Inserting into `turns`
 * leaves `turns_fts` empty (measured: match count 0 afterwards), and the failure mode is a search
 * that returns nothing with no error anywhere. Every successful insert into `turns` is therefore
 * followed by an explicit `INSERT INTO turns_fts(rowid, body)` inside the same transaction. A full
 * `rebuild` would also fix the index but costs about 1.5 s on the real corpus, fifty times a warm
 * sync's whole budget, so the sync never rebuilds.
 *
 * **The archive outlives its own source data.** Claude Code's `cleanupPeriodDays` removes a
 * transcript after about 30 days, so once a turn is ingested the archive is the only copy. That is
 * why redaction runs here rather than at read time, why only {@link HistoryStore.prune} deletes a turn, and why a `user_version` newer than this build's
 * refuses writes instead of guessing at a schema.
 */

/**
 * Schema version written into `PRAGMA user_version`, and the highest version this build can write.
 *
 * Bump it only alongside a migration. A file reporting a HIGHER version was written by a newer `ac`
 * whose schema this build does not know, so writing to it could silently corrupt a permanent archive
 * that has no other copy; {@link openHistoryStore} keeps such a file readable and refuses to write.
 *
 * Version 2 added the `source` column to `turns` and `sessions`; {@link createSchema} migrates a
 * version-1 file in place, never by rebuilding it.
 */
export const HISTORY_SCHEMA_VERSION = 2;

/** The tool whose transcript a row came from. Rows written before version 2 are all `claude-code`. */
export type HistorySource = "claude-code" | "opencode" | "kiro";

/**
 * Milliseconds a writer waits for a competing writer's lock before giving up.
 *
 * sqlite's own default is 0, so a second `ac mcp` process would fail instantly rather than wait,
 * and several of them run at once on a developer machine. The value is applied as a PRAGMA and read
 * back, never through the `DatabaseSync` constructor's `timeout` option, whose availability floor
 * two sources disagree about (22.16.0 versus 22.18.0) while the PRAGMA works everywhere.
 */
const DEFAULT_BUSY_TIMEOUT_MS = 5000;

/** `PRAGMA synchronous = NORMAL` reads back as this integer, which is what the verification compares. */
const SYNCHRONOUS_NORMAL = 1;

/** Bind-parameter chunk for {@link HistoryStore.lookupSessions}, well under sqlite's variable ceiling. */
const LOOKUP_CHUNK_SIZE = 500;

const DATABASE_FILE_NAME = "history.db";

// The whole schema, created once under one transaction so two processes racing to initialize the
// same file cannot interleave halfway. `turns.ts` is deliberately NULLABLE: `DistillRow.ts` is
// `number | undefined`, and substituting 0 for an unknown timestamp would make the row
// indistinguishable from one written in 1970 and would let it satisfy every `until` filter. NULL
// fails both comparisons instead, and the ranking expression in `history-query.ts` already guards
// the arithmetic with COALESCE.
//
// `source` sits LAST in both tables on purpose: that is where `ALTER TABLE ... ADD COLUMN` puts it in
// a migrated version-1 file, so a fresh file and a migrated one end up with the same column order.
const SCHEMA_STATEMENTS: readonly string[] = [
    `CREATE TABLE IF NOT EXISTS turns (
        id INTEGER PRIMARY KEY,
        uuid TEXT UNIQUE NOT NULL,
        session_id TEXT NOT NULL,
        project_path TEXT,
        ts INTEGER,
        role TEXT NOT NULL,
        kind TEXT NOT NULL,
        is_sub INTEGER NOT NULL DEFAULT 0,
        agent_type TEXT,
        body TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'claude-code'
    )`,
    // External content, never contentless: `snippet()` cannot read a contentless table, and the
    // excerpt is the whole reason a caller can act on a hit.
    `CREATE VIRTUAL TABLE IF NOT EXISTS turns_fts USING fts5(
        body,
        content=turns,
        content_rowid=id,
        tokenize='unicode61'
    )`,
    "CREATE INDEX IF NOT EXISTS turns_session_ts ON turns(session_id, ts)",
    "CREATE INDEX IF NOT EXISTS turns_project_ts ON turns(project_path, ts DESC)",
    "CREATE INDEX IF NOT EXISTS turns_kind_ts ON turns(kind, ts DESC)",
    "CREATE INDEX IF NOT EXISTS turns_ts ON turns(ts DESC)",
    "CREATE INDEX IF NOT EXISTS turns_source_ts ON turns(source, ts DESC)",
    `CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        project_path TEXT,
        title TEXT,
        first_prompt TEXT,
        mtime INTEGER,
        is_sub INTEGER NOT NULL DEFAULT 0,
        agent_type TEXT,
        source TEXT NOT NULL DEFAULT 'claude-code'
    )`,
    // Keyed on `transcript_key`, not on `session_id`, because a byte cursor belongs to one FILE and a
    // session id names several. A subagent transcript's lines carry their PARENT session id, and a
    // main session's uuid is not unique across project directories either (one live case measured at
    // 6,082,328 and 29,622 bytes under two project directories). Sharing a row between two files has
    // each pass read the other file's cursor: either a permanent full re-read or, when the two heads
    // match, an append that starts mid-line and loses every line between the two cursors. The caller
    // (`history-sync.ts`) derives the key from the transcript's path relative to the walked root;
    // `session_id` stays alongside so a row can still name the session a search result came from.
    `CREATE TABLE IF NOT EXISTS manifest (
        transcript_key TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        cursor INTEGER NOT NULL,
        head_fingerprint TEXT NOT NULL,
        updated_at INTEGER NOT NULL
    )`,
    // A line the distiller could not turn into rows, kept so a later parser fix can recover it once
    // the source transcript is gone. Unique on (source_path, raw) so a full re-read of an
    // unchanged file does not grow the table.
    `CREATE TABLE IF NOT EXISTS quarantine (
        id INTEGER PRIMARY KEY,
        session_id TEXT,
        project_path TEXT,
        source_path TEXT NOT NULL,
        seen_at INTEGER NOT NULL,
        raw TEXT NOT NULL,
        UNIQUE(source_path, raw)
    )`,
    // When each recurring job last finished. An older build neither reads nor needs it, so it came without a
    // version bump, which would have made every running `ac mcp` process read-only.
    `CREATE TABLE IF NOT EXISTS maintenance (
        job TEXT PRIMARY KEY,
        finished_at INTEGER NOT NULL
    )`,
];

// Version 1 to 2. Runs BEFORE `SCHEMA_STATEMENTS`, whose `turns_source_ts` index needs the column,
// and whose `CREATE TABLE IF NOT EXISTS` would leave an existing v1 table without it. A constant
// default lets sqlite add the column without rewriting a single row. Nearly every v1 row came from
// Claude Code; the exception is an earlier Kiro ingester (2026-12-11 to 12-15, since removed) that
// wrote Kiro turns under `sess_<uuid>:` uuids and `sess_<uuid>` session ids, a prefix Claude Code's
// bare uuids never carry. Those are relabelled, and the range form keeps the uuid index in play.
const MIGRATE_V1_TO_V2_STATEMENTS: readonly string[] = [
    "ALTER TABLE turns ADD COLUMN source TEXT NOT NULL DEFAULT 'claude-code'",
    "ALTER TABLE sessions ADD COLUMN source TEXT NOT NULL DEFAULT 'claude-code'",
    "UPDATE turns SET source = 'kiro' WHERE uuid >= 'sess_' AND uuid < 'sess`'",
    "UPDATE sessions SET source = 'kiro' WHERE session_id >= 'sess_' AND session_id < 'sess`'",
];

// ---------------------------------------------------------------------------
// Structural stand-ins for the sqlite binding
// ---------------------------------------------------------------------------

/** Every value this module binds to a statement parameter. */
type SqliteInputValue = string | number | bigint | null;

/** Every value sqlite can hand back. The blob arm exists for assignability, not because we store one. */
type SqliteOutputValue = string | number | bigint | null | Uint8Array;

interface SqliteStatement {
    all(...params: SqliteInputValue[]): Record<string, SqliteOutputValue>[];
    get(...params: SqliteInputValue[]): Record<string, SqliteOutputValue> | undefined;
    run(...params: SqliteInputValue[]): { changes: number | bigint; lastInsertRowid: number | bigint };
}

interface SqliteDatabase {
    exec(sql: string): void;
    prepare(sql: string): SqliteStatement;
    close(): void;
}

interface SqliteModule {
    DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => SqliteDatabase;
}

// ---------------------------------------------------------------------------
// Public surface
// ---------------------------------------------------------------------------

/** Where the archive lives on disk. */
export interface HistoryArchivePaths {
    readonly dir: string;
    readonly databasePath: string;
}

/** Injected location and tuning, so tests never touch the user's real `~/.claude`. */
export interface HistoryStoreOptions {
    /** Archive directory, bypassing {@link resolveArchivePaths} entirely. */
    readonly dir?: string;
    /** Environment to resolve `CLAUDE_CONFIG_DIR` from. Defaults to `process.env`. */
    readonly env?: Record<string, string | undefined>;
    /** Home directory to fall back to. Defaults to `os.homedir()`. */
    readonly home?: string;
    /** Lock-wait in millis. Defaults to {@link DEFAULT_BUSY_TIMEOUT_MS}; tests lower it to stay fast. */
    readonly busyTimeoutMs?: number;
    /** Ages past which {@link HistoryStore.prune} deletes and an ingest ignores a turn. Defaults to none. */
    readonly retention?: HistoryRetention;
}

/** A cell as sqlite returns it. Exported so callers can narrow without re-deriving the union. */
export type HistoryCellValue = SqliteOutputValue;

/** One result row, keyed by the column names the query builders alias. */
export type HistoryResultRow = Record<string, HistoryCellValue>;

/**
 * A session's own metadata row, the store's answer to "what should this session be called".
 *
 * `title`, `firstPrompt` and `projectPath` come from `resolveSessionMeta` in `history-distill.ts`,
 * which copies Claude Code's own resolution contract, so a title shown here agrees with the one the
 * CLI's resume picker shows for the same session. `mtime` is the source transcript's, kept so a
 * caller can order sessions by recency without touching the filesystem.
 */
export interface HistorySessionRecord {
    readonly sessionId: string;
    readonly projectPath: string | undefined;
    readonly title: string | undefined;
    readonly firstPrompt: string;
    readonly mtime: number | undefined;
    readonly isSubagent: boolean;
    readonly agentType: string | undefined;
    readonly source: HistorySource;
}

/** A line the distiller could not turn into rows, preserved for a later parser fix. */
export interface HistoryQuarantineEntry {
    readonly sessionId: string | undefined;
    readonly projectPath: string | undefined;
    readonly sourcePath: string;
    readonly raw: string;
}

/**
 * One file's worth of work: the rows to add, the lines to quarantine, the session metadata to
 * refresh, and the cursor arithmetic that says how far the caller got.
 *
 * `priorCursor` is what the caller's `decideRead` was based on; `cursor` is where it wants the
 * manifest left. The store re-reads the stored cursor inside its own transaction rather than
 * trusting `priorCursor`, because a concurrent sync may have advanced past this delta already.
 * `source` stamps every row in `rows`: one transcript file belongs to exactly one tool.
 */
export interface HistoryIngestRequest {
    readonly transcriptKey: string;
    readonly sessionId: string;
    readonly source: HistorySource;
    readonly priorCursor: number;
    readonly cursor: number;
    readonly headFingerprint: string;
    readonly rows: readonly DistillRow[];
    readonly quarantined?: readonly HistoryQuarantineEntry[];
    readonly session?: HistorySessionRecord;
}

/**
 * What one ingest actually accomplished.
 *
 * `skipped` means a concurrent sync had already taken this delta, so nothing was written and the
 * manifest was left where the other writer put it. `busy` means a competing writer held the lock
 * past the busy timeout: a degraded pass rather than a failure, since the read path stays correct
 * against the last committed snapshot and the next sync picks the delta up again.
 */
export interface HistoryIngestResult {
    readonly rowsAdded: number;
    readonly rowsIgnored: number;
    readonly quarantined: number;
    readonly redactions: Partial<Record<RedactKind, number>>;
    readonly skipped: boolean;
    readonly busy: boolean;
}

/** How much one {@link HistoryStore.prune} call may do; everything absent means all of it, now. */
export interface HistoryPruneRequest {
    /** Stops between batches after this many milliseconds; the next call goes on from there. */
    readonly maxMillis?: number;
    /** Does nothing when the last complete prune is younger than this. */
    readonly minIntervalMillis?: number;
    /** Clock for the ages. Defaults to `Date.now()`. */
    readonly now?: number;
}

/** `finished` is false when time ran out or another process held the lock; the rest waits for the next call. */
export interface HistoryPruneResult {
    readonly removed: number;
    readonly finished: boolean;
}

/** `shrunk` is false when a reader held the file, which then shrinks once that process closes it. */
export interface HistoryCompactResult {
    readonly removed: number;
    readonly shrunk: boolean;
}

/** The archive, open and ready. Every method is synchronous; only opening is async. */
export interface HistoryStore {
    readonly databasePath: string;
    /** The version this file reports, which may exceed {@link HISTORY_SCHEMA_VERSION}. */
    readonly schemaVersion: number;
    /** False when the file was written by a newer build; reads still work, writes refuse. */
    readonly writable: boolean;
    getManifestEntry(transcriptKey: string): HistoryManifestEntry | undefined;
    /**
     * Drops one file's read position, never its turns, so the next sync reads the file from its start.
     * A file that lost lines from its middle keeps its head, and {@link ingest} would otherwise take the
     * old, larger position for the work of a faster sync and refuse every line written since.
     */
    forgetTranscript(transcriptKey: string): void;
    ingest(request: HistoryIngestRequest): HistoryIngestResult;
    upsertSession(record: HistorySessionRecord): void;
    lookupSessions(sessionIds: readonly string[]): Map<string, HistorySessionRecord>;
    /** Deletes the turns past their age. The file keeps its size: sqlite reuses the space for later turns. */
    prune(request?: HistoryPruneRequest): HistoryPruneResult;
    /**
     * Deletes the repeated skill texts an older build indexed, then rewrites the file to its real size. Takes
     * minutes on a large archive, and other processes cannot write meanwhile.
     */
    compact(): HistoryCompactResult;
    select(statement: SqlStatement): readonly HistoryResultRow[];
    /** Idempotent: the CLI closes its own store while the handle may close the same one again. */
    close(): void;
}

/**
 * A store that opens on first use and only once, until an open fails.
 *
 * Copied from the `connectPromise` memoization at `mcp.ts:320-328`: the promise itself is the lock,
 * so two concurrent callers share one open rather than racing to create the schema twice. A REJECTED
 * open is not memoised, so one transient failure costs one call rather than the process's lifetime.
 */
export interface HistoryStoreHandle {
    ensureOpen(): Promise<HistoryStore>;
    close(): Promise<void>;
}

/**
 * Resolves the archive directory and database path.
 *
 * `CLAUDE_CONFIG_DIR` wins when set, because Claude Code itself relocates its whole storage that
 * way and an archive of a relocated corpus belongs beside it. Otherwise `~/.claude`, then
 * `ac/history-index/`.
 */
export function resolveArchivePaths(options: HistoryStoreOptions = {}): HistoryArchivePaths {
    const env = options.env ?? process.env;
    const configured = (env["CLAUDE_CONFIG_DIR"] ?? "").trim();
    const base = configured === "" ? join(options.home ?? homedir(), ".claude") : configured;
    const dir = options.dir ?? join(base, "ac", "history-index");

    return {
        dir,
        databasePath: join(dir, DATABASE_FILE_NAME),
    };
}

/**
 * Opens the archive, creating its directory, file and schema on first use.
 *
 * @throws Error when the sqlite binding is missing, when a pragma does not read back the value it
 *         was set to, or when the schema cannot be created.
 */
export async function openHistoryStore(options: HistoryStoreOptions = {}): Promise<HistoryStore> {
    const paths = resolveArchivePaths(options);
    const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;

    // 1. The directory first, and 0700 even if it already exists with a looser mode: the parent
    //    `~/.claude` is world-readable, and under umask 022 an archive of everything the user has
    //    ever discussed would end up more exposed than the transcripts it was built from.
    mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
    chmodSync(paths.dir, 0o700);

    // 2. Now the file, which sqlite creates with the process umask applied, hence the explicit
    //    tightening straight afterwards. The WAL and shared-memory siblings are covered by the
    //    directory mode above, which is what actually gates another user reaching any of them.
    const sqlite = await loadSqlite();
    const db = new sqlite.DatabaseSync(paths.databasePath);
    chmodSync(paths.databasePath, 0o600);

    // 3. Pragmas, each read back. journal_mode defaults to `delete` and busy_timeout to 0, so a
    //    second writer would fail instantly instead of waiting; neither may be assumed to have
    //    taken effect just because the statement ran without error.
    applyPragmas(db, busyTimeoutMs);

    // 4. The version gate before the schema: a file from a newer build must not be touched by this
    //    one's CREATE statements either, since a renamed table would silently be recreated empty.
    //    The version that counts is the one `createSchema` settles on under its write lock, since a
    //    second process may have migrated, or a newer build written, between this read and that one.
    const observedVersion = readUserVersion(db);
    const schemaVersion = observedVersion <= HISTORY_SCHEMA_VERSION ? createSchema(db) : observedVersion;

    return createStore(db, paths.databasePath, schemaVersion, options.retention ?? KEEP_FOREVER, busyTimeoutMs);
}

/** Wraps {@link openHistoryStore} in the open-once memoization described on {@link HistoryStoreHandle}. */
export function createHistoryStoreHandle(options: HistoryStoreOptions = {}): HistoryStoreHandle {
    let openPromise: Promise<HistoryStore> | undefined;

    return {
        ensureOpen: (): Promise<HistoryStore> => {
            if (openPromise === undefined) {
                // The memoised promise is the lock, but only a FULFILLED one is worth keeping. Cached,
                // a rejection (a directory that briefly could not be created, a pragma lost to a
                // competing process) would be handed to every later caller and the tool would stay
                // broken until the MCP server restarts, which is the whole process lifetime.
                const attempt: Promise<HistoryStore> = openHistoryStore(options).catch((error: unknown) => {
                    if (openPromise === attempt) {
                        openPromise = undefined;
                    }

                    throw error;
                });
                openPromise = attempt;
            }

            return openPromise;
        },
        close: async (): Promise<void> => {
            if (openPromise === undefined) {
                return;
            }

            const pending = openPromise;
            openPromise = undefined;
            const store = await pending;
            store.close();
        },
    };
}

// ---------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------

/**
 * The single point where the sqlite specifier appears, and it is inside a function body on purpose.
 *
 * A Node without `node:sqlite` loses this one tool; a top-level import would take the whole MCP
 * server down with it, because the server module is reachable from the CLI entrypoint.
 */
export async function loadSqlite(): Promise<SqliteModule> {
    try {
        const loaded: SqliteModule = await import("node:sqlite");

        return loaded;
    } catch (error) {
        throw new Error(
            "the history archive needs the node:sqlite builtin, which requires Node 22.13.0 or newer",
            { cause: error },
        );
    }
}

/**
 * Sets the three connection pragmas and verifies each one actually took.
 *
 * `busy_timeout` goes FIRST because the `journal_mode` conversion is itself a lock-taking statement
 * and sqlite's default timeout is 0. Measured on node v22.17.1 against a fresh `delete`-mode file
 * held open by a reader: the conversion fails with `database is locked` (errcode 5) after 0 ms with
 * no timeout set, and waits 329 ms when a 300 ms timeout was set first. So the old order exposed the
 * very first open on a machine, where two `ac` processes both try to convert, to an instant failure.
 * (A competing WRITER is a different shape: the conversion never calls the busy handler for that
 * one, failing in 0 ms either way, which is why `openHistoryStore` failing here is still reachable.)
 */
function applyPragmas(db: SqliteDatabase, busyTimeoutMs: number): void {
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");

    assertPragma(db, "PRAGMA journal_mode", "journal_mode", "wal");
    assertPragma(db, "PRAGMA busy_timeout", "timeout", busyTimeoutMs);
    assertPragma(db, "PRAGMA synchronous", "synchronous", SYNCHRONOUS_NORMAL);
}

/** Reads one pragma back and refuses to continue when it does not hold the value just set. */
function assertPragma(db: SqliteDatabase, sql: string, column: string, expected: string | number): void {
    const actual = db.prepare(sql).get()?.[column];
    if (actual !== expected) {
        throw new Error(`${sql} read back as ${String(actual)} instead of ${String(expected)}`);
    }
}

function readUserVersion(db: SqliteDatabase): number {
    const value = db.prepare("PRAGMA user_version").get()?.["user_version"];

    return typeof value === "number" ? value : 0;
}

/**
 * Creates or migrates the schema and stamps the version, all inside one transaction so two processes
 * opening the same file cannot each get half of it, nor both migrate it.
 *
 * @returns The version the file holds once the transaction commits. It exceeds
 *          {@link HISTORY_SCHEMA_VERSION} only when a newer build wrote the file after the caller's
 *          own unlocked read, in which case nothing here touched it.
 */
function createSchema(db: SqliteDatabase): number {
    db.exec("BEGIN IMMEDIATE");
    let open = true;
    try {
        // 1. Re-read the version under the write lock. The caller's read happened before any lock,
        //    so a competing `ac` process may have migrated this file in between; trusting the stale
        //    value would run the ALTERs a second time and fail on a duplicate column.
        const currentVersion = readUserVersion(db);
        if (currentVersion > HISTORY_SCHEMA_VERSION) {
            // A newer build got here first: touch nothing, and let `finally` end the empty transaction.
            return currentVersion;
        }

        // 2. Migrate an existing version-1 file in place. A version-0 file is new and gets the full
        //    current schema from step 3 alone.
        if (currentVersion === 1) {
            for (const statement of MIGRATE_V1_TO_V2_STATEMENTS) {
                db.exec(statement);
            }
        }

        // 3. Every statement is IF NOT EXISTS, so on a migrated file only the new `source` index runs.
        for (const statement of SCHEMA_STATEMENTS) {
            db.exec(statement);
        }
        if (currentVersion < HISTORY_SCHEMA_VERSION) {
            db.exec(`PRAGMA user_version = ${HISTORY_SCHEMA_VERSION}`);
        }
        db.exec("COMMIT");
        // Cleared only once the COMMIT has actually returned: a COMMIT that throws leaves sqlite's
        // transaction OPEN (measured under contention), and clearing the flag first would skip the
        // rollback below and hand the caller a connection stuck inside a transaction for good.
        open = false;

        return HISTORY_SCHEMA_VERSION;
    } finally {
        if (open) {
            rollbackQuietly(db);
        }
    }
}

/**
 * Rolls back, tolerating the one error that means the rollback was unnecessary.
 *
 * Some failures roll their own transaction back before throwing: measured on node v22.17.1, a write
 * that exceeds `max_page_count` throws `database or disk is full` (errcode 13) with the transaction
 * already gone, so the explicit ROLLBACK then throws `cannot rollback - no transaction is active`
 * (errcode 1, `ERR_SQLITE_ERROR`). Since `isBusyError` correctly refuses errcode 1, that second
 * error would propagate in place of the first and the caller would be told the rollback failed
 * instead of that the disk is full. Anything else propagates: a rollback that fails for a reason we
 * do not recognize is real news.
 */
function rollbackQuietly(db: SqliteDatabase): void {
    try {
        db.exec("ROLLBACK");
    } catch (error) {
        if (!isNoTransactionError(error)) {
            throw error;
        }
    }
}

// ---------------------------------------------------------------------------
// The store itself
// ---------------------------------------------------------------------------

const INSERT_TURN_SQL = `INSERT OR IGNORE INTO turns
    (uuid, session_id, project_path, ts, role, kind, is_sub, agent_type, body, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const INSERT_TURN_INDEX_SQL = "INSERT INTO turns_fts(rowid, body) VALUES (?, ?)";

/** Skill texts indexed before the distiller learned to skip them; its `isSkillBody` is the same test. */
const SKILL_BODY_CONDITION = `kind = 'prose' AND role = 'user' AND (
    body GLOB 'Base directory for this skill: *'
    OR (body GLOB '<command-message>*' AND instr(substr(body, 1, 500),
        '<skill-format>true</skill-format>' || char(10) || 'Base directory for this skill: ') > 0)
)`;

/**
 * Only a text stored more than once: a row does not say whether the host or the user put it there, and what the
 * user pasted with a question of their own is there once.
 */
const REPEATED_SKILL_BODIES_CONDITION = `${SKILL_BODY_CONDITION} AND body IN (
    SELECT body FROM turns WHERE ${SKILL_BODY_CONDITION} GROUP BY body HAVING count(*) > 1
)`;

/** Lock wait during the daily prune: a search must not stand behind another writer for housekeeping. */
const BACKGROUND_BUSY_TIMEOUT_MS = 100;

/** Turns one prune transaction deletes: small enough that a waiting writer never reaches its busy timeout. */
const PRUNE_BATCH_SIZE = 500;

/** Turns one prune scan lists, so a first prune of millions never holds every id at once. */
const PRUNE_SCAN_SIZE = 50_000;

const INSERT_QUARANTINE_SQL = `INSERT OR IGNORE INTO quarantine
    (session_id, project_path, source_path, seen_at, raw)
    VALUES (?, ?, ?, ?, ?)`;

const UPSERT_SESSION_SQL = `INSERT INTO sessions
    (session_id, project_path, title, first_prompt, mtime, is_sub, agent_type, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
        project_path = excluded.project_path,
        title = excluded.title,
        first_prompt = excluded.first_prompt,
        mtime = excluded.mtime,
        is_sub = excluded.is_sub,
        agent_type = excluded.agent_type,
        source = excluded.source`;

const UPSERT_MANIFEST_SQL = `INSERT INTO manifest
    (transcript_key, session_id, cursor, head_fingerprint, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(transcript_key) DO UPDATE SET
        session_id = excluded.session_id,
        cursor = excluded.cursor,
        head_fingerprint = excluded.head_fingerprint,
        updated_at = excluded.updated_at`;

const SELECT_MANIFEST_SQL = "SELECT cursor, head_fingerprint, updated_at FROM manifest WHERE transcript_key = ?";

/** A body already run through {@link redact}, paired with the row it belongs to. */
interface RedactedRow {
    readonly row: DistillRow;
    readonly body: string;
}

function createStore(
    db: SqliteDatabase,
    databasePath: string,
    schemaVersion: number,
    retention: HistoryRetention,
    busyTimeoutMs: number,
): HistoryStore {
    const writable = schemaVersion <= HISTORY_SCHEMA_VERSION;

    // Tracked here rather than through `DatabaseSync.isTransaction`, which only exists from Node
    // 22.16.0 while this feature's floor is 22.13.0; on the versions in between the getter reads
    // `undefined` and a rollback would be skipped, leaving a write transaction open for good.
    let inTransaction = false;
    let closed = false;

    function assertWritable(): void {
        if (writable) {
            return;
        }

        throw new Error(
            `the history archive at ${databasePath} reports schema version ${schemaVersion}, but this build of `
            + `ac knows version ${HISTORY_SCHEMA_VERSION}; upgrade ac to write to this archive`,
        );
    }

    function begin(): void {
        db.exec("BEGIN IMMEDIATE");
        inTransaction = true;
    }

    function commit(): void {
        db.exec("COMMIT");
        // After the exec, never before. A COMMIT that throws leaves sqlite's transaction OPEN
        // (measured: `database is locked`, errcode 5, under a reader holding SHARED in rollback-journal
        // mode), so a flag cleared first makes `rollback()` believe there is nothing to roll back. The
        // transaction then stays open on a long-lived connection and every later call throws `cannot
        // start a transaction within a transaction`, errcode 1, which is not a busy error and so takes
        // down the search rather than degrading it.
        inTransaction = false;
    }

    function rollback(): void {
        if (!inTransaction) {
            return;
        }
        // The flag clears AFTER the statement, for the same reason `commit()` does it that way: if
        // ROLLBACK itself throws with anything other than "no transaction is active", sqlite is
        // still inside a transaction, and a flag already set to false would let the next `begin()`
        // issue a nested BEGIN and poison the connection for the process lifetime with a non-busy
        // error. Reaching that needs an open cursor, which nothing does today because every read
        // goes through `.all()` rather than `.iterate()`, so this is unreachable rather than safe;
        // it is two lines and the consequence is a dead store, so the ordering is fixed anyway.
        rollbackQuietly(db);
        inTransaction = false;
    }

    function readManifest(transcriptKey: string): HistoryManifestEntry | undefined {
        const row = db.prepare(SELECT_MANIFEST_SQL).get(transcriptKey);
        if (row === undefined) {
            return undefined;
        }

        return {
            cursor: Number(row["cursor"]),
            headFingerprint: String(row["head_fingerprint"]),
            updatedAt: Number(row["updated_at"]),
        };
    }

    function writeSession(record: HistorySessionRecord, counts: Record<string, number>): void {
        db.prepare(UPSERT_SESSION_SQL).run(
            record.sessionId,
            record.projectPath ?? null,
            record.title === undefined ? null : redactInto(record.title, counts),
            redactInto(record.firstPrompt, counts),
            record.mtime ?? null,
            record.isSubagent ? 1 : 0,
            record.agentType ?? null,
            record.source,
        );
    }

    /**
     * Writes one file's rows, quarantine lines, session metadata and cursor in a single
     * `BEGIN IMMEDIATE` transaction, so a reader never sees half a file and a crash leaves the
     * cursor where it was rather than past rows that never landed.
     */
    function ingest(request: HistoryIngestRequest): HistoryIngestResult {
        assertWritable();

        // 1. Redact before taking the write lock. It is pure CPU work over possibly thousands of
        //    rows, and holding the lock through it would stall every other `ac` process for no
        //    reason. Counts cover every redacted row, including ones a duplicate uuid then ignores.
        const redactions: Record<string, number> = {};
        const now = Date.now();
        const live = request.rows.filter((row) => !isExpired(row, retention, now));
        const rows: RedactedRow[] = live.map((row) => ({
            row,
            body: redactInto(row.body, redactions),
        }));
        const quarantined = (request.quarantined ?? []).map((entry) => ({
            entry,
            raw: redactInto(entry.raw, redactions),
        }));

        try {
            begin();
        } catch (error) {
            if (!isBusyError(error)) {
                throw error;
            }

            return emptyIngestResult(redactions, { busy: true });
        }

        try {
            // 2. Re-read the cursor INSIDE the transaction. `priorCursor` was read before the lock
            //    existed, so a concurrent sync may already have taken this delta and more; when it
            //    has, this pass writes nothing and leaves the further-along cursor alone. The
            //    fingerprint has to match for that to hold: a different head means the file was
            //    rewritten, the caller is doing a full re-read, and the cursor legitimately moves
            //    backwards. It also does when the caller saw the stored cursor itself and the file
            //    now ends before it: the file was cut in the middle, behind the same head.
            const stored = readManifest(request.transcriptKey);
            const wasCut = request.cursor < request.priorCursor && stored?.cursor === request.priorCursor;
            if (stored !== undefined
                && !wasCut
                && stored.headFingerprint === request.headFingerprint
                && stored.cursor >= request.cursor) {
                rollback();

                return emptyIngestResult(redactions, { skipped: true });
            }

            const result = writeAll(request, rows, quarantined, redactions);
            commit();

            return result;
        } catch (error) {
            rollback();
            if (!isBusyError(error)) {
                throw error;
            }

            return emptyIngestResult(redactions, { busy: true });
        }
    }

    /** The body of the ingest transaction, split out so the lock-handling above stays readable. */
    function writeAll(
        request: HistoryIngestRequest,
        rows: readonly RedactedRow[],
        quarantined: readonly { entry: HistoryQuarantineEntry; raw: string }[],
        redactions: Record<string, number>,
    ): HistoryIngestResult {
        const insertTurn = db.prepare(INSERT_TURN_SQL);
        const insertIndex = db.prepare(INSERT_TURN_INDEX_SQL);
        let rowsAdded = 0;

        // 1. One insert per row, then the matching index insert for the ones that actually landed.
        //    The external-content index is not maintained by sqlite, so skipping this leaves every
        //    search empty with no error; and indexing a row whose uuid was ignored would put a
        //    duplicate entry in the index, which is why `changes` decides rather than the row list.
        for (const { row, body } of rows) {
            const outcome = insertTurn.run(
                row.id,
                row.sessionId,
                row.projectPath,
                row.ts ?? null,
                row.role,
                row.kind,
                row.isSubagent ? 1 : 0,
                row.agentType ?? null,
                body,
                request.source,
            );

            if (Number(outcome.changes) === 0) {
                continue;
            }

            insertIndex.run(Number(outcome.lastInsertRowid), body);
            rowsAdded += 1;
        }

        // 2. Quarantined lines, deduplicated on (source_path, raw) so re-reading an unchanged file
        //    does not grow the table.
        const insertQuarantine = db.prepare(INSERT_QUARANTINE_SQL);
        const seenAt = Date.now();
        let quarantinedCount = 0;
        for (const { entry, raw } of quarantined) {
            const outcome = insertQuarantine.run(
                entry.sessionId ?? null,
                entry.projectPath ?? null,
                entry.sourcePath,
                seenAt,
                raw,
            );
            quarantinedCount += Number(outcome.changes) === 0 ? 0 : 1;
        }

        if (request.session !== undefined) {
            writeSession(request.session, redactions);
        }

        // 3. The cursor last: it is the record of what the statements above accomplished, so it must
        //    not be visible to another process before them.
        db.prepare(UPSERT_MANIFEST_SQL).run(
            request.transcriptKey,
            request.sessionId,
            request.cursor,
            request.headFingerprint,
            seenAt,
        );

        return {
            rowsAdded,
            rowsIgnored: request.rows.length - rowsAdded,
            quarantined: quarantinedCount,
            redactions,
            skipped: false,
            busy: false,
        };
    }

    /**
     * Deletes the turns `listed` finds, in short transactions so no other `ac` process waits long for the lock.
     *
     * The index row goes first and with the body it was built from: sqlite does not maintain an external-content
     * index, and a turn deleted without this leaves its words matching a row that is gone. SQL copies the body
     * itself, because older `node:sqlite` builds cut a text at its first NUL on the way through JavaScript.
     *
     * `condition` is checked again on each delete: another process may have pruned the listed turn meanwhile, and
     * sqlite hands a freed id to the next turn ingested.
     */
    function deleteTurns(condition: SqlStatement, deadline: number, listed = condition): HistoryPruneResult {
        const deleteIndex = db.prepare(
            "INSERT INTO turns_fts(turns_fts, rowid, body) "
            + `SELECT 'delete', id, body FROM turns WHERE id = ? AND (${condition.sql})`,
        );
        const deleteTurn = db.prepare(`DELETE FROM turns WHERE id = ? AND (${condition.sql})`);
        let removed = 0;

        for (;;) {
            const ids = db.prepare(`SELECT id FROM turns WHERE ${listed.sql} LIMIT ${PRUNE_SCAN_SIZE}`)
                .all(...listed.params);
            for (let start = 0; start < ids.length; start += PRUNE_BATCH_SIZE) {
                if (Date.now() >= deadline) {
                    return { removed, finished: false };
                }

                let batch = 0;
                try {
                    begin();
                    for (const { id } of ids.slice(start, start + PRUNE_BATCH_SIZE)) {
                        deleteIndex.run(Number(id), ...condition.params);
                        batch += Number(deleteTurn.run(Number(id), ...condition.params).changes);
                    }
                    commit();
                    removed += batch;
                } catch (error) {
                    rollback();
                    if (!isBusyError(error)) {
                        throw error;
                    }

                    return { removed, finished: false };
                }
            }

            if (ids.length < PRUNE_SCAN_SIZE) {
                return { removed, finished: true };
            }
        }
    }

    function prune(request: HistoryPruneRequest = {}): HistoryPruneResult {
        assertWritable();
        if (request.maxMillis === undefined) {
            return pruneAll(request);
        }

        db.exec(`PRAGMA busy_timeout = ${BACKGROUND_BUSY_TIMEOUT_MS}`);
        try {
            return pruneAll(request);
        } finally {
            db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
        }
    }

    function pruneAll(request: HistoryPruneRequest): HistoryPruneResult {
        const now = request.now ?? Date.now();
        const deadline = request.maxMillis === undefined ? Infinity : Date.now() + request.maxMillis;

        // 1. Once a day is enough, and the stamp is shared by every process on this archive.
        const last = db.prepare("SELECT finished_at FROM maintenance WHERE job = 'prune'").get()?.["finished_at"];
        if (request.minIntervalMillis !== undefined && Number(last ?? 0) > now - request.minIntervalMillis) {
            return { removed: 0, finished: true };
        }

        // 2. One pass per age limit, each reaching its turns through an index.
        let removed = 0;
        for (const { where, days } of [
            { where: "kind = 'tool_use' AND ts < ?", days: retention.tools },
            { where: "kind = 'tool_error' AND ts < ?", days: retention.tools },
            { where: "kind = 'prose' AND ts < ? AND role = 'assistant'", days: retention.replies },
            { where: "ts < ?", days: retention.all },
        ]) {
            const cutoff = cutoffOf(days, now);
            if (cutoff === undefined) {
                continue;
            }

            const pass = deleteTurns({ sql: where, params: [cutoff] }, deadline);
            removed += pass.removed;
            if (!pass.finished) {
                return { removed, finished: false };
            }
        }

        // 3. Stamped only when every limit is met, so a pass cut short goes on with the next search.
        try {
            db.prepare(
                "INSERT INTO maintenance (job, finished_at) VALUES ('prune', ?) "
                + "ON CONFLICT(job) DO UPDATE SET finished_at = excluded.finished_at",
            ).run(now);
        } catch (error) {
            if (!isBusyError(error)) {
                throw error;
            }

            return { removed, finished: false };
        }

        return { removed, finished: true };
    }

    function compact(): HistoryCompactResult {
        assertWritable();
        const { removed, finished } = deleteTurns(
            { sql: SKILL_BODY_CONDITION, params: [] },
            Infinity,
            { sql: REPEATED_SKILL_BODIES_CONDITION, params: [] },
        );
        if (!finished) {
            throw new Error("another process is writing to the history archive; try again");
        }
        db.exec("INSERT INTO turns_fts(turns_fts) VALUES ('optimize')");
        db.exec("VACUUM");
        const checkpoint = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();

        return { removed, shrunk: checkpoint?.["busy"] === 0 };
    }

    return {
        databasePath,
        schemaVersion,
        writable,
        prune,
        compact,
        getManifestEntry: readManifest,
        forgetTranscript: (transcriptKey: string): void => {
            assertWritable();
            db.prepare("DELETE FROM manifest WHERE transcript_key = ?").run(transcriptKey);
        },
        ingest,
        upsertSession: (record: HistorySessionRecord): void => {
            assertWritable();
            writeSession(record, {});
        },
        lookupSessions: (sessionIds: readonly string[]): Map<string, HistorySessionRecord> => {
            const found = new Map<string, HistorySessionRecord>();
            for (const chunk of chunkIds(sessionIds)) {
                const placeholders = chunk.map(() => "?").join(", ");
                const rows = db
                    .prepare(
                        "SELECT session_id, project_path, title, first_prompt, mtime, is_sub, agent_type, source "
                        + `FROM sessions WHERE session_id IN (${placeholders})`,
                    )
                    .all(...chunk);
                for (const row of rows) {
                    const record = toSessionRecord(row);
                    found.set(record.sessionId, record);
                }
            }

            return found;
        },
        select: (statement: SqlStatement): readonly HistoryResultRow[] => (
            db.prepare(statement.sql).all(...statement.params)
        ),
        close: (): void => {
            if (closed) {
                return;
            }
            closed = true;
            db.close();
        },
    };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Redacts one body, folding its hit counts into the caller's running total.
 *
 * The accumulator is keyed by plain string rather than by {@link RedactKind}, because
 * `Object.entries` widens a key union to `string` and recovering it would need a type assertion for
 * no gain: the map is assignable to the public `Partial<Record<RedactKind, number>>` shape as it is.
 */
function redactInto(text: string, counts: Record<string, number>): string {
    const result = redact(text);
    for (const [kind, hits] of Object.entries(result.counts)) {
        counts[kind] = (counts[kind] ?? 0) + (hits ?? 0);
    }

    return result.text;
}

function emptyIngestResult(
    redactions: Record<string, number>,
    flags: { skipped?: boolean; busy?: boolean },
): HistoryIngestResult {
    return {
        rowsAdded: 0,
        rowsIgnored: 0,
        quarantined: 0,
        redactions,
        skipped: flags.skipped === true,
        busy: flags.busy === true,
    };
}

/** Splits an id list into bind-parameter-sized chunks, since sqlite caps variables per statement. */
function chunkIds(sessionIds: readonly string[]): string[][] {
    const chunks: string[][] = [];
    for (let index = 0; index < sessionIds.length; index += LOOKUP_CHUNK_SIZE) {
        chunks.push([...sessionIds.slice(index, index + LOOKUP_CHUNK_SIZE)]);
    }

    return chunks;
}

function toSessionRecord(row: Record<string, HistoryCellValue>): HistorySessionRecord {
    return {
        sessionId: String(row["session_id"]),
        projectPath: asText(row["project_path"]),
        title: asText(row["title"]),
        firstPrompt: asText(row["first_prompt"]) ?? "",
        mtime: asNumber(row["mtime"]),
        isSubagent: Number(row["is_sub"]) === 1,
        agentType: asText(row["agent_type"]),
        source: asSource(row["source"]),
    };
}

/**
 * Narrows a stored `source` cell. Only this module's own writes put a value there, so anything
 * outside the union means a damaged row, read as the `claude-code` its column default would have been.
 */
function asSource(value: HistoryCellValue | undefined): HistorySource {
    if (value === "opencode" || value === "kiro") {
        return value;
    }

    return "claude-code";
}

function asText(value: HistoryCellValue | undefined): string | undefined {
    return typeof value === "string" ? value : undefined;
}

function asNumber(value: HistoryCellValue | undefined): number | undefined {
    return typeof value === "number" ? value : undefined;
}

/**
 * Recognizes a lock contention error, which is a degraded pass rather than a failure.
 *
 * `SQLITE_BUSY` (5) and `SQLITE_LOCKED` (6), including their extended forms. Measured on node
 * v22.17.1, a blocked writer throws an `Error` with `code: "ERR_SQLITE_ERROR"`, `errcode: 5` and
 * `errstr: "database is locked"`.
 */
function isBusyError(error: unknown): boolean {
    const primary = primaryResultCode(error);

    return primary === 5 || primary === 6;
}

/**
 * Recognizes the one rollback failure that carries no information: there was nothing to roll back.
 *
 * Errcode 1 is `SQLITE_ERROR`, which covers every SQL logic error, so the message has to narrow it:
 * matching on errcode alone would swallow a genuine failure. Measured message on node v22.17.1:
 * `cannot rollback - no transaction is active`.
 */
function isNoTransactionError(error: unknown): boolean {
    return primaryResultCode(error) === 1
        && error instanceof Error
        && error.message.includes("no transaction is active");
}

/** The primary sqlite result code behind a thrown error, or undefined when it is not a sqlite error. */
function primaryResultCode(error: unknown): number | undefined {
    if (!(error instanceof Error) || !("errcode" in error)) {
        return undefined;
    }

    const errcode = error.errcode;
    if (typeof errcode !== "number") {
        return undefined;
    }

    // Extended result codes carry the primary code in the low eight bits, so masking catches
    // `SQLITE_BUSY_SNAPSHOT` and friends alongside plain `SQLITE_BUSY`.
    return errcode & 0xff;
}
