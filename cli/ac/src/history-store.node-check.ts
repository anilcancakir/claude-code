import { after, test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    HISTORY_SCHEMA_VERSION,
    createHistoryStoreHandle,
    openHistoryStore,
    resolveArchivePaths,
} from "./history-store.ts";
import type { HistoryIngestResult, HistoryResultRow, HistorySource, HistoryStore } from "./history-store.ts";
import type { HistoryRetention } from "./history-retention.ts";
import type { DistillRow } from "./history-distill.ts";
import type { HistoryQueryFilters } from "./history-query.ts";
import {
    buildContentQuery,
    buildCountQuery,
    buildReadQuery,
    buildSessionsQuery,
    toMatchExpression,
} from "./history-query.ts";

// This suite runs under `node --experimental-strip-types --test`, never under `bun test`: bun 1.3.10
// cannot resolve `node:sqlite` the moment the binding is used, which is why the filename ends in
// `.node-check.ts` rather than `.test.ts`. See the Codebase Conventions note in the plan.

const roots: string[] = [];
const stores: HistoryStore[] = [];

after(() => {
    for (const store of stores) {
        store.close();
    }
    for (const root of roots) {
        rmSync(root, { force: true, recursive: true });
    }
});

/** Fresh temp archive directory, registered for cleanup. Never touches the user's real `~/.claude`. */
function tempArchiveDir(): string {
    const root = mkdtempSync(join(tmpdir(), "ac-history-"));
    roots.push(root);

    return join(root, "archive");
}

/** Opens a store against a fresh temp directory and registers it for cleanup. */
async function openTempStore(overrides: {
    dir?: string;
    busyTimeoutMs?: number;
    retention?: HistoryRetention;
} = {}): Promise<HistoryStore> {
    const store = await openHistoryStore({
        dir: overrides.dir ?? tempArchiveDir(),
        busyTimeoutMs: overrides.busyTimeoutMs,
        retention: overrides.retention,
    });
    stores.push(store);

    return store;
}

let rowSeed = 0;

/** Builds one distilled row with a unique uuid unless the caller pins one. */
function makeRow(body: string, overrides: Partial<DistillRow> = {}): DistillRow {
    rowSeed += 1;

    return {
        id: `uuid-${rowSeed}`,
        sessionId: "session-a",
        projectPath: "/tmp/proj-a",
        ts: 1_750_000_000_000,
        role: "user",
        kind: "prose",
        isSubagent: false,
        agentType: undefined,
        body,
        ...overrides,
    };
}

/** Minimal ingest request around a row list, so each test states only what it cares about. */
function ingestOnce(
    store: HistoryStore,
    rows: readonly DistillRow[],
    cursor = 100,
    source: HistorySource = "claude-code",
): HistoryIngestResult {
    return store.ingest({
        transcriptKey: `key-${cursor}-${rows.length}-${rowSeed}`,
        sessionId: rows[0]?.sessionId ?? "session-a",
        source,
        priorCursor: 0,
        cursor,
        headFingerprint: "fingerprint-a",
        rows,
    });
}

function firstRow(rows: readonly HistoryResultRow[]): HistoryResultRow {
    const row = rows[0];
    assert.ok(row !== undefined, "expected at least one row");

    return row;
}

function count(store: HistoryStore, sql: string, ...params: readonly (string | number)[]): number {
    return Number(firstRow(store.select({ sql, params }))["c"]);
}

// Smoke test for the `test:node` runner itself (Step 6): proves an in-memory FTS5 table with the
// `unicode61` tokenizer folds Turkish diacritics, so a diacritic-free prefix query still matches
// diacritic-bearing indexed text.
test("unicode61 tokenizer folds Turkish diacritics for a prefix match", () => {
    const db = new DatabaseSync(":memory:");

    db.exec("CREATE VIRTUAL TABLE turns_fts USING fts5(body, tokenize='unicode61')");
    db.prepare("INSERT INTO turns_fts(body) VALUES (?)").run("gözden geçirildi");

    const row = db
        .prepare("SELECT body FROM turns_fts WHERE turns_fts MATCH ?")
        .get('"gozden"*');

    assert.equal(row?.body, "gözden geçirildi");

    db.close();
});

test("resolveArchivePaths prefers CLAUDE_CONFIG_DIR over the home directory", () => {
    const relocated = resolveArchivePaths({ env: { CLAUDE_CONFIG_DIR: "/tmp/elsewhere" }, home: "/tmp/home" });
    assert.equal(relocated.dir, join("/tmp/elsewhere", "ac", "history-index"));

    const defaulted = resolveArchivePaths({ env: {}, home: "/tmp/home" });
    assert.equal(defaulted.dir, join("/tmp/home", ".claude", "ac", "history-index"));
    assert.equal(defaulted.databasePath, join(defaulted.dir, "history.db"));
});

test("creates the archive directory 0700 and the database file 0600", async () => {
    const dir = tempArchiveDir();
    const store = await openTempStore({ dir });

    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(statSync(store.databasePath).mode & 0o777, 0o600);
});

test("sets and reads back journal_mode, busy_timeout and synchronous", async () => {
    const store = await openTempStore();

    assert.equal(firstRow(store.select({ sql: "PRAGMA journal_mode", params: [] }))["journal_mode"], "wal");
    assert.equal(firstRow(store.select({ sql: "PRAGMA busy_timeout", params: [] }))["timeout"], 5000);
    assert.equal(firstRow(store.select({ sql: "PRAGMA synchronous", params: [] }))["synchronous"], 1);
    const version = firstRow(store.select({ sql: "PRAGMA user_version", params: [] }))["user_version"];
    assert.equal(version, HISTORY_SCHEMA_VERSION);
});

test("re-ingesting the same uuid leaves exactly one row and one index entry", async () => {
    const store = await openTempStore();
    const row = makeRow("KRXQ-DUPLICATE marker body");

    const first = ingestOnce(store, [row], 100);
    const second = ingestOnce(store, [row], 200);

    assert.equal(first.rowsAdded, 1);
    assert.equal(second.rowsAdded, 0);
    assert.equal(second.rowsIgnored, 1);
    assert.equal(count(store, "SELECT count(*) AS c FROM turns WHERE uuid = ?", row.id), 1);
    assert.equal(
        count(store, "SELECT count(*) AS c FROM turns_fts WHERE turns_fts MATCH ?", '"KRXQ-DUPLICATE"*'),
        1,
    );
});

test("redacts every body before binding it", async () => {
    const store = await openTempStore();
    const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const result = ingestOnce(store, [makeRow(`leaked ${token} in prose`)]);

    const stored = String(firstRow(store.select({ sql: "SELECT body FROM turns", params: [] }))["body"]);

    assert.ok(stored.includes("[REDACTED:"), `expected a redaction marker, got ${stored}`);
    assert.ok(!stored.includes(token), "the raw token must never reach the archive");
    assert.equal(result.redactions["github-pat"], 1);
});

test("a row written through the normal path is findable via MATCH with no rebuild", async () => {
    const store = await openTempStore();

    ingestOnce(store, [makeRow("VZPL-EXTERNAL-CONTENT marker written through ingest")]);

    // The assertion that catches a missing per-row index insert: SQLite does not populate an
    // external-content FTS5 index when you insert into its content table, and no `rebuild` runs on
    // the write path, so a zero here means the index insert is missing rather than merely late.
    assert.equal(
        count(store, "SELECT count(*) AS c FROM turns_fts WHERE turns_fts MATCH ?", '"VZPL-EXTERNAL-CONTENT"*'),
        1,
    );
});

test("snippet() returns highlighted text through the external-content index", async () => {
    const store = await openTempStore();

    ingestOnce(store, [makeRow("prelude WJQT-SNIPPET-TARGET and the rest of the sentence")]);

    const statement = buildContentQuery({
        match: toMatchExpression("WJQT-SNIPPET-TARGET", { prefix: false }),
        filters: {},
        limit: 5,
        offset: 0,
    });
    const snippet = String(firstRow(store.select(statement))["snippet"]);

    assert.ok(snippet.includes("«"), `expected highlight markers, got ${snippet}`);
    assert.ok(snippet.includes("WJQT"), `expected the matched term in the excerpt, got ${snippet}`);
});

test("executes every Step 3 builder against the real schema, including the hostile query inputs", async () => {
    const store = await openTempStore();

    ingestOnce(store, [
        makeRow("opened with node:sqlite and closed again", { sessionId: "session-a" }),
        makeRow("compiled the C++ target twice", { sessionId: "session-a" }),
        makeRow("node:sqlite mentioned in another session", { sessionId: "session-b" }),
        makeRow("unrelated body in a third session", { sessionId: "session-c", projectPath: "/tmp/proj-b" }),
    ]);

    // 1. content: MATCH plus a metadata filter, on the input that throws when passed raw.
    const content = store.select(buildContentQuery({
        match: toMatchExpression("node:sqlite", { prefix: true }),
        filters: { path: "proj-a", role: "user" },
        limit: 10,
        offset: 0,
    }));
    assert.equal(content.length, 2);

    // 2. count: the cheaper subquery shape, on the other input that throws when passed raw.
    const counted = firstRow(store.select(buildCountQuery({
        match: toMatchExpression("C++", { prefix: true }),
        filters: { kind: "prose" },
    })));
    assert.ok(Number(counted["matches"]) >= 1, "the C++ pattern must return a count rather than throw");

    // 3. sessions: the aggregate-plus-MATERIALIZED shape, the only one FTS5 can reject outright.
    const sessions = store.select(buildSessionsQuery({
        match: toMatchExpression("node:sqlite", { prefix: true }),
        filters: {},
        limit: 10,
        offset: 0,
    }));
    assert.equal(sessions.length, 2);
    assert.deepEqual(
        sessions.map((row) => String(row["session_id"])).sort(),
        ["session-a", "session-b"],
    );
    assert.equal(Number(firstRow(sessions.filter((row) => row["session_id"] === "session-a"))["hits"]), 1);

    // 4. read: no MATCH at all, addressed by session id alone.
    const read = store.select(buildReadQuery({ sessionId: "session-a", limit: 10, offset: 0 }));
    assert.equal(read.length, 2);
});

test("refuses to write when the archive's user_version is newer than this build knows", async () => {
    const dir = tempArchiveDir();
    const store = await openTempStore({ dir });
    ingestOnce(store, [makeRow("HFTR-PRE-UPGRADE body")]);
    store.close();

    const raw = new DatabaseSync(store.databasePath);
    raw.exec(`PRAGMA user_version = ${HISTORY_SCHEMA_VERSION + 7}`);
    raw.close();

    const newer = await openTempStore({ dir });
    assert.equal(newer.writable, false);
    assert.equal(newer.schemaVersion, HISTORY_SCHEMA_VERSION + 7);

    assert.throws(
        () => ingestOnce(newer, [makeRow("HFTR-POST-UPGRADE body")]),
        (error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            assert.ok(message.includes(String(HISTORY_SCHEMA_VERSION + 7)), `must name the file version: ${message}`);
            assert.ok(message.includes(String(HISTORY_SCHEMA_VERSION)), `must name the build version: ${message}`);

            return true;
        },
    );

    // The read path stays usable against a newer archive; only writing is refused.
    assert.equal(count(newer, "SELECT count(*) AS c FROM turns"), 1);
});

// The schema exactly as the version-1 build created it, before `source` existed. Kept literal so the
// migration test keeps exercising a real v1 file after `SCHEMA_STATEMENTS` moves on.
const VERSION_1_SCHEMA: readonly string[] = [
    `CREATE TABLE turns (
        id INTEGER PRIMARY KEY,
        uuid TEXT UNIQUE NOT NULL,
        session_id TEXT NOT NULL,
        project_path TEXT,
        ts INTEGER,
        role TEXT NOT NULL,
        kind TEXT NOT NULL,
        is_sub INTEGER NOT NULL DEFAULT 0,
        agent_type TEXT,
        body TEXT NOT NULL
    )`,
    "CREATE VIRTUAL TABLE turns_fts USING fts5(body, content=turns, content_rowid=id, tokenize='unicode61')",
    "CREATE INDEX turns_session_ts ON turns(session_id, ts)",
    "CREATE INDEX turns_project_ts ON turns(project_path, ts DESC)",
    "CREATE INDEX turns_kind_ts ON turns(kind, ts DESC)",
    "CREATE INDEX turns_ts ON turns(ts DESC)",
    `CREATE TABLE sessions (
        session_id TEXT PRIMARY KEY,
        project_path TEXT,
        title TEXT,
        first_prompt TEXT,
        mtime INTEGER,
        is_sub INTEGER NOT NULL DEFAULT 0,
        agent_type TEXT
    )`,
    `CREATE TABLE manifest (
        transcript_key TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        cursor INTEGER NOT NULL,
        head_fingerprint TEXT NOT NULL,
        updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE quarantine (
        id INTEGER PRIMARY KEY,
        session_id TEXT,
        project_path TEXT,
        source_path TEXT NOT NULL,
        seen_at INTEGER NOT NULL,
        raw TEXT NOT NULL,
        UNIQUE(source_path, raw)
    )`,
];

test("migrates a version-1 archive in place, keeping its rows as claude-code", async () => {
    const dir = tempArchiveDir();
    mkdirSync(dir, { recursive: true });
    const databasePath = join(dir, "history.db");

    // 1. A v1 file holding one indexed turn and one session, exactly as the previous build left it.
    const legacy = new DatabaseSync(databasePath);
    for (const statement of VERSION_1_SCHEMA) {
        legacy.exec(statement);
    }
    const inserted = legacy
        .prepare(
            "INSERT INTO turns (uuid, session_id, project_path, ts, role, kind, is_sub, agent_type, body) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
            "uuid-legacy",
            "session-legacy",
            "/tmp/proj-a",
            1_750_000_000_000,
            "user",
            "prose",
            0,
            null,
            "MGRV-LEGACY-TURN body",
        );
    legacy.prepare("INSERT INTO turns_fts(rowid, body) VALUES (?, ?)")
        .run(Number(inserted.lastInsertRowid), "MGRV-LEGACY-TURN body");
    legacy.prepare("INSERT INTO sessions (session_id, title, first_prompt) VALUES (?, ?, ?)")
        .run("session-legacy", "legacy title", "first");
    // The earlier Kiro ingester's shape: `sess_` session ids and uuids, relabelled by the migration.
    legacy
        .prepare(
            "INSERT INTO turns (uuid, session_id, project_path, ts, role, kind, is_sub, agent_type, body) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run("sess_k1:line-1:prose", "sess_k1", "/tmp/proj-k", 1_750_000_000_000, "user", "prose", 0, null, "kiro");
    legacy.prepare("INSERT INTO sessions (session_id, title, first_prompt) VALUES (?, ?, ?)")
        .run("sess_k1", "kiro title", "first");
    legacy.exec("PRAGMA user_version = 1");
    legacy.close();

    // 2. Reopened by this build: migrated, not rebuilt.
    const store = await openTempStore({ dir });
    assert.equal(store.writable, true);
    assert.equal(store.schemaVersion, 2);
    assert.equal(firstRow(store.select({ sql: "PRAGMA user_version", params: [] }))["user_version"], 2);
    assert.equal(
        firstRow(store.select({ sql: "SELECT source FROM turns WHERE uuid = ?", params: ["uuid-legacy"] }))["source"],
        "claude-code",
    );
    assert.equal(store.lookupSessions(["session-legacy"]).get("session-legacy")?.source, "claude-code");
    assert.equal(
        firstRow(store.select({ sql: "SELECT source FROM turns WHERE uuid = ?", params: ["sess_k1:line-1:prose"] }))[
            "source"
        ],
        "kiro",
    );
    assert.equal(store.lookupSessions(["sess_k1"]).get("sess_k1")?.source, "kiro");

    // 3. A new turn from another tool lands beside it and each source filter finds only its own.
    ingestOnce(store, [makeRow("MGRV-OPENCODE-TURN body", { sessionId: "session-opencode" })], 100, "opencode");
    const search = (pattern: string, source: HistorySource): readonly HistoryResultRow[] => store.select(
        buildContentQuery({
            match: toMatchExpression(pattern, { prefix: true }),
            filters: { source },
            limit: 10,
            offset: 0,
        }),
    );

    const opencode = search("MGRV", "opencode");
    assert.equal(opencode.length, 1);
    assert.equal(firstRow(opencode)["session_id"], "session-opencode");
    assert.equal(firstRow(opencode)["source"], "opencode");
    const claude = search("MGRV", "claude-code");
    assert.equal(claude.length, 1);
    assert.equal(firstRow(claude)["session_id"], "session-legacy");
    assert.equal(search("MGRV", "kiro").length, 0);
});

test("a version-2 archive reopens without migrating twice", async () => {
    const dir = tempArchiveDir();
    const first = await openTempStore({ dir });
    ingestOnce(first, [makeRow("RPNX-SECOND-OPEN body")], 100, "kiro");
    first.close();

    const second = await openTempStore({ dir });

    assert.equal(second.schemaVersion, 2);
    assert.equal(count(second, "SELECT count(*) AS c FROM turns WHERE source = ?", "kiro"), 1);
});

test("re-reads the manifest cursor inside the transaction and skips a delta another sync already took", async () => {
    const store = await openTempStore();

    const first = store.ingest({
        transcriptKey: "session-a",
        sessionId: "session-a",
        source: "claude-code",
        priorCursor:0,
        cursor: 100,
        headFingerprint: "fingerprint-a",
        rows: [makeRow("QLMT-FIRST-PASS body")],
    });
    assert.equal(first.skipped, false);
    assert.partialDeepStrictEqual(store.getManifestEntry("session-a"), { cursor: 100, headFingerprint: "fingerprint-a" });

    // A competing sync advances the cursor past our delta between our decision and our write.
    const raw = new DatabaseSync(store.databasePath);
    raw.exec("PRAGMA busy_timeout = 5000");
    raw.prepare("UPDATE manifest SET cursor = 500 WHERE transcript_key = ?").run("session-a");
    raw.close();

    const second = store.ingest({
        transcriptKey: "session-a",
        sessionId: "session-a",
        source: "claude-code",
        priorCursor:100,
        cursor: 300,
        headFingerprint: "fingerprint-a",
        rows: [makeRow("QLMT-STALE-PASS body")],
    });

    assert.equal(second.skipped, true);
    assert.equal(second.rowsAdded, 0);
    assert.equal(store.getManifestEntry("session-a")?.cursor, 500);
    assert.equal(count(store, "SELECT count(*) AS c FROM turns"), 1);
});

test("a full re-read after a head-fingerprint change resets the cursor rather than skipping", async () => {
    const store = await openTempStore();

    store.ingest({
        transcriptKey: "session-a",
        sessionId: "session-a",
        source: "claude-code",
        priorCursor:0,
        cursor: 900,
        headFingerprint: "fingerprint-a",
        rows: [makeRow("YBNC-BEFORE-REWRITE body")],
    });

    const rewritten = store.ingest({
        transcriptKey: "session-a",
        sessionId: "session-a",
        source: "claude-code",
        priorCursor:0,
        cursor: 120,
        headFingerprint: "fingerprint-b",
        rows: [makeRow("YBNC-AFTER-REWRITE body")],
    });

    assert.equal(rewritten.skipped, false);
    assert.partialDeepStrictEqual(store.getManifestEntry("session-a"), { cursor: 120, headFingerprint: "fingerprint-b" });
});

test("upserts a session row and looks its title up by id", async () => {
    const store = await openTempStore();

    store.upsertSession({
        sessionId: "session-a",
        projectPath: "/tmp/proj-a",
        title: "GHTP-SESSION-TITLE",
        firstPrompt: "the very first thing asked",
        mtime: 1_750_000_000_000,
        isSubagent: false,
        agentType: undefined,
        source: "claude-code",
    });
    store.upsertSession({
        sessionId: "session-a",
        projectPath: "/tmp/proj-a",
        title: "GHTP-SESSION-TITLE-RENAMED",
        firstPrompt: "the very first thing asked",
        mtime: 1_750_000_001_000,
        isSubagent: false,
        agentType: undefined,
        source: "claude-code",
    });
    store.upsertSession({
        sessionId: "session-sub",
        projectPath: "/tmp/proj-a",
        title: undefined,
        firstPrompt: "",
        mtime: 1_750_000_002_000,
        isSubagent: true,
        agentType: "ac:librarian",
        source: "kiro",
    });

    const found = store.lookupSessions(["session-a", "session-sub", "session-missing"]);

    assert.equal(found.size, 2);
    assert.equal(found.get("session-a")?.title, "GHTP-SESSION-TITLE-RENAMED");
    assert.equal(found.get("session-a")?.source, "claude-code");
    assert.equal(found.get("session-sub")?.source, "kiro");
    assert.equal(found.get("session-sub")?.title, undefined);
    assert.equal(found.get("session-sub")?.isSubagent, true);
    assert.equal(found.get("session-sub")?.agentType, "ac:librarian");
    assert.equal(count(store, "SELECT count(*) AS c FROM sessions"), 2);
});

test("quarantines a raw line once per source, redacted", async () => {
    const store = await openTempStore();
    const token = "ghp_zyxwvutsrqponmlkjihgfedcba9876543210";

    const entry = {
        sessionId: "session-a",
        projectPath: "/tmp/proj-a",
        sourcePath: "/tmp/proj-a/session-a.jsonl",
        raw: `{"type":"user","body":"${token}"`,
    };
    const first = store.ingest({
        transcriptKey: "session-a",
        sessionId: "session-a",
        source: "claude-code",
        priorCursor:0,
        cursor: 100,
        headFingerprint: "fingerprint-a",
        rows: [],
        quarantined: [entry],
    });
    const second = store.ingest({
        transcriptKey: "session-a",
        sessionId: "session-a",
        source: "claude-code",
        priorCursor:0,
        cursor: 200,
        headFingerprint: "fingerprint-a",
        rows: [],
        quarantined: [entry],
    });

    assert.equal(first.quarantined, 1);
    assert.equal(second.quarantined, 0);

    const stored = String(firstRow(store.select({ sql: "SELECT raw FROM quarantine", params: [] }))["raw"]);
    assert.ok(!stored.includes(token), "a quarantined raw line must be redacted like any other body");
});

test("a competing writer surfaces as a degraded result rather than a thrown failure", async () => {
    const dir = tempArchiveDir();
    const store = await openTempStore({ dir, busyTimeoutMs: 50 });

    const blocker = new DatabaseSync(store.databasePath);
    blocker.exec("PRAGMA busy_timeout = 50");
    blocker.exec("BEGIN IMMEDIATE");
    blocker
        .prepare(
            "INSERT INTO manifest(transcript_key, session_id, cursor, head_fingerprint, updated_at) "
            + "VALUES (?, ?, ?, ?, ?)",
        )
        .run("other", "other", 1, "fingerprint-z", 1);

    const result = ingestOnce(store, [makeRow("XKDW-BLOCKED body")]);

    blocker.exec("ROLLBACK");
    blocker.close();

    assert.equal(result.busy, true);
    assert.equal(result.rowsAdded, 0);
    assert.equal(count(store, "SELECT count(*) AS c FROM turns"), 0);
});

test("the handle opens the database once and hands the same store to concurrent callers", async () => {
    const handle = createHistoryStoreHandle({ dir: tempArchiveDir() });

    const [first, second] = await Promise.all([handle.ensureOpen(), handle.ensureOpen()]);
    assert.equal(first, second);

    await handle.close();
});

test("the handle retries a rejected open instead of caching the rejection", async () => {
    const dir = tempArchiveDir();
    writeFileSync(dir, "a regular file standing where the archive directory belongs", "utf8");
    const handle = createHistoryStoreHandle({ dir });

    await assert.rejects(handle.ensureOpen(), /EEXIST/);

    // One transient open failure must not disable the tool for the rest of the process. The memoised
    // promise is the lock, so a REJECTED one has to be cleared: kept, it is handed to every later
    // caller and the search stays broken until the MCP server restarts.
    unlinkSync(dir);
    const store = await handle.ensureOpen();
    assert.equal(store.writable, true);
    assert.equal(count(store, "SELECT count(*) AS c FROM turns"), 0);

    await handle.close();
});

// ---------------------------------------------------------------------------
// Transaction and connection lifetime edges. Each error code below was measured on node v22.17.1
// rather than assumed, because the whole failure mode is one error replacing another.
// ---------------------------------------------------------------------------

test("a COMMIT that fails under contention leaves the connection usable for the next ingest", async () => {
    const store = await openTempStore({ busyTimeoutMs: 50 });

    // Rollback-journal mode is the shape where the COMMIT ITSELF can fail: the writer holds RESERVED
    // through its inserts and needs EXCLUSIVE to commit, which a reader's SHARED lock denies.
    // Measured: `database is locked`, errcode 5, and sqlite leaves the transaction OPEN. So clearing
    // the in-transaction flag BEFORE the COMMIT exec skips the rollback, sqlite stays inside a
    // transaction nothing will close, and every later call throws `cannot start a transaction within
    // a transaction`, errcode 1, which `isBusyError` correctly refuses to read as contention.
    store.select({ sql: "PRAGMA journal_mode = delete", params: [] });

    const reader = new DatabaseSync(store.databasePath);
    reader.exec("PRAGMA busy_timeout = 50");
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) AS c FROM turns").get();

    const blocked = ingestOnce(store, [makeRow("PTQN-COMMIT-BLOCKED body")]);
    assert.equal(blocked.busy, true);

    reader.exec("ROLLBACK");
    reader.close();

    const recovered = ingestOnce(store, [makeRow("PTQN-AFTER-FAILED-COMMIT body")]);

    assert.equal(recovered.busy, false);
    assert.equal(recovered.rowsAdded, 1);
    // Exactly one row: the blocked attempt's row was rolled back rather than left half-committed.
    assert.equal(count(store, "SELECT count(*) AS c FROM turns"), 1);
});

test("an ingest that dies of a full database surfaces that error rather than a rollback error", async () => {
    const store = await openTempStore();

    // `max_page_count` just above the current size is a deterministic disk-full: measured, the write
    // throws `database or disk is full`, errcode 13, and sqlite has ALREADY rolled the transaction
    // back, so the explicit ROLLBACK that follows throws `cannot rollback - no transaction is
    // active`, errcode 1. Untolerated, that second error replaces the first one on its way out and
    // the caller is told the rollback failed instead of that the disk is full.
    const pages = Number(firstRow(store.select({ sql: "PRAGMA page_count", params: [] }))["page_count"]);
    store.select({ sql: `PRAGMA max_page_count = ${pages + 2}`, params: [] });

    const oversized = Array.from(
        { length: 200 },
        (_unused, index) => makeRow(`SDFL-DISK-FULL-${index} ${"x".repeat(4096)}`),
    );

    assert.throws(
        () => ingestOnce(store, oversized),
        (error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            assert.ok(message.includes("disk is full"), `the original failure must survive: ${message}`);

            return true;
        },
    );

    // And the store is still usable once the ceiling is lifted, rather than stuck in a transaction.
    store.select({ sql: "PRAGMA max_page_count = 1073741823", params: [] });
    const recovered = ingestOnce(store, [makeRow("SDFL-AFTER-FULL body")]);

    assert.equal(recovered.rowsAdded, 1);
});

test("the busy timeout is in force before the journal-mode conversion", async () => {
    const dir = tempArchiveDir();
    mkdirSync(dir, { recursive: true });
    const databasePath = join(dir, "history.db");

    // A fresh archive file still in sqlite's default `delete` journal mode with a reader holding
    // SHARED on it: the first open on a machine, racing a second `ac` process. Measured, the WAL
    // conversion DOES call the busy handler for this shape, failing in 0 ms under sqlite's default
    // timeout of 0 and waiting 329 ms when a 300 ms timeout was set first. The wait is the only
    // observable difference, since both orders end in the same error here.
    const holder = new DatabaseSync(databasePath);
    holder.exec("CREATE TABLE probe(id INTEGER PRIMARY KEY)");
    holder.exec("BEGIN");
    holder.prepare("SELECT count(*) AS c FROM probe").get();

    const startedAt = Date.now();
    await assert.rejects(openHistoryStore({ dir, busyTimeoutMs: 300 }), /database is locked/);
    const elapsed = Date.now() - startedAt;

    holder.exec("ROLLBACK");
    holder.close();

    assert.ok(elapsed >= 200, `the conversion must wait out the busy timeout, waited ${elapsed} ms`);
});

// The dotless-i expansion, proven behaviourally rather than by string shape. `toMatchExpression`
// leaves ç, ş, ğ, ö and ü alone because the tokenizer folds them at match time, so two spellings of
// the same word produce DIFFERENT expressions that must nonetheless select the same rows. Only a
// real FTS5 index can show that, which is why these live here and not in `history-query.test.ts`.

/** Rows matched by one raw pattern, against a throwaway in-memory index seeded with `bodies`. */
function matchCount(bodies: readonly string[], pattern: string): number {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE VIRTUAL TABLE turns_fts USING fts5(body, tokenize='unicode61')");
    const insert = db.prepare("INSERT INTO turns_fts(body) VALUES (?)");
    for (const body of bodies) {
        insert.run(body);
    }

    const row = db
        .prepare("SELECT count(*) AS c FROM turns_fts WHERE turns_fts MATCH ?")
        .get(toMatchExpression(pattern, { prefix: true }));
    db.close();

    return Number(row?.["c"]);
}

test("every spelling of a dotless-i word selects every other spelling", () => {
    // The four ways this word is actually typed: correct Turkish, bare ASCII, and the two mixed
    // forms that come from a keyboard that has ç and ş but no ı.
    const bodies = ["çalışıyor", "calisiyor", "çalisiyor", "calışıyor"];

    for (const spelling of bodies) {
        assert.equal(
            matchCount(bodies, spelling),
            bodies.length,
            `"${spelling}" should reach all ${bodies.length} spellings`,
        );
    }
});

test("the ASCII spelling reaches the correct Turkish one, which is the case that was broken", () => {
    // Before the expansion this returned 0: `ı` is a distinct token, so `bilgi` could not reach
    // `bılgı` and a Turkish user typing ASCII lost the majority of their own history.
    assert.equal(matchCount(["bılgı"], "bilgi"), 1);
    assert.equal(matchCount(["bilgi"], "bılgı"), 1);
});

test("the expansion does not widen a word that carries no i", () => {
    // `gozden`/`gözden` was already handled by the tokenizer and must be untouched, and an
    // unrelated word must not start matching just because the OR group grew.
    assert.equal(matchCount(["gözden geçirildi"], "gozden"), 1);
    assert.equal(matchCount(["frankenphp"], "gozden"), 0);
});

test("the expansion does not make an unrelated English word match", () => {
    // `migration` fans out to two terms, one of which is the nonsense `mıgration`. That variant
    // must find nothing rather than colliding with a real word.
    assert.equal(matchCount(["migration"], "migration"), 1);
    assert.equal(matchCount(["mutation"], "migration"), 0);
    assert.equal(matchCount(["mıgration"], "migration"), 1);
});

test("a multi-token pattern whose tokens expand is still a legal FTS5 expression", () => {
    // The regression this exists for: tokens used to join with a bare space, relying on FTS5's
    // implicit AND. That AND is defined between adjacent PHRASES only, so once a token became a
    // parenthesised OR group the next token was a syntax error, and `fts5: syntax error near
    // ""pattern""` came back for the very ordinary query `search-history pattern`. Every string
    // assertion in history-query.test.ts passed throughout, because none of them reaches sqlite.
    assert.equal(matchCount(["search-history pattern=alpha"], "search-history pattern"), 1);
});

test("multi-token AND still excludes a row holding only one of the tokens", () => {
    // The explicit AND must not silently widen into an OR: a row missing the second token stays out.
    const bodies = ["migration bilgi", "migration only", "bilgi only"];

    assert.equal(matchCount(bodies, "migration bilgi"), 1);
});

test("both spellings of a multi-token Turkish query select the same row", () => {
    assert.equal(matchCount(["çalışıyor bilgi"], "calisiyor bilgi"), 1);
    assert.equal(matchCount(["calisiyor bılgı"], "çalışıyor bilgi"), 1);
});

/** One value per filter the search modes accept, so the plan test below can try every subset. */
const PLAN_FILTER_VALUES: Required<HistoryQueryFilters> = {
    path: "proj",
    since: 1_750_000_000_000,
    until: 1_760_000_000_000,
    role: "assistant",
    kind: "tool_use",
    includeSubagents: false,
    agentType: "ac:oracle",
    source: "opencode",
    hiddenProjects: ["/tmp/a", "/tmp/b"],
};

/** Every subset of {@link PLAN_FILTER_VALUES}, the empty one included: 512 filter sets. */
function everyFilterSubset(): HistoryQueryFilters[] {
    const keys = Object.keys(PLAN_FILTER_VALUES) as (keyof HistoryQueryFilters)[];
    const subsets: HistoryQueryFilters[] = [];

    for (let mask = 0; mask < 1 << keys.length; mask += 1) {
        const picked = keys.filter((_, bit) => (mask & (1 << bit)) !== 0);
        subsets.push(Object.fromEntries(picked.map((key) => [key, PLAN_FILTER_VALUES[key]])));
    }

    return subsets;
}

test("content and sessions search start their plan at the FTS table for every filter combination", async () => {
    // With a plain JOIN, `kind` plus `since` or `until` let the planner put the `turns_kind_ts` index
    // outside FTS and re-run MATCH once per outer row: minutes to hours on a real archive, with the
    // MCP server's event loop blocked throughout. No `sqlite_stat1` is ever written, so an empty
    // archive plans exactly as a full one does.
    const store = await openTempStore();
    const match = toMatchExpression("alpha", { prefix: true });

    for (const build of [buildContentQuery, buildSessionsQuery]) {
        for (const filters of everyFilterSubset()) {
            const statement = build({ match, filters, limit: 20, offset: 0 });
            const plan = store.select({
                sql: `EXPLAIN QUERY PLAN ${statement.sql}`,
                params: statement.params,
            });
            const firstLoop = plan
                .map((row) => String(row["detail"]))
                .find((detail) => /^(SCAN|SEARCH) /.test(detail));

            assert.match(firstLoop ?? "", /^SCAN turns_fts /, `${build.name} ${JSON.stringify(filters)}`);
        }
    }
});

test("a source-filtered search reaches turns through an index, never a full table scan", async () => {
    // content and sessions keep FTS as the outer loop and reach `turns` by rowid. count may instead
    // drive from `turns_source_ts`, the same shape it already takes from `turns_kind_ts` for `kind`;
    // what this pins is that no shape falls back to scanning the whole `turns` table.
    const store = await openTempStore();
    const match = toMatchExpression("alpha", { prefix: true });
    const filters: HistoryQueryFilters = { source: "kiro" };

    const statements = [
        buildContentQuery({ match, filters, limit: 20, offset: 0 }),
        buildSessionsQuery({ match, filters, limit: 20, offset: 0 }),
        buildCountQuery({ match, filters }),
    ];
    for (const statement of statements) {
        const details = store
            .select({ sql: `EXPLAIN QUERY PLAN ${statement.sql}`, params: statement.params })
            .map((row) => String(row["detail"]));

        assert.ok(
            details.some((detail) => /^SEARCH t USING (INTEGER PRIMARY KEY|INDEX)/.test(detail)),
            `expected an indexed lookup on turns: ${details.join(" / ")}`,
        );
        assert.ok(
            !details.some((detail) => /^SCAN t\b/.test(detail)),
            `expected no full scan of turns: ${details.join(" / ")}`,
        );
    }
});

const DAY_MS = 86_400_000;

/** One row of each kind and age, bodies named after both so a search says which ones are left. */
function agedRows(now: number): DistillRow[] {
    return [5, 40, 200].flatMap((days) => [
        makeRow(`QVTOOL${days} call`, { kind: "tool_use", role: "assistant", ts: now - days * DAY_MS }),
        makeRow(`QVREPLY${days} text`, { role: "assistant", ts: now - days * DAY_MS }),
        makeRow(`QVPROMPT${days} text`, { ts: now - days * DAY_MS }),
    ]);
}

function indexed(store: HistoryStore, word: string): number {
    return count(store, "SELECT count(*) AS c FROM turns_fts WHERE turns_fts MATCH ?", `"${word}"*`);
}

test("prune deletes each kind past its own age, from the table and from the index", async () => {
    const dir = tempArchiveDir();
    const now = Date.now();
    ingestOnce(await openTempStore({ dir }), agedRows(now));

    const store = await openTempStore({ dir, retention: { tools: 30, replies: 60, all: 90 } });
    assert.deepEqual(store.prune(), { removed: 4, finished: true });

    const left = store.select({ sql: "SELECT body FROM turns ORDER BY id", params: [] }).map((row) => row["body"]);
    assert.deepEqual(left, ["QVTOOL5 call", "QVREPLY5 text", "QVPROMPT5 text", "QVREPLY40 text", "QVPROMPT40 text"]);
    assert.equal(indexed(store, "QVTOOL"), 1);
    assert.equal(indexed(store, "QVREPLY"), 2);
    // Raises when the index and the table disagree.
    const db = new DatabaseSync(store.databasePath);
    db.exec("INSERT INTO turns_fts(turns_fts, rank) VALUES ('integrity-check', 1)");
    db.close();
});

test("prune runs once per interval and goes on after a pass that ran out of time", async () => {
    const dir = tempArchiveDir();
    const now = Date.now();
    ingestOnce(await openTempStore({ dir }), agedRows(now));
    const store = await openTempStore({ dir, retention: { tools: 30, replies: 0, all: 0 } });

    assert.deepEqual(store.prune({ maxMillis: 0, minIntervalMillis: DAY_MS }), { removed: 0, finished: false });
    assert.deepEqual(store.prune({ minIntervalMillis: DAY_MS }), { removed: 2, finished: true });

    ingestOnce(await openTempStore({ dir }), [makeRow("QVLATE", { kind: "tool_use", ts: now - 40 * DAY_MS })], 200);
    assert.equal(store.prune({ minIntervalMillis: DAY_MS }).removed, 0);
    assert.equal(store.prune({ minIntervalMillis: DAY_MS, now: now + 2 * DAY_MS }).removed, 1);
});

test("an expired turn read again from its transcript does not come back", async () => {
    const store = await openTempStore({ retention: { tools: 30, replies: 60, all: 90 } });

    const result = ingestOnce(store, agedRows(Date.now()));

    assert.equal(result.rowsAdded, 5);
    assert.equal(result.rowsIgnored, 4);
});

test("compact drops the skill texts an older build indexed and shrinks the file", async () => {
    const store = await openTempStore();
    const text = "Base directory for this skill: /skills/x\n\n" + "QVSKILL rule ".repeat(2000);
    const bodies = [
        text,
        `<command-message>x</command-message>\n<command-name>x</command-name>\n<skill-format>true</skill-format>\n${text}`,
        `why does it say "${text.slice(0, 60)}"?`,
        "<command-message>x</command-message>\n<command-name>/x</command-name>",
    ];
    ingestOnce(store, Array.from({ length: 50 }, () => bodies.map((body) => makeRow(body))).flat());
    const before = Number(firstRow(store.select({ sql: "PRAGMA page_count", params: [] }))["page_count"]);

    ingestOnce(store, [makeRow(`${text}\n\nWhy does this fail?`)], 300);

    assert.deepEqual(store.compact(), { removed: 100, shrunk: true });

    assert.equal(count(store, "SELECT count(*) AS c FROM turns"), 101);
    assert.equal(indexed(store, "fail"), 1);
    assert.ok(Number(firstRow(store.select({ sql: "PRAGMA page_count", params: [] }))["page_count"]) < before / 4);
});

test("prune gives up quickly while another process writes, and restores its own lock wait", async () => {
    const dir = tempArchiveDir();
    ingestOnce(await openTempStore({ dir }), agedRows(Date.now()));
    const store = await openTempStore({ dir, retention: { tools: 30, replies: 0, all: 0 } });
    const idle = await openTempStore({ dir, retention: { tools: 0, replies: 0, all: 0 } });
    const blocker = new DatabaseSync(store.databasePath);
    blocker.exec("BEGIN IMMEDIATE");

    const startedAt = Date.now();
    assert.deepEqual(store.prune({ maxMillis: 1000 }), { removed: 0, finished: false });
    assert.deepEqual(idle.prune({ maxMillis: 1000 }), { removed: 0, finished: false }, "the stamp meets the lock too");
    assert.ok(Date.now() - startedAt < 1500);
    assert.equal(firstRow(store.select({ sql: "PRAGMA busy_timeout", params: [] }))["timeout"], 5000);

    blocker.exec("ROLLBACK");
    blocker.close();
    assert.equal(store.prune({ maxMillis: 1000 }).removed, 2);
});

test("prune keeps the index whole for a body that holds a NUL", async () => {
    const store = await openTempStore({ retention: { tools: 0, replies: 0, all: 90 } });
    ingestOnce(store, [makeRow("QVNUL head\u0000QVTAIL tail", { ts: Date.now() - 80 * DAY_MS })]);

    assert.equal(store.prune({ now: Date.now() + 20 * DAY_MS }).removed, 1);

    assert.equal(indexed(store, "QVTAIL"), 0);
    const db = new DatabaseSync(store.databasePath);
    db.exec("INSERT INTO turns_fts(turns_fts, rank) VALUES ('integrity-check', 1)");
    db.close();
});
