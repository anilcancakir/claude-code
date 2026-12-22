import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The hook is a shell script under the plugin, not TypeScript, but CI only runs `bun test` here,
// so this is where its contract is pinned: silent under budget, `decision: block` over it, and
// silent on anything it cannot read.
const HOOK = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "..",
    "plugins",
    "ac",
    "hooks",
    "posttooluse-memory-index-budget.sh",
);

let root: string;
let index: string;
let stateDir: string;
let savedTmpdir: string | undefined;

beforeEach(() => {
    // The auto-memory layout: <config dir>/projects/<project>/memory/MEMORY.md.
    root = mkdtempSync(join(tmpdir(), "ac-memory-index-budget-"));
    mkdirSync(join(root, "projects", "-Users-me-app", "memory"), { recursive: true });
    index = join(root, "projects", "-Users-me-app", "memory", "MEMORY.md");
    // The hook keeps its hysteresis state under TMPDIR, so each test gets a private one.
    savedTmpdir = process.env.TMPDIR;
    stateDir = mkdtempSync(join(tmpdir(), "ac-memory-index-budget-state-"));
    process.env.TMPDIR = stateDir;
});

afterEach(() => {
    if (savedTmpdir === undefined) {
        delete process.env.TMPDIR;
    } else {
        process.env.TMPDIR = savedTmpdir;
    }
    rmSync(root, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
});

interface HookResult {
    exitCode: number;
    stdout: string;
}

function runHook(stdin: string, env: Record<string, string> = {}): HookResult {
    const result = Bun.spawnSync(["sh", HOOK], {
        stdin: Buffer.from(stdin),
        env: {
            ...process.env,
            AC_MEMORY_INDEX_MAX_LINES: "",
            AC_MEMORY_INDEX_MAX_BYTES: "",
            AC_MEMORY_NOTE_MAX_LINES: "",
            AC_MEMORY_NOTE_MAX_BYTES: "",
            ...env,
        },
    });

    return {
        exitCode: result.exitCode,
        stdout: result.stdout.toString(),
    };
}

function payload(filePath: string, sessionId?: string): string {
    return JSON.stringify({
        hook_event_name: "PostToolUse",
        tool_name: "Write",
        transcript_path: join(root, "projects", "-Users-me-app", "session.jsonl"),
        ...(sessionId === undefined ? {} : { session_id: sessionId }),
        tool_input: {
            file_path: filePath,
        },
    });
}

function pointers(count: number): string {
    return Array.from({ length: count }, (_, i) => `- [Topic ${i}](topic_${i}.md) - hook ${i}`).join("\n") + "\n";
}

function blockReason(stdout: string): string {
    const output = JSON.parse(stdout) as { decision?: string; reason?: string };
    expect(output.decision).toBe("block");

    return output.reason ?? "";
}

test("an index under budget passes silently", () => {
    writeFileSync(index, pointers(10));

    expect(runHook(payload(index))).toEqual({ exitCode: 0, stdout: "" });
});

test("a write to a file that is not a note or the index passes silently, even when it is huge", () => {
    const other = join(dirname(index), "topic.txt");
    writeFileSync(other, pointers(500));

    expect(runHook(payload(other))).toEqual({ exitCode: 0, stdout: "" });
});

test("a MEMORY.md outside the auto-memory layout passes silently", () => {
    // A repository's own memory/MEMORY.md is not the index Claude Code loads.
    mkdirSync(join(root, "repo", "memory"), { recursive: true });
    const repoFile = join(root, "repo", "memory", "MEMORY.md");
    writeFileSync(repoFile, pointers(500));

    expect(runHook(payload(repoFile))).toEqual({ exitCode: 0, stdout: "" });
});

test("a last line without a trailing newline still counts", () => {
    writeFileSync(index, pointers(81).trimEnd());

    expect(blockReason(runHook(payload(index)).stdout)).toContain("81/80 lines");
});

test("an index over the line budget blocks with the counts and the path", () => {
    writeFileSync(index, pointers(81));

    const result = runHook(payload(index));
    const reason = blockReason(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(reason).toContain("81/80 lines");
    expect(reason).toContain(index);
    expect(reason).toContain("_index-<theme>.md");
});

test("an index over the byte budget blocks", () => {
    // 78 lines of 135 bytes: under the line budget, 10,530 bytes in all.
    writeFileSync(index, `${"- [x](x.md) - " + "y".repeat(120)}\n`.repeat(78));

    expect(blockReason(runHook(payload(index)).stdout)).toContain("78/80 lines, 10530/10240 bytes");
});

test("long lines alone do not block an index under its line and byte budget", () => {
    // 20 lines of 300 bytes: 6,000 bytes in all, well under both caps.
    writeFileSync(index, `${"- [x](x.md) - " + "y".repeat(285)}\n`.repeat(20));

    expect(runHook(payload(index))).toEqual({ exitCode: 0, stdout: "" });
});

test("an env override tightens a limit", () => {
    writeFileSync(index, pointers(10));

    const reason = blockReason(runHook(payload(index), { AC_MEMORY_INDEX_MAX_LINES: "5" }).stdout);

    expect(reason).toContain("10/5 lines");
});

test("an env override of 0 turns that check off", () => {
    writeFileSync(index, pointers(120));

    expect(runHook(payload(index), { AC_MEMORY_INDEX_MAX_LINES: "0" })).toEqual({ exitCode: 0, stdout: "" });
});

test("a non-numeric override falls back to the default", () => {
    writeFileSync(index, pointers(81));

    expect(blockReason(runHook(payload(index), { AC_MEMORY_INDEX_MAX_LINES: "lots" }).stdout)).toContain("81/80 lines");
});

test("an unparseable payload fails open", () => {
    expect(runHook("not json")).toEqual({ exitCode: 0, stdout: "" });
    expect(runHook("")).toEqual({ exitCode: 0, stdout: "" });
});

test("a missing index fails open", () => {
    expect(runHook(payload(index))).toEqual({ exitCode: 0, stdout: "" });
});

function note(name: string): string {
    return join(dirname(index), name);
}

function editPayload(filePath: string, oldString: string, newString: string): string {
    return JSON.stringify({
        hook_event_name: "PostToolUse",
        tool_name: "Edit",
        tool_input: { file_path: filePath, old_string: oldString, new_string: newString },
    });
}

function multiEditPayload(filePath: string, edits: { old_string: string; new_string: string }[]): string {
    return JSON.stringify({
        hook_event_name: "PostToolUse",
        tool_name: "MultiEdit",
        tool_input: { file_path: filePath, edits },
    });
}

function facts(count: number): string {
    return Array.from({ length: count }, (_, i) => `fact ${i}`).join("\n") + "\n";
}

test("a topic note over the line ceiling blocks with the counts, the path and the condense advice", () => {
    const file = note("a.md");
    writeFileSync(file, facts(60));

    const result = runHook(payload(file));
    const reason = blockReason(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(reason).toContain("60/40 lines");
    expect(reason).toContain("/3072 bytes");
    expect(reason).toContain(file);
    expect(reason).toContain("what another session or agent on this project would get wrong without it");
    expect(reason).toContain("repository");
    expect(reason).toContain("Never delete a note whose facts you have not carried over");
    expect(reason).not.toContain("_index-<theme>.md");
});

test("a topic note over the byte ceiling blocks", () => {
    const file = note("a.md");
    // 10 lines of 400 bytes: under the line ceiling, 4,000 bytes in all.
    writeFileSync(file, `${"x".repeat(399)}\n`.repeat(10));

    expect(blockReason(runHook(payload(file)).stdout)).toContain("10/40 lines, 4000/3072 bytes");
});

test("a short topic note passes silently", () => {
    const file = note("a.md");
    writeFileSync(file, facts(20));

    expect(runHook(payload(file))).toEqual({ exitCode: 0, stdout: "" });
});

test("a last note line without a trailing newline still counts", () => {
    const file = note("a.md");
    writeFileSync(file, facts(41).trimEnd());

    expect(blockReason(runHook(payload(file)).stdout)).toContain("41/40 lines");
});

test("a sub-index is exempt from the note ceiling: it is the overflow MEMORY.md asks for", () => {
    const file = note("_index-hooks.md");
    writeFileSync(file, pointers(60));

    expect(runHook(payload(file))).toEqual({ exitCode: 0, stdout: "" });
});

test("an Edit that shrinks a long note passes silently", () => {
    const file = note("a.md");
    writeFileSync(file, facts(60));

    expect(runHook(editPayload(file, "fact 1\nfact 2\n", "fact 1\n"))).toEqual({ exitCode: 0, stdout: "" });
    expect(runHook(editPayload(file, "fact 1", "fact 2"))).toEqual({ exitCode: 0, stdout: "" });
});

test("an Edit that grows a long note blocks", () => {
    const file = note("a.md");
    writeFileSync(file, facts(60));

    expect(blockReason(runHook(editPayload(file, "fact 1", "fact 1 and more")).stdout)).toContain("60/40 lines");
});

test("a MultiEdit counts the sum of its edits", () => {
    const file = note("a.md");
    writeFileSync(file, facts(60));

    const shrinking = multiEditPayload(file, [
        { old_string: "fact 1\n", new_string: "" },
        { old_string: "fact 2", new_string: "fact two" },
    ]);
    const growing = multiEditPayload(file, [
        { old_string: "fact 1\n", new_string: "" },
        { old_string: "fact 2", new_string: "fact 2 with a much longer tail" },
    ]);

    expect(runHook(shrinking)).toEqual({ exitCode: 0, stdout: "" });
    expect(blockReason(runHook(growing).stdout)).toContain("60/40 lines");
});

test("a MEMORY.md write keeps its own budget and reason", () => {
    // 60 lines is over the note ceiling but under the index budget of 80.
    writeFileSync(index, pointers(60));
    expect(runHook(payload(index))).toEqual({ exitCode: 0, stdout: "" });

    writeFileSync(index, pointers(81));
    const reason = blockReason(runHook(payload(index)).stdout);

    expect(reason).toContain("MEMORY.md is over its budget (81/80 lines");
    expect(reason).toContain("_index-<theme>.md");
});

const SILENT: HookResult = { exitCode: 0, stdout: "" };

// The hysteresis contract is the same for a topic note and for MEMORY.md; only the file, the
// over-budget content, the size the model later settles at and the 90% target differ.
const hysteresisCases: Array<{
    name: string;
    path: () => string;
    over: () => string;
    measured: string;
    growth: () => string;
    grownMeasured: string;
    shrunk: () => string;
    holding: () => string;
    holdingMeasured: string;
    target: string;
}> = [
    {
        name: "a topic note",
        path: () => note("a.md"),
        over: () => facts(60),
        measured: "60/40 lines",
        growth: () => facts(61),
        grownMeasured: "61/40 lines",
        shrunk: () => facts(20),
        holding: () => facts(50),
        holdingMeasured: "50/40 lines",
        target: "aim for at most 36 lines / 2764 bytes",
    },
    {
        name: "MEMORY.md",
        path: () => index,
        over: () => pointers(90),
        measured: "90/80 lines",
        growth: () => pointers(91),
        grownMeasured: "91/80 lines",
        shrunk: () => pointers(20),
        holding: () => pointers(85),
        holdingMeasured: "85/80 lines",
        target: "aim for at most 72 lines / 9216 bytes",
    },
];

for (const scenario of hysteresisCases) {
    test(`${scenario.name}: the first over-budget write blocks and keeps its state under TMPDIR`, () => {
        const file = scenario.path();
        writeFileSync(file, scenario.over());

        expect(blockReason(runHook(payload(file, "sess-a")).stdout)).toContain(scenario.measured);
        expect(readdirSync(stateDir).filter((name) => name.startsWith("ac-memory-budget-sess-a-"))).toHaveLength(1);
    });

    test(`${scenario.name}: a second write at the same or a smaller size in the same session is silent`, () => {
        const file = scenario.path();
        writeFileSync(file, scenario.over());
        blockReason(runHook(payload(file, "sess-a")).stdout);

        expect(runHook(payload(file, "sess-a"))).toEqual(SILENT);

        writeFileSync(file, scenario.holding());
        expect(runHook(payload(file, "sess-a"))).toEqual(SILENT);
    });

    test(`${scenario.name}: a second write that grows past the stored size blocks again`, () => {
        const file = scenario.path();
        writeFileSync(file, scenario.over());
        blockReason(runHook(payload(file, "sess-a")).stdout);

        writeFileSync(file, scenario.growth());
        expect(blockReason(runHook(payload(file, "sess-a")).stdout)).toContain(scenario.grownMeasured);
        expect(runHook(payload(file, "sess-a"))).toEqual(SILENT);
    });

    test(`${scenario.name}: a different session id blocks the same file`, () => {
        const file = scenario.path();
        writeFileSync(file, scenario.over());
        blockReason(runHook(payload(file, "sess-a")).stdout);

        expect(blockReason(runHook(payload(file, "sess-b")).stdout)).toContain(scenario.measured);
    });

    test(`${scenario.name}: getting under budget clears the state, so a later regrowth blocks`, () => {
        const file = scenario.path();
        writeFileSync(file, scenario.over());
        blockReason(runHook(payload(file, "sess-a")).stdout);

        writeFileSync(file, scenario.shrunk());
        expect(runHook(payload(file, "sess-a"))).toEqual(SILENT);
        expect(readdirSync(stateDir).filter((name) => name.startsWith("ac-memory-budget-"))).toHaveLength(0);

        // The holding size is below the one stored at the first block, so only a cleared state blocks it.
        writeFileSync(file, scenario.holding());
        expect(blockReason(runHook(payload(file, "sess-a")).stdout)).toContain(scenario.holdingMeasured);
    });

    test(`${scenario.name}: without a session id every over-budget write blocks`, () => {
        const file = scenario.path();
        writeFileSync(file, scenario.over());

        blockReason(runHook(payload(file)).stdout);
        blockReason(runHook(payload(file)).stdout);
        expect(readdirSync(stateDir)).toHaveLength(0);
    });

    test(`${scenario.name}: the block reason asks for consolidation to about 90% of the cap`, () => {
        const file = scenario.path();
        writeFileSync(file, scenario.over());

        expect(blockReason(runHook(payload(file)).stdout)).toContain(scenario.target);
    });
}

test("a note and MEMORY.md of the same session keep separate state", () => {
    writeFileSync(note("a.md"), facts(60));
    writeFileSync(index, pointers(90));
    blockReason(runHook(payload(note("a.md"), "sess-a")).stdout);

    expect(blockReason(runHook(payload(index, "sess-a")).stdout)).toContain("90/80 lines");
});

test("a note env override tightens each ceiling", () => {
    const file = note("a.md");
    writeFileSync(file, facts(10));

    expect(blockReason(runHook(payload(file), { AC_MEMORY_NOTE_MAX_LINES: "5" }).stdout)).toContain("10/5 lines");
    expect(blockReason(runHook(payload(file), { AC_MEMORY_NOTE_MAX_BYTES: "20" }).stdout)).toContain("/20 bytes");
});

test("a note env override of 0 turns that check off", () => {
    const file = note("a.md");
    writeFileSync(file, facts(60));

    expect(runHook(payload(file), { AC_MEMORY_NOTE_MAX_LINES: "0" })).toEqual({ exitCode: 0, stdout: "" });
    expect(runHook(payload(file), { AC_MEMORY_NOTE_MAX_LINES: "0", AC_MEMORY_NOTE_MAX_BYTES: "0" })).toEqual({
        exitCode: 0,
        stdout: "",
    });
});

test("a non-numeric note override falls back to the default", () => {
    const file = note("a.md");
    writeFileSync(file, facts(60));

    expect(blockReason(runHook(payload(file), { AC_MEMORY_NOTE_MAX_LINES: "lots" }).stdout)).toContain("60/40 lines");
});

test("a note outside projects/*/memory/ passes silently", () => {
    mkdirSync(join(root, "repo", "memory"), { recursive: true });
    const repoNote = join(root, "repo", "memory", "a.md");
    writeFileSync(repoNote, facts(200));
    const nested = join(dirname(index), "sub");
    mkdirSync(nested);
    const nestedNote = join(nested, "a.md");
    writeFileSync(nestedNote, facts(200));
    const wrongExtension = note("a.txt");
    writeFileSync(wrongExtension, facts(200));
    // A repository that lives under a projects/ directory is not an auto-memory directory.
    mkdirSync(join(root, "projects", "app", "docs", "memory"), { recursive: true });
    const underProjects = join(root, "projects", "app", "docs", "memory", "guide.md");
    writeFileSync(underProjects, facts(200));

    expect(runHook(payload(repoNote))).toEqual({ exitCode: 0, stdout: "" });
    expect(runHook(payload(nestedNote))).toEqual({ exitCode: 0, stdout: "" });
    expect(runHook(payload(wrongExtension))).toEqual({ exitCode: 0, stdout: "" });
    expect(runHook(payload(underProjects))).toEqual({ exitCode: 0, stdout: "" });
});

test("a missing note fails open", () => {
    expect(runHook(payload(note("gone.md")))).toEqual({ exitCode: 0, stdout: "" });
});

test("the note reason sends unfinished work to a work note instead of durable memory", () => {
    const file = note("a.md");
    writeFileSync(file, facts(60));

    const reason = blockReason(runHook(payload(file)).stdout);

    expect(reason).toContain("work/<topic>.md");
    expect(reason).not.toContain("user request left for a later session");
});

// Work notes sit beside the memory directory. A write records the writing session, so the SessionStart
// hook can hand a note's body back to that session after a compaction.
function workNote(name: string): string {
    const dir = join(root, "projects", "-Users-me-app", "work");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, name);
    writeFileSync(file, facts(200));

    return file;
}

function owner(name: string): string {
    return join(root, "projects", "-Users-me-app", "work", ".owners", name);
}

test("a work note write records the last writing session, silently and without touching the note", () => {
    const file = workNote("release.md");

    expect(runHook(payload(file, "sess-a"))).toEqual(SILENT);
    expect(readFileSync(owner("release.md"), "utf8")).toBe("sess-a");

    expect(runHook(payload(file, "sess-b"))).toEqual(SILENT);
    expect(readFileSync(owner("release.md"), "utf8")).toBe("sess-b");
    expect(readFileSync(file, "utf8")).toBe(facts(200));
});

test("a repository under some other projects directory gets no owner file", () => {
    const repoWork = join(root, "src", "projects", "myrepo", "work");
    mkdirSync(repoWork, { recursive: true });
    writeFileSync(join(repoWork, "todo.md"), facts(5));

    expect(runHook(payload(join(repoWork, "todo.md"), "sess-a"))).toEqual(SILENT);
    expect(existsSync(join(repoWork, ".owners"))).toBe(false);
});

test("a work note write without a session id records nothing", () => {
    expect(runHook(payload(workNote("release.md")))).toEqual(SILENT);
    expect(existsSync(owner("release.md"))).toBe(false);
});

test("only a file directly in a project's work directory gets an owner", () => {
    const repoDir = join(root, "projects", "app", "docs", "work");
    mkdirSync(repoDir, { recursive: true });
    const underProjects = join(repoDir, "plan.md");
    writeFileSync(underProjects, facts(5));
    const nestedDir = join(root, "projects", "-Users-me-app", "work", "sub");
    mkdirSync(nestedDir, { recursive: true });
    const nested = join(nestedDir, "a.md");
    writeFileSync(nested, facts(5));

    expect(runHook(payload(underProjects, "sess-a"))).toEqual(SILENT);
    expect(runHook(payload(nested, "sess-a"))).toEqual(SILENT);
    expect(existsSync(join(repoDir, ".owners"))).toBe(false);
    expect(existsSync(join(nestedDir, ".owners"))).toBe(false);
    expect(existsSync(owner("a.md"))).toBe(false);
});
