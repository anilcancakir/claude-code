import { after, test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveOpencodeDatabasePath, syncOpencode } from "./history-opencode.ts";
import { buildContentQuery, toMatchExpression } from "./history-query.ts";
import { openHistoryStore } from "./history-store.ts";
import type { HistoryResultRow, HistoryStore } from "./history-store.ts";

// Runs under `node --experimental-strip-types --test` only: bun cannot load `node:sqlite`.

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

interface Fixture {
    readonly env: Record<string, string>;
    readonly source: DatabaseSync;
    readonly store: HistoryStore;
}

/** A temp XDG data home holding an opencode database with the two tables the sync reads. */
async function createFixture(): Promise<Fixture> {
    const root = mkdtempSync(join(tmpdir(), "ac-opencode-"));
    roots.push(root);
    const env = { XDG_DATA_HOME: join(root, "data") };

    const databasePath = resolveOpencodeDatabasePath({ env });
    mkdirSync(join(root, "data", "opencode"), { recursive: true });
    const source = new DatabaseSync(databasePath);
    source.exec(`
        CREATE TABLE session_v2 (
            id TEXT PRIMARY KEY, directory TEXT NOT NULL, title TEXT, parent_id TEXT, agent TEXT,
            time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL
        );
        CREATE TABLE session_message (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
            time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
        );
    `);

    const store = await openHistoryStore({ dir: join(root, "archive") });
    stores.push(store);

    return { env, source, store };
}

function insertSession(
    source: DatabaseSync,
    id: string,
    parentId: string | null,
    agent: string,
    timeCreated: number,
): void {
    source
        .prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(id, "/tmp/proj-oc", `title of ${id}`, parentId, agent, timeCreated, timeCreated + 1000);
}

function insertMessage(
    source: DatabaseSync,
    sessionId: string,
    seq: number,
    type: string,
    data: unknown,
): void {
    const raw = typeof data === "string" ? data : JSON.stringify(data);

    source
        .prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(`msg_${sessionId}_${seq}`, sessionId, type, seq, 5000 + seq, 5000 + seq, raw);
}

function seedConversation(source: DatabaseSync): void {
    insertSession(source, "ses_main", null, "build", 1000);
    insertSession(source, "ses_sub", "ses_main", "ac-explore", 1500);

    insertMessage(source, "ses_main", 1, "user", { text: "hello opencode world" });
    insertMessage(source, "ses_main", 2, "assistant", {
        content: [
            { type: "reasoning", text: "private thoughts" },
            { type: "text", text: "zebrafish answer" },
            { type: "tool", name: "read", state: { status: "completed", input: { path: "a.ts" } } },
            {
                type: "tool",
                name: "bash",
                state: { status: "error", input: { command: "ls" }, error: { message: "boom failed" } },
            },
            { type: "hologram", text: "unknown part" },
        ],
    });
    insertMessage(source, "ses_main", 3, "idle", {});
    insertMessage(source, "ses_main", 4, "user", "{not json");

    insertMessage(source, "ses_sub", 1, "user", { text: "explore this" });
    insertMessage(source, "ses_sub", 2, "assistant", { content: [{ type: "text", text: "sub finding" }] });
}

function rows(store: HistoryStore, sql: string): readonly HistoryResultRow[] {
    return store.select({ sql, params: [] });
}

test("resolveOpencodeDatabasePath honours XDG_DATA_HOME and falls back to ~/.local/share", () => {
    assert.equal(
        resolveOpencodeDatabasePath({ env: { XDG_DATA_HOME: "/tmp/xdg" }, home: "/tmp/home" }),
        join("/tmp/xdg", "opencode", "opencode.db"),
    );
    assert.equal(
        resolveOpencodeDatabasePath({ env: {}, home: "/tmp/home" }),
        join("/tmp/home", ".local", "share", "opencode", "opencode.db"),
    );
});

test("a missing opencode database yields an empty report", async () => {
    const root = mkdtempSync(join(tmpdir(), "ac-opencode-"));
    roots.push(root);
    const store = await openHistoryStore({ dir: join(root, "archive") });
    stores.push(store);

    const report = await syncOpencode({ store, env: { XDG_DATA_HOME: join(root, "absent") } });

    assert.equal(report.filesScanned, 0);
    assert.equal(report.rowsAdded, 0);
    assert.equal(report.changed, false);
});

test("ingests main and subagent sessions, then only the messages added afterwards", async () => {
    const { env, source, store } = await createFixture();
    seedConversation(source);

    // 1. First pass: both sessions, every indexable part, one quarantined line, two skipped parts.
    const first = await syncOpencode({ store, env });

    assert.equal(first.filesScanned, 2);
    assert.equal(first.rowsAdded, 7);
    assert.equal(first.quarantined, 1);
    assert.equal(first.skipped, 2);
    assert.equal(first.changed, true);

    const turns = rows(
        store,
        "SELECT uuid, session_id, role, kind, is_sub, agent_type, source, body FROM turns ORDER BY id",
    );
    assert.deepEqual(
        turns.map((turn) => [turn["uuid"], turn["role"], turn["kind"]]),
        [
            ["opencode:msg_ses_main_1:prose", "user", "prose"],
            ["opencode:msg_ses_main_2:prose:1", "assistant", "prose"],
            ["opencode:msg_ses_main_2:tool_use:2", "assistant", "tool_use"],
            ["opencode:msg_ses_main_2:tool_use:3", "assistant", "tool_use"],
            ["opencode:msg_ses_main_2:tool_error:3", "user", "tool_error"],
            ["opencode:msg_ses_sub_1:prose", "user", "prose"],
            ["opencode:msg_ses_sub_2:prose:0", "assistant", "prose"],
        ],
    );
    assert.equal(turns[2]?.["body"], "read path=a.ts");
    assert.equal(turns[3]?.["body"], "bash command=ls");
    assert.equal(turns[4]?.["body"], "boom failed");

    // 2. Everything is stamped opencode, and the subagent's turns read under the root session id.
    assert.ok(turns.every((turn) => turn["source"] === "opencode"));
    assert.ok(turns.every((turn) => turn["session_id"] === "ses_main"));
    assert.deepEqual(turns.slice(0, 5).map((turn) => [turn["is_sub"], turn["agent_type"]]), Array(5).fill([0, null]));
    assert.deepEqual(
        turns.slice(5).map((turn) => [turn["is_sub"], turn["agent_type"]]),
        Array(2).fill([1, "ac-explore"]),
    );

    // 3. Only the main session has a record, carrying its title and first prompt.
    const sessions = rows(store, "SELECT session_id, title, first_prompt, mtime, is_sub, source FROM sessions");
    assert.equal(sessions.length, 1);
    assert.deepEqual(
        { ...sessions[0] },
        {
            session_id: "ses_main",
            title: "title of ses_main",
            first_prompt: "hello opencode world",
            mtime: 2000,
            is_sub: 0,
            source: "opencode",
        },
    );

    const quarantine = rows(store, "SELECT source_path, raw FROM quarantine");
    assert.deepEqual(
        quarantine.map((entry) => ({ ...entry })),
        [{ source_path: "opencode:ses_main", raw: "{not json" }],
    );

    const manifest = rows(
        store,
        "SELECT transcript_key, cursor, head_fingerprint FROM manifest ORDER BY transcript_key",
    );
    assert.deepEqual(
        manifest.map((entry) => ({ ...entry })),
        [
            { transcript_key: "opencode:ses_main", cursor: 4, head_fingerprint: "1000" },
            { transcript_key: "opencode:ses_sub", cursor: 2, head_fingerprint: "1500" },
        ],
    );

    // 4. The archive finds the text through the source filter, and an unrelated source finds nothing.
    const search = (filters: { source: "opencode" | "kiro" }): readonly HistoryResultRow[] =>
        store.select(buildContentQuery({
            match: toMatchExpression("zebrafish", { prefix: false }),
            filters,
            limit: 5,
            offset: 0,
        }));
    assert.equal(search({ source: "opencode" }).length, 1);
    assert.equal(search({ source: "kiro" }).length, 0);

    // 5. An unchanged database is a no-op, and one new message ingests exactly that message.
    const idle = await syncOpencode({ store, env });
    assert.equal(idle.rowsAdded, 0);
    assert.equal(idle.changed, false);

    insertMessage(source, "ses_main", 5, "user", { text: "second prompt" });
    const second = await syncOpencode({ store, env });

    assert.equal(second.rowsAdded, 1);
    assert.equal(second.filesScanned, 2);
    const firstPrompt = rows(store, "SELECT first_prompt FROM sessions")[0]?.["first_prompt"];
    assert.equal(firstPrompt, "hello opencode world");
    assert.equal(rows(store, "SELECT count(*) AS c FROM turns")[0]?.["c"], 8);
});

test("a session's first message at seq 0 is archived, even when it is the only one", async () => {
    const { env, source, store } = await createFixture();
    insertSession(source, "ses_zero", null, "ac-main", 1000);
    insertMessage(source, "ses_zero", 0, "user", { text: "opening prompt at seq zero" });

    const report = await syncOpencode({ store, env });

    assert.equal(report.rowsAdded, 1);
    assert.equal(rows(store, "SELECT uuid FROM turns")[0]?.["uuid"], "opencode:msg_ses_zero_0:prose");
    assert.equal(rows(store, "SELECT cursor FROM manifest")[0]?.["cursor"], 0);
    assert.equal((await syncOpencode({ store, env })).rowsAdded, 0);
});

test("an assistant answer still streaming waits for the next pass, and the search tool is never indexed", async () => {
    const { env, source, store } = await createFixture();
    insertSession(source, "ses_live", null, "ac-main", 1000);
    insertMessage(source, "ses_live", 1, "user", { text: "first question" });
    insertMessage(source, "ses_live", 2, "assistant", {
        content: [
            { type: "tool", name: "ac_search-history", state: { status: "completed", input: { pattern: "x" } } },
            { type: "text", text: "half written" },
        ],
    });
    insertMessage(source, "ses_live", 3, "user", { text: "queued question" });

    // 1. Seq 2 has no time.completed and was touched just now: stop before it.
    const now = 5002 + 60_000;
    const first = await syncOpencode({ store, env, now });

    assert.equal(first.rowsAdded, 1);
    assert.equal(rows(store, "SELECT cursor FROM manifest")[0]?.["cursor"], 1);

    // 2. Once opencode marks it completed, the full answer and what followed land together.
    source
        .prepare("UPDATE session_message SET data = ? WHERE seq = 2")
        .run(JSON.stringify({
            time: { completed: 5100 },
            content: [
                { type: "tool", name: "ac_search-history", state: { status: "completed", input: { pattern: "x" } } },
                { type: "text", text: "fully written" },
            ],
        }));
    const second = await syncOpencode({ store, env, now });

    assert.equal(second.rowsAdded, 2);
    assert.deepEqual(
        rows(store, "SELECT kind, body FROM turns ORDER BY id").map((turn) => [turn["kind"], turn["body"]]),
        [
            ["prose", "first question"],
            ["prose", "fully written"],
            ["prose", "queued question"],
        ],
    );
});
