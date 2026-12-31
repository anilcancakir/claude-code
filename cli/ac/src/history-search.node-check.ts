import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendToFixture, buildFixtureCorpus } from "./history-fixtures.ts";
import type { FixtureCorpus } from "./history-fixtures.ts";
import { openHistoryStore } from "./history-store.ts";
import type { HistoryStore } from "./history-store.ts";
import { runSearch } from "./history-search.ts";
import type { HistorySearchDeps } from "./history-search.ts";

/**
 * The composed sync-query-render path, against a real sqlite archive built from the Step 1 fixture.
 *
 * This suite runs under `node --experimental-strip-types --test`, never under `bun test`: bun 1.3.10
 * cannot resolve `node:sqlite` the moment the binding is used, which is why the filename ends in
 * `.node-check.ts`. Its counterpart `history-search.test.ts` proves the argument gate and the mode
 * dispatch against a fake store; what only this file can prove is that the four modes actually
 * execute against the real schema, that `sessions` mode renders a title resolved out of the
 * `sessions` table, and that a session id taken out of `content` output opens that same conversation
 * in `read` mode, which is the chain a caller actually walks.
 */

/** The title appended to the second project's session, so a title assertion has something to find. */
const FIXTURE_TITLE = "ZRQPHX-B-TITLE";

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

interface Harness {
    readonly corpus: FixtureCorpus;
    readonly deps: HistorySearchDeps;
}

let harness: Promise<Harness> | undefined;

/**
 * Builds the fixture corpus and a real archive beside it, once for the whole suite.
 *
 * Shared on purpose: every `runSearch` call syncs first, so the second and later tests exercise the
 * warm no-change pass over an already-ingested corpus rather than only the cold build.
 */
function setup(): Promise<Harness> {
    if (harness !== undefined) {
        return harness;
    }

    harness = (async (): Promise<Harness> => {
        const root = mkdtempSync(join(tmpdir(), "ac-history-search-"));
        roots.push(root);

        const projectsRoot = join(root, "projects");
        mkdirSync(projectsRoot, { recursive: true });
        const corpus = buildFixtureCorpus(projectsRoot);

        // The second project's file ends on a newline, so appending a `custom-title` record gives
        // that session a resolvable title without disturbing the main file's deliberately torn tail.
        appendToFixture(corpus.projectBSessionPath, [
            JSON.stringify({
                type: "custom-title",
                uuid: "00000000-0000-4000-8000-000000000302",
                sessionId: corpus.projectBSessionId,
                timestamp: "2026-08-01T00:00:00.000Z",
                customTitle: FIXTURE_TITLE,
            }),
        ]);

        const store = await openHistoryStore({
            dir: join(root, "archive"),
            busyTimeoutMs: 1000,
        });
        stores.push(store);

        return {
            corpus,
            deps: {
                store,
                projectsRoot,
                env: {}, // Not the developer's own AC_HISTORY_PRIVATE_PROJECTS.
            },
        };
    })();

    return harness;
}

test("content mode returns real hits from a freshly synced archive", async () => {
    const { corpus, deps } = await setup();

    const text = await runSearch({ pattern: "ZRQPHX" }, deps);

    assert.ok(text.length > 0);
    assert.match(text, /session:/);
    assert.ok(text.includes(corpus.mainSessionId) || text.includes(corpus.projectBSessionId));
});

test("no mode returns a turn of a hidden project, and the others stay", async () => {
    const { corpus, deps } = await setup();
    const hidden = { ...deps, hiddenProjects: ["/tmp/PROJ-b"] };

    for (const output_mode of ["content", "sessions", "projects", "count"]) {
        const text = await runSearch({ pattern: "ZRQPHX-PROJECT-B-PROSE", output_mode }, hidden);
        assert.match(text, /^(No matches|0 match)/m, `${output_mode}: ${text}`);
        assert.ok(!text.includes("/tmp/PROJ-b"), "the answer must not name the hidden project");
    }

    const read = await runSearch({ output_mode: "read", session_id: corpus.projectBSessionId }, hidden);
    assert.match(read, /^No turns found/m);

    const other = await runSearch({ pattern: "ZRQPHX", output_mode: "sessions" }, hidden);
    assert.ok(other.includes(corpus.mainSessionId));
    assert.ok(!other.includes(corpus.projectBSessionId));
});

test("a hidden project does not hide a folder that only starts with its name", async () => {
    const { corpus, deps } = await setup();

    const text = await runSearch(
        { pattern: "ZRQPHX-PROJECT-B-PROSE", output_mode: "sessions" },
        { ...deps, hiddenProjects: ["/tmp/proj", "/tmp/proj_b"] },
    );

    assert.ok(text.includes(corpus.projectBSessionId));
});

test("a session whose project is unknown is hidden along with the private ones", async () => {
    const { deps } = await setup();
    const sessionId = "00000000-0000-4000-8000-00000000d901";
    const folder = join(deps.projectsRoot ?? "", "-tmp-unknown");
    mkdirSync(folder);
    // The project is read from the first 64 KB of a transcript, so a longer opening line leaves it unknown.
    writeFileSync(join(folder, `${sessionId}.jsonl`), `${JSON.stringify({
        type: "user",
        uuid: "00000000-0000-4000-8000-00000000d902",
        sessionId,
        timestamp: "2026-08-01T00:00:00.000Z",
        message: { role: "user", content: `QVUNKNOWN ${"filler ".repeat(10_000)}` },
        cwd: "/tmp/proj-b",
    })}\n`);
    const read = (hiddenProjects: readonly string[]): Promise<string> => runSearch(
        { output_mode: "read", session_id: sessionId },
        { ...deps, hiddenProjects },
    );

    assert.match(await read([]), /QVUNKNOWN/);
    assert.match(await read(["/tmp/proj-b"]), /^No turns found/m);
});

test("the setting alone hides a project when the caller passes nothing", async () => {
    const { corpus, deps } = await setup();
    const search = (origin: string): Promise<string> => runSearch(
        { output_mode: "read", session_id: corpus.projectBSessionId },
        { ...deps, env: { AC_HISTORY_PRIVATE_PROJECTS: "/tmp/proj-b", CLAUDE_PROJECT_DIR: origin } },
    );

    assert.match(await search("/tmp/proj-a"), /^No turns found/m);
    assert.match(await search("/tmp/proj-b/sub"), /ZRQPHX-PROJECT-B-PROSE/);
});

test("count mode reports more matches than sessions across the fixture corpus", async () => {
    const { deps } = await setup();

    const text = await runSearch({ pattern: "ZRQPHX", output_mode: "count" }, deps);

    const parsed = /^(\d+) match\(es\) across (\d+) session\(s\) in (\d+) project\(s\)/.exec(text);
    assert.ok(parsed !== null, `unexpected count output: ${text}`);
    const matches = Number(parsed[1]);
    const sessions = Number(parsed[2]);
    assert.ok(matches > 0, "the fixture corpus must produce matches");
    assert.ok(sessions > 0);
    assert.ok(matches > sessions, "a session holds several matching turns, so matches must exceed sessions");
});

test("sessions mode emits one entry per session even when a session holds many hits", async () => {
    const { corpus, deps } = await setup();

    const text = await runSearch({ pattern: "ZRQPHX", output_mode: "sessions" }, deps);

    assert.ok(text.length > 0);
    const occurrences = text.split(`session:${corpus.mainSessionId}`).length - 1;
    assert.equal(occurrences, 1);
});

test("sessions mode renders the title resolved out of the sessions table", async () => {
    const { corpus, deps } = await setup();

    const text = await runSearch({ pattern: "ZRQPHX-PROJECT-B-PROSE", output_mode: "sessions" }, deps);

    assert.ok(text.includes(`session:${corpus.projectBSessionId}`), `missing session: ${text}`);
    assert.ok(text.includes(FIXTURE_TITLE), `title not resolved: ${text}`);
    assert.ok(!text.includes("(untitled session)"));
});

test("a session id taken from content output opens that conversation in read mode", async () => {
    const { deps } = await setup();

    const content = await runSearch({ pattern: "ZRQPHX-SUBAGENT-PROSE" }, deps);
    const found = /session:([0-9a-f-]{36})/.exec(content);
    assert.ok(found !== null, `no session id in content output: ${content}`);
    const sessionId = found[1];
    assert.ok(sessionId !== undefined);

    const read = await runSearch({ output_mode: "read", session_id: sessionId }, deps);

    assert.match(read, new RegExp(`^session:${sessionId} \\| turns 1-\\d+ of \\d+`));
    assert.match(read, /ZRQPHX/);
    // The hit that produced the id came from a subagent transcript, so the window it opens has to
    // contain that turn's own body rather than merely being a session that exists.
    assert.match(read, /ZRQPHX-SUBAGENT-PROSE/);
});

test("read mode on an unknown session states that nothing was found", async () => {
    const { deps } = await setup();

    const text = await runSearch(
        { output_mode: "read", session_id: "00000000-0000-4000-8000-ffffffffffff" },
        deps,
    );

    assert.match(text, /No turns found/);
    assert.match(text, /Applied filters:/);
});

test("query text that breaks a raw MATCH is escaped end to end", async () => {
    const { deps } = await setup();

    // Passed raw, `node:sqlite` throws "no such column: node" and `C++` throws "syntax error near
    // +". Both must come back as an ordinary result through the composed path.
    const colon = await runSearch({ pattern: "node:sqlite", output_mode: "count" }, deps);
    const plus = await runSearch({ pattern: "C++", output_mode: "count" }, deps);

    assert.match(colon, /match\(es\)/);
    assert.match(plus, /match\(es\)/);
});

/**
 * `read` mode's output ceiling, proven against a real archive rather than a fake row array.
 *
 * Every other body in this fixture is a few dozen bytes, which is exactly how an uncapped `read`
 * renderer passed both suites: measured on the shipped archive a single `turns.body` reaches 882,668
 * characters and the default 20-turn window of the heaviest real session renders 124,599 characters,
 * about 31,000 tokens, past Claude Code's own 25,000-token MCP result cap. So the heavy bodies are
 * appended here and read back through the whole sync-distill-store-query-render path.
 */
const BULK_TURNS = 20;

const BULK_BODY_CHARS = 40_000;

const READ_OUTPUT_CEILING_BYTES = 16_000;

/** The marker for bulk turn `index`, zero-padded so no marker is a prefix of another. */
function bulkMarker(index: number): string {
    return `QWXBULK-${index.toString().padStart(2, "0")}`;
}

/** Appends {@link BULK_TURNS} oversized prose turns to the second project's session file. */
function appendBulkTurns(path: string, sessionId: string): void {
    const filler = "payload ".repeat(BULK_BODY_CHARS / 8);
    const lines = Array.from({ length: BULK_TURNS }, (_, index) =>
        JSON.stringify({
            type: index % 2 === 0 ? "user" : "assistant",
            uuid: `00000000-0000-4000-8000-${(500 + index).toString(16).padStart(12, "0")}`,
            sessionId,
            // Later than every other fixture line, so the read window's order is deterministic:
            // the original prose turn first, then these in index order.
            timestamp: `2026-08-02T00:${index.toString().padStart(2, "0")}:00.000Z`,
            cwd: "/tmp/proj-b",
            message: {
                role: index % 2 === 0 ? "user" : "assistant",
                content: `${bulkMarker(index)} ${filler}`,
            },
        }),
    );

    appendToFixture(path, lines);
}

test("read mode holds its output ceiling against a real archive of oversized turns", async () => {
    const { corpus, deps } = await setup();

    appendBulkTurns(corpus.projectBSessionPath, corpus.projectBSessionId);

    const text = await runSearch(
        { output_mode: "read", session_id: corpus.projectBSessionId },
        deps,
    );

    assert.ok(
        Buffer.byteLength(text, "utf8") <= READ_OUTPUT_CEILING_BYTES,
        `read output was ${Buffer.byteLength(text, "utf8")} bytes, over the ${READ_OUTPUT_CEILING_BYTES} ceiling`,
    );

    // The position line must describe what was rendered, not what was requested: a caller pages
    // from its end, so a requested-window number would make every budget-dropped turn unreachable.
    const position = new RegExp(`^session:${corpus.projectBSessionId} \\| turns 1-(\\d+) of (\\d+)`).exec(text);
    assert.ok(position !== null, `no position line: ${text.slice(0, 200)}`);
    const rendered = Number(position[1]);
    const total = Number(position[2]);
    assert.equal(total, BULK_TURNS + 1, "the session holds the original prose turn plus every bulk turn");
    assert.ok(rendered < total, "the budget has to have cut something, or this proves nothing");

    // The withheld notice accounts for both causes: the turn past the window and the ones the
    // budget dropped.
    const notice = /\[(\d+) turn\(s\) withheld/.exec(text);
    assert.ok(notice !== null, `no withheld notice: ${text.slice(-300)}`);
    assert.equal(Number(notice[1]), total - rendered);

    // Turn 1 is the original prose turn, so turn n renders bulk marker n-2. The first turn the
    // budget dropped opens the next window, which is what makes the reported end safe to page from.
    assert.ok(text.includes(bulkMarker(rendered - 2)), "the last turn the position line claims is missing");
    assert.ok(!text.includes(bulkMarker(rendered - 1)), "a turn past the reported end leaked into the window");

    const next = await runSearch(
        { output_mode: "read", session_id: corpus.projectBSessionId, offset: rendered },
        deps,
    );

    assert.match(next, new RegExp(`turns ${rendered + 1}-`));
    assert.ok(next.includes(bulkMarker(rendered - 1)), "paging from the reported end skipped a turn");
    assert.ok(Buffer.byteLength(next, "utf8") <= READ_OUTPUT_CEILING_BYTES);
});

test("read mode with a negative offset opens the window that many turns before the end", async () => {
    const { corpus, deps } = await setup();

    appendBulkTurns(corpus.projectBSessionPath, corpus.projectBSessionId);
    const total = BULK_TURNS + 1;

    // Without a head_limit the window is the tail asked for, not the default page.
    const tail = await runSearch(
        { output_mode: "read", session_id: corpus.projectBSessionId, offset: -3 },
        deps,
    );

    assert.match(tail, new RegExp(`^session:${corpus.projectBSessionId} \\| turns ${total - 2}-${total} of ${total}`));
    assert.ok(tail.includes(bulkMarker(total - 2)), "the last turn of the session is missing from its tail");

    // A tail longer than the session starts at its first turn.
    const whole = await runSearch(
        { output_mode: "read", session_id: corpus.projectBSessionId, offset: -1000, head_limit: 2 },
        deps,
    );
    assert.match(whole, /\| turns 1-2 of /);
});

test("read mode excludes subagent turns when asked, in a session that mixes both", async () => {
    const { corpus, deps } = await setup();

    // The fixture's subagent transcript carries its PARENT's session id, the shape 52 of the 144
    // real sessions have, so this session's window mixes main-thread and subagent turns.
    const mixed = await runSearch(
        { output_mode: "read", session_id: corpus.mainSessionId },
        deps,
    );
    assert.match(mixed, /ZRQPHX-PROSE-PLAIN/);
    assert.match(mixed, /ZRQPHX-SUBAGENT-PROSE/);

    const mainOnly = await runSearch(
        { output_mode: "read", session_id: corpus.mainSessionId, include_subagents: false },
        deps,
    );

    assert.match(mainOnly, /ZRQPHX-PROSE-PLAIN/);
    assert.ok(!mainOnly.includes("ZRQPHX-SUBAGENT-PROSE"), "the excluded subagent turn is still in the window");

    // The reported total has to shrink with the filter too, or the position line and the withheld
    // count describe a window the caller never asked for.
    const totalOf = (text: string): number => Number(/ of (\d+)/.exec(text)?.[1]);
    assert.ok(totalOf(mainOnly) < totalOf(mixed), "the total still counts the excluded subagent turns");
});

test("a filter that matches nothing names itself in the answer", async () => {
    const { deps } = await setup();

    const text = await runSearch({ pattern: "ZRQPHX", path: "/tmp/no-such-project" }, deps);

    assert.match(text, /No matches/);
    assert.match(text, /\/tmp\/no-such-project/);
});

/**
 * `projects` mode against the real archive: the rollup that answers "which projects on this machine
 * did I work on X in", which `count` could answer only as a bare number and `sessions` only per
 * session, naming a project once per session and leaving the caller to dedupe across pages.
 *
 * The appended lines carry no `cwd` of their own on purpose. `project_path` comes from the FIRST
 * line of each transcript (`history-distill.ts:545` reads `cwd` out of the file head and
 * `history-sync.ts:438` hands it to every row in that file), so a project is a property of the
 * transcript rather than of the turn, and the fixture's own two project directories are what this
 * mode must roll up.
 */
const PROJECT_MARKER = "QWXPROJECT";

/** Appends `count` prose turns carrying {@link PROJECT_MARKER} to one session file. */
function appendProjectTurns(path: string, sessionId: string, count: number, seed: number): void {
    const lines = Array.from({ length: count }, (_, index) =>
        JSON.stringify({
            type: "user",
            uuid: `00000000-0000-4000-8000-${(seed + index).toString(16).padStart(12, "0")}`,
            sessionId,
            timestamp: `2026-08-03T00:${index.toString().padStart(2, "0")}:00.000Z`,
            message: { role: "user", content: `${PROJECT_MARKER} occurrence ${index}` },
        }),
    );

    appendToFixture(path, lines);
}

test("projects mode rolls hits up per project, busiest first, and counts distinct sessions", async () => {
    const { corpus, deps } = await setup();

    // Three lines go to the main session and only TWO of them are indexed: that file ends on a torn
    // fragment by design, so the first appended line glues onto it and the cursor correctly refuses
    // the result. The second project's file ends on a newline and keeps its single line. Two hits
    // against one is still the ordering this test is about, and the asymmetry is deterministic.
    appendProjectTurns(corpus.mainSessionPath, corpus.mainSessionId, 3, 0x900);
    appendProjectTurns(corpus.projectBSessionPath, corpus.projectBSessionId, 1, 0x950);

    const text = await runSearch({ pattern: PROJECT_MARKER, output_mode: "projects" }, deps);

    assert.match(text, /^2 project\(s\) matched/, `unexpected header: ${text}`);
    assert.match(text, /proj-a \| 2 hit\(s\) \| 1 session\(s\)/, text);
    assert.match(text, /proj-b \| 1 hit\(s\) \| 1 session\(s\)/, text);

    const alpha = text.indexOf("proj-a");
    const beta = text.indexOf("proj-b");
    assert.ok(alpha < beta, `the busier project must sort first: ${text}`);

    // The full path, not a basename: this mode's whole output IS the project identity.
    assert.match(text, /^\/.*proj-a/m, `expected an absolute path: ${text}`);
});

test("projects mode applies the same metadata filters the other modes take", async () => {
    const { deps } = await setup();

    // A `since` past every appended turn must empty the rollup, proving the filters reach this mode
    // rather than being accepted and ignored, which is exactly how `read` shipped its filters inert.
    const filtered = await runSearch(
        { pattern: PROJECT_MARKER, output_mode: "projects", since: "2027-01-01" },
        deps,
    );

    assert.match(filtered, /No matches/, filtered);
    assert.match(filtered, /Applied filters:/, filtered);
});

test("projects paging keeps the header total stable and counts withheld net of the offset", async () => {
    const { deps } = await setup();

    // The two fixture projects, one per page. The header states the TRUE total on both, which is
    // the regression: passing `totalProjects` already net of `offset` made page two of a real
    // 23-project answer announce "20 project(s) matched".
    const page1 = await runSearch(
        { pattern: PROJECT_MARKER, output_mode: "projects", head_limit: 1 },
        deps,
    );
    const page2 = await runSearch(
        { pattern: PROJECT_MARKER, output_mode: "projects", head_limit: 1, offset: 1 },
        deps,
    );

    assert.match(page1, /^2 project\(s\) matched/, page1);
    assert.match(page2, /^2 project\(s\) matched/, page2);

    // One unseen after page one, none after page two.
    assert.match(page1, /1 project\(s\) withheld/, page1);
    assert.ok(!page2.includes("withheld"), `the last page withholds nothing: ${page2}`);

    // And the pages are genuinely different rows, not the same one twice.
    const first = /\n\n(\/\S+) \|/.exec(page1)?.[1];
    const second = /\n\n(\/\S+) \|/.exec(page2)?.[1];
    assert.ok(first !== undefined && second !== undefined, `${page1}\n---\n${page2}`);
    assert.notEqual(first, second);
});
