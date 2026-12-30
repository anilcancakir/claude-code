import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
    appendFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readLiveSessions, trimTranscripts, TranscriptTrimError } from "./transcript-trim.ts";
import type { TranscriptTrimDeps, TranscriptTrimInput } from "./transcript-trim.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Far ahead of the real clock: a test cannot set a change time, so each file here changed 100 days ago. */
const REAL_NOW = Date.now();
const NOW = REAL_NOW + 100 * DAY;
const PROJECT = "-work-app";
const SESSION = "05a10cb9-9afb-45a8-9c1f-e80863b51017";
const COMPACTED_AT = new Date(NOW - 3 * DAY).toISOString();
const AGENT = "agent-a0123456789abcdef";

let root = "";
let projectDir = "";
let forgotten: string[] = [];

/** Runs `then` on the second question, the one asked right before a file goes; the first finds nobody. */
function onSecondLook(then: () => string[]): TranscriptTrimDeps["liveSessions"] {
    let asked = 0;
    return () => {
        asked += 1;
        return new Set(asked === 2 ? then() : []);
    };
}

beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "ac-transcript-trim-test-")));
    projectDir = join(root, PROJECT);
    mkdirSync(projectDir);
    forgotten = [];
});

afterEach(() => {
    rmSync(root, { force: true, recursive: true });
});

function archive(read: boolean): TranscriptTrimDeps["archive"] {
    return () => Promise.resolve({
        hasRead: () => read,
        forget: (path: string) => forgotten.push(path),
        close: () => {},
    });
}

function deps(overrides: Partial<TranscriptTrimDeps> = {}): TranscriptTrimDeps {
    return {
        projectsRoot: root,
        now: () => NOW,
        bootedAt: NOW - 30 * DAY,
        liveSessions: () => new Set(),
        archive: archive(true),
        spawnDetached: (): void => {
            throw new Error("unexpected relaunch");
        },
        ...overrides,
    };
}

function run(overrides: Partial<TranscriptTrimDeps> = {}, input: Partial<TranscriptTrimInput> = {}) {
    return trimTranscripts(
        {
            project: PROJECT,
            days: 14,
            ...input,
        },
        deps(overrides),
    );
}

function write(path: string, lines: unknown[], ageMillis: number): string {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line)) + "\n").join(""));
    const time = new Date(NOW - ageMillis);
    utimesSync(path, time, time);
    return path;
}

function prompt(uuid: string, text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { type: "user", uuid, parentUuid: null, message: { content: text }, ...extra };
}

function boundary(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        type: "system",
        subtype: "compact_boundary",
        uuid: "b",
        parentUuid: null,
        timestamp: COMPACTED_AT,
        compactMetadata: { trigger: "auto", ...extra },
    };
}

/** A session with one compaction, two days quiet, plus the given older lines. */
function writeSession(older: unknown[], ageMillis = 2 * DAY, later: unknown[] = []): string {
    return write(
        join(projectDir, `${SESSION}.jsonl`),
        [
            ...older,
            boundary(),
            prompt("s", "summary", { isCompactSummary: true, parentUuid: "b" }),
            ...later,
        ],
        ageMillis,
    );
}

function writeAgent(name: string, ageMillis: number): string {
    const path = join(projectDir, SESSION, "subagents", `${name}.jsonl`);
    write(path.replace(/\.jsonl$/, ".meta.json"), [{ agentType: "ac:explore" }], ageMillis);
    return write(path, [{ type: "assistant", uuid: name }], ageMillis);
}

function records(path: string): Record<string, unknown>[] {
    return readFileSync(path, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
}

function uuids(path: string): unknown[] {
    return records(path).map((record) => record["uuid"]);
}

describe("a session file", () => {
    const answer = { type: "assistant", uuid: "a1", message: { content: "x".repeat(5_000) } };

    test("loses the messages from before its last compaction and keeps its time and mode", async () => {
        const path = writeSession([
            { ...boundary(), uuid: "b0" },
            answer,
        ]);
        const before = statSync(path);

        const report = await run();

        expect(uuids(path)).toEqual(["b", "s"]);
        expect(statSync(path).mtimeMs).toBe(before.mtimeMs);
        expect(statSync(path).mode).toBe(before.mode);
        expect(report.savedBytes).toBe(before.size - statSync(path).size);
        expect(readdirSync(projectDir)).toEqual([`${SESSION}.jsonl`]);
        expect(forgotten).toEqual([path]);
    });

    test("keeps every byte from the last compaction on", async () => {
        const later = '{"type":"assistant","uuid":"z","text":"\\u00fc  spacing \\ud83d"}';
        const path = writeSession([answer], 2 * DAY, [later]);

        await run();

        expect(readFileSync(path, "utf8").endsWith(`${later}\n`)).toBe(true);
    });

    test("keeps what the user typed, queued and answered", async () => {
        const path = writeSession([
            prompt("typed", "ship it"),
            prompt("meta", "harness text", { isMeta: true }),
            prompt("notice", "task done", { turnOrigin: "task-notification" }),
            prompt("result", "", { toolUseResult: { stdout: "log" } }),
            prompt("brief", "subagent brief", { isSidechain: true }),
            prompt("answered", "", { toolUseResult: { answers: { "Which?": "A" } } }),
            { type: "attachment", uuid: "queued", attachment: { type: "queued_command", origin: { kind: "human" } } },
            { type: "attachment", uuid: "hook", attachment: { type: "hook_success" } },
        ]);

        await run();

        expect(uuids(path)).toEqual(["typed", "answered", "queued", "b", "s"]);
    });

    test("keeps the messages the compaction carried over", async () => {
        const path = write(
            join(projectDir, `${SESSION}.jsonl`),
            [
                answer,
                { type: "assistant", uuid: "a2" },
                boundary({ preservedMessages: { uuids: ["a2"], allUuids: ["a2"] } }),
            ],
            2 * DAY,
        );

        await run();

        expect(uuids(path)).toEqual(["a2", "b"]);
    });

    test("keeps the newest line of each setting and every unknown type", async () => {
        const path = writeSession([
            { type: "mode", mode: "old" },
            { type: "pr-link", url: "1" },
            { type: "mode", mode: "new" },
            { type: "attachment", attachment: { type: "prompt_snapshot", text: "old" } },
            { type: "attachment", attachment: { type: "prompt_snapshot", text: "new" } },
            { type: "attachment", attachment: { type: "language", text: "Turkish" } },
        ]);

        await run();

        expect(records(path).slice(0, 4)).toEqual([
            { type: "pr-link", url: "1" },
            { type: "mode", mode: "new" },
            { type: "attachment", attachment: { type: "prompt_snapshot", text: "new" } },
            { type: "attachment", attachment: { type: "language", text: "Turkish" } },
        ]);
    });

    test("keeps the request records a later request builds on", async () => {
        const path = writeSession(
            [
                { type: "api-request-blob", hash: "h0" },
                { type: "api-request-blob", hash: "h1" },
                { type: "api-request-blob", hash: "unused" },
                { type: "api-request-shape", shapeHash: "shape" },
                { type: "api-request", id: "r0", tail: ["h0"], shapeHash: "shape" },
                { type: "api-request", id: "r1", base: "r0", tail: ["h1"], shapeHash: "shape" },
                { type: "api-request", id: "r2", base: "r1", tail: ["unused"] },
            ],
            2 * DAY,
            [{ type: "api-request", id: "r3", base: "r1", tail: [] }],
        );

        await run();

        expect(records(path).map((record) => record["id"] ?? record["hash"] ?? record["shapeHash"]).filter(Boolean))
            .toEqual(["h0", "h1", "shape", "r0", "r1", "r3"]);
    });

    test("does not take a quoted boundary for a compaction", async () => {
        const path = write(
            join(projectDir, `${SESSION}.jsonl`),
            [
                answer,
                prompt("quote", 'what is "subtype":"compact_boundary"?', { note: "compact_boundary" }),
            ],
            2 * DAY,
        );

        await run();

        expect(uuids(path)).toEqual(["a1", "quote"]);
    });

    test("reads a line longer than one read", async () => {
        const path = writeSession([
            { type: "assistant", uuid: "big", data: "x".repeat(9 * 1024 * 1024) },
            { type: "pr-link", url: "1" },
        ]);

        await run();

        expect(records(path)[0]).toEqual({ type: "pr-link", url: "1" });
        expect(statSync(path).size).toBeLessThan(2_000);
    });

    test.each([
        ["a later message continues an older one", [answer], [{ type: "assistant", uuid: "z", parentUuid: "a1" }]],
        [
            "a later message continues a prompt that would stay",
            [answer, prompt("p", "[Request interrupted by user]", { parentUuid: "a1" })],
            [prompt("z", "again", { parentUuid: "p" })],
        ],
        ["a line is broken", [answer, "{broken"], []],
        ["the compaction names no carried-over message", [answer], [boundary({ preservedSegment: { headUuid: "a1" } })]],
    ])("is left alone when %s", async (_name, older, later) => {
        const path = writeSession(older, 2 * DAY, later);
        const before = readFileSync(path, "utf8");

        const report = await run();

        expect(readFileSync(path, "utf8")).toBe(before);
        expect(report.outcomes.map((outcome) => outcome.status)).toEqual(["kept"]);
    });

    test("is left alone when a live process owns it, even past the age", async () => {
        const path = writeSession([answer], 20 * DAY);

        await run({ liveSessions: () => new Set([SESSION]) });

        expect(uuids(path)).toContain("a1");
    });

    test("is left alone when the session opens during the trim", async () => {
        const path = writeSession([answer]);

        await run({ liveSessions: onSecondLook(() => [SESSION]) });

        expect(uuids(path)).toContain("a1");
        expect(readdirSync(projectDir)).toEqual([`${SESSION}.jsonl`]);
    });

    test("is left alone when a line arrives during the trim", async () => {
        const path = writeSession([answer]);
        const reading: TranscriptTrimDeps["archive"] = () => Promise.resolve({
            hasRead: () => {
                appendFileSync(path, `${JSON.stringify(prompt("new", "hello"))}\n`);
                return true;
            },
            forget: () => {},
            close: () => {},
        });

        await run({ archive: reading });

        expect(uuids(path)).toEqual(["a1", "b", "s", "new"]);
    });

    test("is left alone when the archive cannot drop its read position", async () => {
        const path = writeSession([answer]);
        const busy: TranscriptTrimDeps["archive"] = () => Promise.resolve({
            hasRead: () => true,
            forget: () => {
                throw new Error("archive is busy");
            },
            close: () => {},
        });

        await expect(run({ archive: busy })).rejects.toThrow("busy");

        expect(uuids(path)).toContain("a1");
        expect(readdirSync(projectDir)).toEqual([`${SESSION}.jsonl`]);
    });

    test("is left alone for a day, unless the machine booted since", async () => {
        const path = writeSession([answer], 2 * HOUR);

        await run();
        expect(uuids(path)).toContain("a1");

        await run({ bootedAt: NOW - 3 * HOUR });
        expect(uuids(path)).toContain("a1");

        await run({ bootedAt: NOW - HOUR });
        expect(uuids(path)).not.toContain("a1");
    });

    test("is left alone when it was put there moments ago with an old time", async () => {
        const path = writeSession([answer], 120 * DAY);
        const now = (): number => REAL_NOW + HOUR;

        await run({ now, bootedAt: REAL_NOW - HOUR });
        expect(uuids(path)).toContain("a1");

        await run({ now, bootedAt: REAL_NOW + HOUR / 2 });
        expect(uuids(path)).not.toContain("a1");
    });

    test("is left alone when the hook names it, before Claude Code has registered it", async () => {
        const path = writeSession([answer], 2 * HOUR);

        await run({ bootedAt: NOW + HOUR }, { session: SESSION });

        expect(uuids(path)).toContain("a1");
    });

    test("is left alone until the archive has read all of it", async () => {
        const path = writeSession([answer], 20 * DAY);

        await run({ archive: archive(false) });

        expect(uuids(path)).toContain("a1");
    });

    test("is not touched when the archive fails", async () => {
        const path = writeSession([answer], 20 * DAY);

        await expect(run({ archive: () => Promise.reject(new Error("archive is busy")) })).rejects.toThrow("busy");

        expect(uuids(path)).toContain("a1");
    });

    test("only reports under a dry run, with the size a real run saves", async () => {
        const path = writeSession([answer]);
        const agent = writeAgent(AGENT, 4 * DAY);

        const dry = await run({}, { dryRun: true });
        expect(uuids(path)).toContain("a1");
        expect(existsSync(agent)).toBe(true);

        const real = await run();
        expect(real.savedBytes).toBe(dry.savedBytes);
        expect(dry.outcomes.map((outcome) => outcome.status)).toEqual(["would remove", "would trim"]);
    });

    test("has nothing left to lose on a second run", async () => {
        writeSession([{ type: "assistant", uuid: "a1" }]);

        await run();
        const second = await run();

        expect(second.savedBytes).toBe(0);
    });
});

describe("a subagent file", () => {
    test("goes with its label when it ended before the last compaction, a live session's own included", async () => {
        writeSession([], HOUR);
        const old = writeAgent(AGENT, 4 * DAY);
        const later = writeAgent("agent-a0123456789abcdee", 2 * DAY);

        await run({ liveSessions: () => new Set([SESSION]) });

        expect(existsSync(old)).toBe(false);
        expect(existsSync(old.replace(/\.jsonl$/, ".meta.json"))).toBe(false);
        expect(existsSync(later)).toBe(true);
    });

    test("stays while the session still names it after the compaction", async () => {
        writeSession([], 2 * DAY, [prompt("p", "agentId: a0123456789abcdef is waiting")]);
        const agent = writeAgent(AGENT, 4 * DAY);

        await run();

        expect(existsSync(agent)).toBe(true);
    });

    test("waits its day under a live session, even after a boot", async () => {
        write(
            join(projectDir, `${SESSION}.jsonl`),
            [{ ...boundary(), timestamp: new Date(NOW - HOUR).toISOString() }],
            HOUR,
        );
        const agent = writeAgent(AGENT, 2 * HOUR);

        await run({ bootedAt: NOW + HOUR, liveSessions: () => new Set([SESSION]) });
        expect(existsSync(agent)).toBe(true);

        await run({ bootedAt: NOW + HOUR });
        expect(existsSync(agent)).toBe(false);
    });

    test("stays while a message the compaction carried over names it", async () => {
        write(
            join(projectDir, `${SESSION}.jsonl`),
            [
                { type: "assistant", uuid: "old", text: "a0123456789abcdee" },
                { type: "assistant", uuid: "a2", text: "a0123456789abcdef" },
                boundary({ preservedMessages: { allUuids: ["a2"] } }),
            ],
            2 * DAY,
        );
        const carried = writeAgent(AGENT, 4 * DAY);
        const other = writeAgent("agent-a0123456789abcdee", 4 * DAY);

        await run();

        expect(existsSync(carried)).toBe(true);
        expect(existsSync(other)).toBe(false);
    });

    test("goes when only an earlier compaction was followed by its name", async () => {
        writeSession([{ ...boundary(), uuid: "b0" }, prompt("p", "a0123456789abcdef", { isMeta: true })]);
        const agent = writeAgent(AGENT, 4 * DAY);

        await run();

        expect(existsSync(agent)).toBe(false);
    });

    test("stays when the compaction carries no time", async () => {
        write(join(projectDir, `${SESSION}.jsonl`), [{ ...boundary(), timestamp: undefined }], 2 * DAY);
        const agent = writeAgent(AGENT, 4 * DAY);

        await run();

        expect(existsSync(agent)).toBe(true);
    });

    test("stays while its session was never compacted", async () => {
        write(join(projectDir, `${SESSION}.jsonl`), [prompt("p", "hi")], 5 * DAY);
        const agent = writeAgent(AGENT, 5 * DAY);

        await run();

        expect(existsSync(agent)).toBe(true);
    });
});

describe("a session past the age", () => {
    test("goes whole, and leaves notes and other files of the project", async () => {
        const path = writeSession([], 15 * DAY);
        writeAgent("agent-a1", 15 * DAY);
        write(join(projectDir, SESSION, "tool-results", "x.txt"), ["output"], 15 * DAY);
        const memory = write(join(projectDir, "memory", "MEMORY.md"), ["note"], 90 * DAY);
        const other = write(join(projectDir, "notes.jsonl"), ["{}"], 90 * DAY);

        await run();

        expect(existsSync(path)).toBe(false);
        expect(existsSync(join(projectDir, SESSION))).toBe(false);
        expect(existsSync(memory)).toBe(true);
        expect(existsSync(other)).toBe(true);
    });

    test("stays while one of its subagents is younger", async () => {
        const path = writeSession([], 15 * DAY);
        writeAgent("agent-a1", 2 * DAY);

        await run();

        expect(existsSync(path)).toBe(true);
    });

    test("is only reported under a dry run", async () => {
        const path = writeSession([], 15 * DAY);

        const report = await run({}, { dryRun: true });

        expect(report.outcomes.map((outcome) => outcome.status)).toEqual(["would remove"]);
        expect(existsSync(path)).toBe(true);
    });

    test("stays until the archive has read its subagents too", async () => {
        const path = writeSession([], 15 * DAY);
        const agent = writeAgent(AGENT, 15 * DAY);
        const partial: TranscriptTrimDeps["archive"] = () => Promise.resolve({
            hasRead: (file: string) => file !== agent,
            forget: () => {},
            close: () => {},
        });

        await run({ archive: partial });

        expect(existsSync(path)).toBe(true);
        expect(existsSync(agent)).toBe(true);
    });

    test("stays when it opens right before it would go", async () => {
        const path = writeSession([], 15 * DAY);

        await run({ liveSessions: onSecondLook(() => [SESSION]) });

        expect(existsSync(path)).toBe(true);
    });

    test("stays when it was restored moments ago with its old time", async () => {
        const path = writeSession([], 120 * DAY);

        await run({ now: () => REAL_NOW + 2 * DAY });

        expect(existsSync(path)).toBe(true);
    });
});

describe("a draft of an interrupted trim", () => {
    test("goes once it rested for a day", async () => {
        const draft = join(projectDir, `${SESSION}.jsonl.trim-123`);
        writeFileSync(draft, "{}\n");

        await run({ now: () => REAL_NOW + HOUR });
        expect(existsSync(draft)).toBe(true);

        await run();
        expect(existsSync(draft)).toBe(false);
    });
});

describe("the input", () => {
    test.each([0, -1, 1.5, Number.NaN])("refuses %p days", async (days) => {
        await expect(run({}, { days })).rejects.toBeInstanceOf(TranscriptTrimError);
    });

    test.each([`/elsewhere/${PROJECT}`, "..", ".", "", `${PROJECT}/memory`])("refuses the folder %p", async (project) => {
        await expect(run({}, { project })).rejects.toBeInstanceOf(TranscriptTrimError);
    });

    test("relaunches detached without reading anything", async () => {
        const path = writeSession([], 20 * DAY);
        const spawned: string[][] = [];

        const report = await run(
            { spawnDetached: (argv) => spawned.push(argv) },
            { project: projectDir, session: "s", detach: true },
        );

        expect(spawned).toEqual([
            ["transcript", "trim", "--project", projectDir, "--days", "14", "--session", "s"],
        ]);
        expect(report.detached).toBe(true);
        expect(existsSync(path)).toBe(true);
    });
});

describe("readLiveSessions", () => {
    test("names the sessions of running processes only", () => {
        writeFileSync(join(root, "10.json"), JSON.stringify({ sessionId: "live" }));
        writeFileSync(join(root, "11.json"), JSON.stringify({ sessionId: "gone" }));
        writeFileSync(join(root, "10.abc.key"), "x");

        expect([...readLiveSessions(root, [10])]).toEqual(["live"]);
    });

    test("throws when a running process has an unreadable file", () => {
        writeFileSync(join(root, "10.json"), "{");

        expect(() => readLiveSessions(root, [10])).toThrow();
    });
});
