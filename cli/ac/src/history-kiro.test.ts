import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kiroTranscriptFormat, resolveKiroSessionsRoot } from "./history-kiro.ts";
import { syncArchive } from "./history-sync.ts";
import type { DistillRow } from "./history-distill.ts";
import type { HistoryManifestEntry } from "./history-cursor.ts";
import type {
    HistoryIngestRequest,
    HistoryIngestResult,
    HistorySessionRecord,
    HistoryStore,
} from "./history-store.ts";

const roots: string[] = [];

afterEach(() => {
    while (roots.length > 0) {
        const root = roots.pop();
        if (root !== undefined) {
            rmSync(root, { force: true, recursive: true });
        }
    }
});

interface FakeStore {
    readonly store: HistoryStore;
    readonly rows: DistillRow[];
    readonly sessions: Map<string, HistorySessionRecord>;
    readonly ingestCalls: HistoryIngestRequest[];
    readonly manifest: Map<string, HistoryManifestEntry>;
}

/** An in-memory `HistoryStore` that deduplicates rows on `id` the way `INSERT OR IGNORE` does. */
function createFakeStore(): FakeStore {
    const rows: DistillRow[] = [];
    const sessions = new Map<string, HistorySessionRecord>();
    const ingestCalls: HistoryIngestRequest[] = [];
    const manifest = new Map<string, HistoryManifestEntry>();
    const seen = new Set<string>();

    const store: HistoryStore = {
        databasePath: ":memory:",
        schemaVersion: 1,
        writable: true,
        getManifestEntry: (key: string): HistoryManifestEntry | undefined => manifest.get(key),
        forgetTranscript: (key: string): void => {
            manifest.delete(key);
        },
        ingest(request: HistoryIngestRequest): HistoryIngestResult {
            ingestCalls.push(request);
            let rowsAdded = 0;
            for (const row of request.rows) {
                if (!seen.has(row.id)) {
                    seen.add(row.id);
                    rows.push(row);
                    rowsAdded += 1;
                }
            }
            if (request.session !== undefined) {
                sessions.set(request.session.sessionId, request.session);
            }
            manifest.set(request.transcriptKey, {
                cursor: request.cursor,
                headFingerprint: request.headFingerprint,
            });
            return {
                rowsAdded,
                rowsIgnored: request.rows.length - rowsAdded,
                quarantined: request.quarantined?.length ?? 0,
                redactions: {},
                skipped: false,
                busy: false,
            };
        },
        upsertSession(record: HistorySessionRecord): void {
            sessions.set(record.sessionId, record);
        },
        prune: () => ({ removed: 0, finished: true }),
        compact: () => ({ removed: 0, shrunk: true }),
        lookupSessions: (): Map<string, HistorySessionRecord> => new Map(),
        select: (): [] => [],
        close(): void {},
    };

    return {
        store,
        rows,
        sessions,
        ingestCalls,
        manifest,
    };
}

const SESSION_ID = "sess_00000000-0000-4000-8000-00000000k001";
const SUB_SESSION_ID = "11111111-0000-4000-8000-000000000001";

function line(id: string, payload: Record<string, unknown>): string {
    return JSON.stringify({
        id,
        timestamp: "2026-12-01T10:00:00.000Z",
        payload,
    });
}

/** A Kiro root holding one session with a sub-execution, plus a legacy `cli/` V2 transcript. */
function buildKiroRoot(): {
    readonly root: string;
    readonly messagesPath: string;
} {
    const root = mkdtempSync(join(tmpdir(), "ac-history-kiro-"));
    roots.push(root);

    const sessionDir = join(root, "0123456789abcdef", SESSION_ID);
    mkdirSync(join(sessionDir, "sub-executions"), { recursive: true });
    mkdirSync(join(root, "cli"), { recursive: true });

    writeFileSync(join(sessionDir, "session.json"), JSON.stringify({
        id: SESSION_ID,
        title: "Kiro fixture session",
        agentMode: "ac-main",
        workspacePaths: [
            "/private/tmp/kiro-project",
        ],
        rootPaths: [
            "/private/tmp/kiro-project",
        ],
        createdAt: "2026-12-01T10:00:00.000Z",
        lastModifiedAt: "2026-12-01T10:05:00.000Z",
    }));

    const messages = [
        line("ctl-1", { type: "session_metadata", key: "k", value: "v" }),
        line("steer-1", { type: "user", source: "steer", content: "[JOB NOTIFICATION] background job ended" }),
        line("user-1", { type: "user", content: "ZKIRO-PROMPT slugify the title" }),
        line("reason-1", { type: "assistant", operationType: "Reasoning", content: "thinking ZKIRO-HIDDEN" }),
        line("say-1", { type: "assistant", operationType: "Say", content: "ZKIRO-SAY I will slugify it" }),
        line("call-1", {
            type: "tool_call",
            toolCallId: "t1",
            toolName: "execute_bash",
            args: {
                command: "ls ZKIRO-ARG",
            },
        }),
        line("result-1", { type: "tool_result", toolCallId: "t1", content: "ZKIRO-FAIL exit 1", success: false }),
        line("result-2", { type: "tool_result", toolCallId: "t1", content: "fine", success: true }),
        line("sub-start", {
            type: "sub_agent_start",
            subSessionId: SUB_SESSION_ID,
            subAgentName: "ac-explore",
            prompt: "scan the repo",
        }),
        line("turn-end", { type: "turn_end", stopReason: "end" }),
        "{\"id\":\"torn\",\"payload\":{\"type\":\"user\"",
    ];
    const messagesPath = join(sessionDir, "messages.jsonl");
    writeFileSync(messagesPath, `${messages.join("\n")}\n`);

    const subagent = [
        line("sub-say-1", { type: "assistant", operationType: "Say", content: "ZKIRO-SUB found three files" }),
        line("sub-hook", { type: "ContextualHookInvoked", name: "hook" }),
    ];
    writeFileSync(join(sessionDir, "sub-executions", `${SUB_SESSION_ID}.jsonl`), `${subagent.join("\n")}\n`);

    writeFileSync(
        join(root, "cli", "legacy.jsonl"),
        `${line("legacy-1", { type: "user", content: "ZKIRO-LEGACY must not index" })}\n`,
    );

    return { root, messagesPath };
}

test("a Kiro sync indexes conversational lines, prefixes keys and ids, and skips the rest", async () => {
    const { root } = buildKiroRoot();
    const fake = createFakeStore();

    const report = await syncArchive({ root, store: fake.store, format: kiroTranscriptFormat });

    // 1. The legacy `cli/` file is not a transcript: two files scanned, never three.
    expect(report.filesScanned).toBe(2);
    expect(fake.rows.some((row) => row.body.includes("ZKIRO-LEGACY"))).toBe(false);

    // 2. Rows and kinds from the parent file, ids prefixed.
    const main = fake.rows.filter((row) => !row.isSubagent);
    expect(main.map((row) => [row.id, row.role, row.kind, row.body])).toEqual([
        ["kiro:user-1", "user", "prose", "ZKIRO-PROMPT slugify the title"],
        ["kiro:say-1", "assistant", "prose", "ZKIRO-SAY I will slugify it"],
        ["kiro:call-1", "assistant", "tool_use", "execute_bash command=ls ZKIRO-ARG"],
        ["kiro:result-1", "user", "tool_error", "ZKIRO-FAIL exit 1"],
    ]);
    for (const row of main) {
        expect(row.sessionId).toBe(SESSION_ID);
        expect(row.projectPath).toBe("/private/tmp/kiro-project");
        expect(row.ts).toBe(Date.parse("2026-12-01T10:00:00.000Z"));
    }

    // 3. Subagent rows sit on the parent session id, labelled from the parent's sub_agent_start.
    const sub = fake.rows.filter((row) => row.isSubagent);
    expect(sub.map((row) => [row.id, row.sessionId, row.agentType, row.body])).toEqual([
        ["kiro:sub-say-1", SESSION_ID, "ac-explore", "ZKIRO-SUB found three files"],
    ]);

    // 4. Steer, Reasoning and the successful tool_result are skipped; the torn line is quarantined.
    expect(report.skipped).toBe(3);
    expect(report.quarantined).toBe(1);
    expect(report.rowsAdded).toBe(5);

    // 5. Every request is a Kiro one, keyed with the prefix; only the main file writes a session.
    expect(fake.ingestCalls.map((call) => [call.transcriptKey, call.source, call.session === undefined]).sort())
        .toEqual([
            [`kiro:${join("0123456789abcdef", SESSION_ID, "messages.jsonl")}`, "kiro", false],
            [`kiro:${join("0123456789abcdef", SESSION_ID, "sub-executions", `${SUB_SESSION_ID}.jsonl`)}`, "kiro", true],
        ]);
    const session = fake.sessions.get(SESSION_ID);
    expect(session?.source).toBe("kiro");
    expect(session?.title).toBe("Kiro fixture session");
    expect(session?.projectPath).toBe("/private/tmp/kiro-project");
    expect(session?.firstPrompt).toBe("ZKIRO-PROMPT slugify the title");
    expect(session?.isSubagent).toBe(false);
});

test("a second Kiro pass after one appended line ingests only that line", async () => {
    const { root, messagesPath } = buildKiroRoot();
    const fake = createFakeStore();
    await syncArchive({ root, store: fake.store, format: kiroTranscriptFormat });

    appendFileSync(messagesPath, `${line("user-2", { type: "user", content: "ZKIRO-APPENDED next prompt" })}\n`);
    const callsBefore = fake.ingestCalls.length;

    const second = await syncArchive({ root, store: fake.store, format: kiroTranscriptFormat });

    expect(second.rowsAdded).toBe(1);
    expect(fake.ingestCalls.length).toBe(callsBefore + 1);
    expect(fake.ingestCalls.at(-1)?.rows.map((row) => row.id)).toEqual([
        "kiro:user-2",
    ]);
    expect(fake.sessions.get(SESSION_ID)?.firstPrompt).toBe("ZKIRO-PROMPT slugify the title");
});

test("resolveKiroSessionsRoot honours KIRO_HOME, else falls back to ~/.kiro", () => {
    expect(resolveKiroSessionsRoot({ env: { KIRO_HOME: "/opt/kiro" }, home: "/home/u" }))
        .toBe(join("/opt/kiro", "sessions"));
    expect(resolveKiroSessionsRoot({ env: {}, home: "/home/u" }))
        .toBe(join("/home/u", ".kiro", "sessions"));
});

test("the walk stays out of a session's snapshots of project files", async () => {
    const { root } = buildKiroRoot();
    const session = join(root, "0a1b", "sess_snapshot");
    mkdirSync(join(session, "snapshots", "src"), { recursive: true });
    writeFileSync(join(session, "snapshots", "src", "data.jsonl"), "{}\n");
    writeFileSync(join(session, "messages.jsonl"), "");
    const walked: string[] = [];

    await syncArchive({
        root,
        store: createFakeStore().store,
        format: {
            ...kiroTranscriptFormat,
            classify: (path: string): undefined => {
                walked.push(path);
            },
        },
    });

    expect(walked).toContain(join(session, "messages.jsonl"));
    expect(walked.filter((path) => path.includes("snapshots"))).toEqual([]);
});
