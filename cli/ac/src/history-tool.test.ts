import { expect, test } from "bun:test";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { HISTORY_TOOL_DEFINITION, runHistoryTool } from "./history-tool.ts";
import type { HistorySearchDeps } from "./history-search.ts";
import type { SqlStatement } from "./history-query.ts";
import type { HistorySyncReport } from "./history-sync.ts";
import type {
    HistoryIngestResult,
    HistoryResultRow,
    HistorySessionRecord,
    HistoryStore,
} from "./history-store.ts";

/**
 * Every assertion here runs against an injected fake store and a no-op sync, never against real
 * sqlite: `bun test` cannot load `node:sqlite` at all. `runHistoryTool`'s default,
 * store-opening path is reached only in production, when a caller supplies no
 * `overrides.store`; every test below supplies one, so that path is never exercised here.
 */

function readRow(overrides: Partial<Record<string, string | number | null>> = {}): HistoryResultRow {
    return {
        id: 1,
        uuid: "uuid-1",
        session_id: "sess-1",
        project_path: "/tmp/proj-a",
        ts: 1_750_000_000_000,
        role: "user",
        kind: "prose",
        is_sub: 0,
        agent_type: null,
        body: "ZRQPHX read body",
        ...overrides,
    };
}

interface FakeStoreOptions {
    readonly readRows?: readonly HistoryResultRow[];
    readonly readTotal?: number;
    readonly selectImpl?: (statement: SqlStatement) => readonly HistoryResultRow[];
}

/** A minimal `HistoryStore` stand-in, routing `select` by the shape of the statement it is handed. */
function createFakeStore(options: FakeStoreOptions = {}): HistoryStore {
    return {
        databasePath: ":fake:",
        schemaVersion: 1,
        writable: true,
        getManifestEntry: (): undefined => undefined,
        forgetTranscript: (): void => {},
        ingest: (): HistoryIngestResult => ({
            rowsAdded: 0,
            rowsIgnored: 0,
            quarantined: 0,
            redactions: {},
            skipped: false,
            busy: false,
        }),
        upsertSession: (): void => undefined,
        prune: () => ({ removed: 0, finished: true }),
        compact: () => ({ removed: 0, shrunk: true }),
        lookupSessions: (): Map<string, HistorySessionRecord> => new Map(),
        select: (statement: SqlStatement): readonly HistoryResultRow[] => {
            if (options.selectImpl) {
                return options.selectImpl(statement);
            }
            if (statement.sql.includes("AS total_turns")) {
                return [{ total_turns: options.readTotal ?? (options.readRows?.length ?? 0) }];
            }

            return options.readRows ?? [];
        },
        close: (): void => undefined,
    };
}

/** A no-op sync, so a test never performs real filesystem IO against the projects root. */
async function noopSync(): Promise<HistorySyncReport> {
    return {
        filesScanned: 0,
        filesVanished: 0,
        filesFailed: 0,
        rowsAdded: 0,
        quarantined: 0,
        skipped: 0,
        redactions: 0,
        elapsedMillis: 0,
        changed: false,
    };
}

function overridesWith(store: HistoryStore, extra: Partial<HistorySearchDeps> = {}): Partial<HistorySearchDeps> {
    return { store, sync: noopSync, ...extra };
}

function joinText(result: CallToolResult): string {
    return result.content.map((c) => (c as { text?: string }).text ?? "").join("");
}

async function expectInvalidParams(promise: Promise<CallToolResult>, fragment?: string): Promise<McpError> {
    try {
        await promise;
    } catch (error) {
        expect(error).toBeInstanceOf(McpError);
        const mcpError = error as McpError;
        expect(mcpError.code).toBe(ErrorCode.InvalidParams);
        if (fragment !== undefined) {
            expect(mcpError.message).toContain(fragment);
        }
        return mcpError;
    }

    throw new Error("expected an McpError(InvalidParams)");
}

const EXPECTED_PARAM_NAMES = [
    "pattern",
    "path",
    "output_mode",
    "head_limit",
    "offset",
    "-i",
    "since",
    "until",
    "role",
    "kind",
    "include_subagents",
    "agent_type",
    "session_id",
    "source",
];

test("the schema declares every parameter named in the description", () => {
    const schema = HISTORY_TOOL_DEFINITION.inputSchema as { properties: Record<string, unknown> };
    for (const name of EXPECTED_PARAM_NAMES) {
        expect(name in schema.properties).toBe(true);
    }
});

test("the source filter is an optional enum over the three hosts the archive indexes", () => {
    const schema = HISTORY_TOOL_DEFINITION.inputSchema as {
        properties: Record<string, { enum?: readonly string[] }>;
        required?: readonly string[];
    };

    expect(schema.properties["source"]?.enum).toEqual([
        "claude-code",
        "opencode",
        "kiro",
    ]);
    expect(schema.required ?? []).not.toContain("source");
});

test("the description names every host whose conversations the archive holds", () => {
    const description = HISTORY_TOOL_DEFINITION.description ?? "";

    expect(description).toContain("past Claude Code, opencode and Kiro conversations");
});

test("the description disambiguates the borrowed pattern name from a regex", () => {
    const description = HISTORY_TOOL_DEFINITION.description ?? "";
    expect(description).toContain("NOT a regular expression");
    expect(description).toContain("TOKENIZED FULL-TEXT");
});

// Both claims below replace measured-false ones. Against a real in-memory FTS5 table the
// `unicode61` tokenizer DROPS punctuation rather than matching it literally, so `C++` degrades to
// the bare prefix `c` (167,001 of the real archive's 188,255 turns) and `node.*sqlite` becomes an
// adjacency phrase over `node` and `sqlite`. And `ı` (U+0131) is the one Turkish letter it does not
// fold, under `remove_diacritics` 1 and 2 alike, so `calisiyor` returned 110 hits where `çalışıyor`
// returned 1,847. Step 11's own Must NOT makes this description the contract, hence the assertions.
test("the description states that punctuation is dropped rather than matched literally", () => {
    const description = HISTORY_TOOL_DEFINITION.description ?? "";

    expect(description).not.toContain("matched literally");
    expect(description).toContain("punctuation is DROPPED");
});

test("the description promises Turkish folding in both directions, which the expansion now delivers", () => {
    const description = HISTORY_TOOL_DEFINITION.description ?? "";

    // This assertion previously locked in the OPPOSITE claim, that `\u0131` does not fold. It was true
    // of the tokenizer alone and is false of the tool: `toMatchExpression` expands every token over
    // the dotted/dotless axis, proven against a real FTS5 index in `history-store.node-check.ts`.
    // A description that still warned the caller off `calisiyor` would send them typing around a
    // limit that no longer exists.
    expect(description).toContain("calisiyor` finds `\u00e7al\u0131\u015f\u0131yor");
    expect(description).not.toContain("does NOT find");
});

test("output_mode read with a session_id and no pattern validates and returns a window", async () => {
    const store = createFakeStore({ readRows: [readRow()], readTotal: 1 });

    const result = await runHistoryTool(
        { output_mode: "read", session_id: "sess-1" },
        overridesWith(store),
    );

    expect(result.isError).toBeUndefined();
    expect(joinText(result)).toContain("turns 1-1 of 1");
});

test("output_mode content with no pattern throws McpError InvalidParams", async () => {
    const store = createFakeStore();

    await expectInvalidParams(
        runHistoryTool({ output_mode: "content" }, overridesWith(store)),
        "pattern",
    );
});

test("output_mode read without session_id throws McpError InvalidParams", async () => {
    const store = createFakeStore();

    await expectInvalidParams(
        runHistoryTool({ output_mode: "read" }, overridesWith(store)),
        "session_id",
    );
});

test("an out-of-range head_limit throws McpError InvalidParams", async () => {
    const store = createFakeStore();

    await expectInvalidParams(
        runHistoryTool({ pattern: "ZRQPHX", head_limit: 0 }, overridesWith(store)),
        "head_limit",
    );
});

test("a non-object argument is rejected as InvalidParams rather than crashing", async () => {
    const store = createFakeStore();

    await expectInvalidParams(runHistoryTool(null, overridesWith(store)));
    await expectInvalidParams(runHistoryTool("not an object", overridesWith(store)));
});

test("a thrown McpError propagates unchanged rather than becoming an isError result", async () => {
    const store = createFakeStore();

    let thrown: unknown;
    try {
        await runHistoryTool({}, overridesWith(store));
    } catch (error) {
        thrown = error;
    }

    expect(thrown).toBeInstanceOf(McpError);
    expect((thrown as McpError).code).toBe(ErrorCode.InvalidParams);
});

test("a plain Error from execution becomes an isError result, not a thrown error", async () => {
    const store = createFakeStore({
        selectImpl: (): never => {
            throw new Error("archive is corrupt");
        },
    });

    const result = await runHistoryTool({ pattern: "ZRQPHX" }, overridesWith(store));

    expect(result.isError).toBe(true);
    expect(joinText(result)).toContain("archive is corrupt");
});
