import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
    backupMemory,
    fixIndex,
    formatPart,
    formatScan,
    lostPointers,
    markAudited,
    partOf,
    projectKey,
    scanMemory,
} from "./memory-audit.ts";
import type { ScanReport } from "./memory-audit.ts";

const NOW = new Date("2026-12-22T12:00:00Z");
const DAY_MS = 86_400_000;
const roots: string[] = [];

afterEach(() => {
    while (roots.length > 0) {
        const root = roots.pop();
        if (root !== undefined) {
            rmSync(root, { force: true, recursive: true });
        }
    }
});

function tempDir(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ac-memory-")));
    roots.push(root);

    return root;
}

function daysAgo(days: number): Date {
    return new Date(NOW.getTime() - days * DAY_MS);
}

function put(path: string, content: string, ageDays = 0): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    utimesSync(path, daysAgo(ageDays), daysAgo(ageDays));
}

interface Fixture {
    readonly root: string;
    readonly data: string;
    readonly memory: string;
    readonly project: string;
}

function fixture(): Fixture {
    const root = tempDir();
    const data = join(root, "projects", "-p");
    const memory = join(data, "memory");
    mkdirSync(memory, { recursive: true });

    return { root, data, memory, project: tempDir() };
}

interface NoteSpec {
    readonly type?: string;
    readonly days?: number;
    readonly body?: string;
    readonly description?: string;
    readonly name?: string;
}

function note(spec: NoteSpec = {}): string {
    return [
        "---",
        `name: ${spec.name ?? "a-note"}`,
        `description: "${spec.description ?? "a description"}"`,
        "metadata:",
        "  node_type: memory",
        `  type: ${spec.type ?? "reference"}`,
        `  modified: ${daysAgo(spec.days ?? 1).toISOString()}`,
        "---",
        "",
        spec.body ?? "body",
        "",
    ].join("\n");
}

/** Writes each note and a MEMORY.md linking all of them, so no note is an orphan unless a test says so. */
function seed(memory: string, notes: Record<string, string>): void {
    for (const [file, content] of Object.entries(notes)) {
        put(join(memory, file), content);
    }
    put(join(memory, "MEMORY.md"), Object.keys(notes).map((file) => `- [${file}](${file}) - x\n`).join(""));
}

function toolUse(id: string, name: string, input: Record<string, string>): string {
    return JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "tool_use", id, name, input }] },
    });
}

/** Records one Read of each note in a transcript of today. */
function open(fx: Fixture, ...files: string[]): void {
    const calls = files.map((file) => toolUse(`open-${file}`, "Read", { file_path: join(fx.memory, file) }));
    put(join(fx.data, "opened.jsonl"), `${calls.join("\n")}\n`);
}

function scan(fx: Fixture, all = false): ScanReport {
    return scanMemory({ memoryDir: fx.memory, projectDir: fx.project, all, now: NOW });
}

function scanAt(fx: Fixture, daysLater: number): ScanReport {
    return scanMemory({ memoryDir: fx.memory, projectDir: fx.project, all: false, now: daysAgo(-daysLater) });
}

function mark(fx: Fixture): number {
    return markAudited({ memoryDir: fx.memory, projectDir: fx.project, now: NOW }).marked;
}

/** The signal an over-budget note with this content carries. */
function longSignal(content: string): string {
    return `long:${content.replace(/\n$/, "").split("\n").length}L/${Buffer.byteLength(content)}B`;
}

/** Runs `action` with the environment variables set, then restores them. */
function withEnv(values: Record<string, string>, action: () => void): void {
    const before = Object.keys(values).map((name): [string, string | undefined] => [name, process.env[name]]);
    Object.assign(process.env, values);
    try {
        action();
    } finally {
        for (const [name, value] of before) {
            if (value === undefined) {
                delete process.env[name];
            } else {
                process.env[name] = value;
            }
        }
    }
}

function signalsOf(report: ScanReport, file: string): readonly string[] {
    return report.flagged.find((flagged) => flagged.file === file)?.signals ?? [];
}

function snapshot(dir: string): string[] {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .sort()
        .map((path) => `${path} ${statSync(path).mtimeMs} ${readFileSync(path, "utf8")}`);
}

function gitInit(dir: string): void {
    execFileSync("git", ["init", "-q"], { cwd: dir });
}

function commitAll(dir: string): void {
    execFileSync("git", ["add", "-A"], { cwd: dir });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "c"], { cwd: dir });
}

describe("projectKey", () => {
    test("replaces every non-alphanumeric character outside git", () => {
        const dir = join(tempDir(), "my_app.v2");
        mkdirSync(dir);

        expect(projectKey(dir)).toBe(dir.replace(/[^A-Za-z0-9]/g, "-"));
    });

    test("names a submodule by its own root, not its parent's git directory", () => {
        const parent = tempDir();
        const child = join(parent, "sub");
        gitInit(parent);
        mkdirSync(child);
        mkdirSync(join(parent, ".git", "modules"));
        execFileSync("git", ["init", "-q", "--separate-git-dir", join(parent, ".git", "modules", "sub"), child]);

        expect(projectKey(child)).toBe(child.replace(/[^A-Za-z0-9]/g, "-"));
    });

    test("names the main worktree root from a linked worktree and from a subdirectory", () => {
        const main = join(tempDir(), "main");
        mkdirSync(main);
        gitInit(main);
        execFileSync(
            "git",
            ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "i"],
            { cwd: main },
        );
        const linked = join(tempDir(), "linked");
        execFileSync("git", ["worktree", "add", "-q", linked], { cwd: main });
        mkdirSync(join(main, "sub"));
        const expected = main.replace(/[^A-Za-z0-9]/g, "-");

        expect(projectKey(linked)).toBe(expected);
        expect(projectKey(join(main, "sub"))).toBe(expected);
    });
});

describe("scanMemory signals", () => {
    test("flags a note no index links as orphan, and counts a sub-index link", () => {
        const fx = fixture();
        put(join(fx.memory, "linked.md"), note({ body: "alpha" }));
        put(join(fx.memory, "lost.md"), note({ body: "omega" }));
        put(join(fx.memory, "MEMORY.md"), "- [Theme](_index-a.md)\n");
        put(join(fx.memory, "_index-a.md"), "- [Linked](linked.md)\n");

        const report = scan(fx);

        expect(signalsOf(report, "lost.md")).toContain("orphan");
        expect(signalsOf(report, "linked.md")).not.toContain("orphan");
        expect(report.notes).toBe(2);
    });

    test("reports a near-duplicate pair once, on the older note", () => {
        const fx = fixture();
        const shared = "production postgres timezone istanbul differs from utc so interval windows return nothing";
        seed(fx.memory, {
            "old.md": note({ days: 40, type: "feedback", body: shared }),
            "new.md": note({ days: 2, type: "feedback", body: `${shared} again` }),
            "other.md": note({ type: "feedback", body: "flutter image rollback digest onboarding runner pool" }),
            "third.md": note({ type: "feedback", body: "docker host safety never prune foreign containers" }),
        });

        const report = scan(fx);

        expect(signalsOf(report, "old.md")).toContain("dup:new.md");
        expect(signalsOf(report, "new.md")).toEqual([]);
        expect(signalsOf(report, "other.md")).toEqual([]);
    });

    test("flags only dead file paths, two at most, and accepts tracked suffixes and existing files", () => {
        const fx = fixture();
        gitInit(fx.project);
        put(join(fx.project, "apps/web/src/kept.ts"), "");
        put(join(fx.project, "src/missing.ts"), "");
        commitAll(fx.project);
        rmSync(join(fx.project, "src/missing.ts"));
        commitAll(fx.project);
        put(join(fx.project, "untracked/local.env"), "");
        const body = [
            "`src/kept.ts:12` `apps/web/src/kept.ts:3-9` `untracked/local.env`",
            "`src/*.ts` `a/{b,c}.ts` `<dir>/x.ts` `$HOME/x.ts` `https://x.dev/a.md` `dir/noext` `bare.ts`",
            // Never in this repository, so it names a file of another one.
            "`not a/path.ts` `other-repo/lib/driver.dart`",
            `\`src/missing.ts:4\` \`${fx.project}/abs.ts\` \`~/nonexistent-ac-memory/x.ts\` \`src/missing.ts\``,
        ].join("\n");
        seed(fx.memory, { "a.md": note({ body }) });

        const report = scan(fx);

        expect(signalsOf(report, "a.md")).toEqual([
            "gone:src/missing.ts",
            `gone:${fx.project}/abs.ts`,
            "gone:~/nonexistent-ac-memory/x.ts",
        ]);
        expect(formatScan(report, 60)).toContain(`| gone:src/missing.ts gone:${fx.project}/abs.ts +1 |`);
    });

    test("does not call a path on another machine or a package URI dead", () => {
        const fx = fixture();
        seed(fx.memory, {
            "a.md": note({ body: "`/etc/kodizm-node/config.yaml` `/sys/fs/memory.current` `package:ui/ui.dart`" }),
        });

        expect(scan(fx).flagged).toEqual([]);
    });

    test("flags a finished old project note as done and an unfinished one as open", () => {
        const fx = fixture();
        seed(fx.memory, {
            "done.md": note({ type: "project", days: 31, body: "Shipped in PR 4." }),
            "young.md": note({ type: "project", days: 30, body: "Merged yesterday." }),
            "open.md": note({ type: "project", days: 31, body: "Merged, follow-up deferred." }),
            "ref.md": note({ type: "reference", days: 31, body: "Fixed. TODO." }),
        });

        const report = scan(fx);

        expect(signalsOf(report, "done.md")).toEqual(["done"]);
        expect(signalsOf(report, "young.md")).toEqual([]);
        expect(signalsOf(report, "open.md")).toEqual(["open"]);
        expect(signalsOf(report, "ref.md")).toEqual([]);
    });

    test("flags a note over the budget by lines or by bytes with its size, opened or not, of any type", () => {
        const fx = fixture();
        const lines = note({ body: "row\n".repeat(40) });
        const bytes = note({ type: "feedback", body: "y".repeat(3100) });
        seed(fx.memory, { "lines.md": lines, "bytes.md": bytes, "short.md": note() });
        open(fx, "lines.md");

        const report = scan(fx);

        expect(signalsOf(report, "lines.md")).toEqual([longSignal(lines)]);
        expect(signalsOf(report, "bytes.md")).toEqual([longSignal(bytes)]);
        expect(signalsOf(report, "short.md")).toEqual([]);
    });

    test("does not flag a note exactly at the budget", () => {
        const fx = fixture();
        const base = note({ body: "" });
        seed(fx.memory, { "full.md": note({ body: "y".repeat(3072 - Buffer.byteLength(base)) }) });

        expect(statSync(join(fx.memory, "full.md")).size).toBe(3072);
        expect(scan(fx).flagged).toEqual([]);
    });

    test("reads the note budget from the hook's variables, where 0 turns a check off and junk is ignored", () => {
        const fx = fixture();
        const content = note({ body: "row\n".repeat(40) });
        seed(fx.memory, { "a.md": content });

        withEnv({ AC_MEMORY_NOTE_MAX_LINES: "0" }, () => expect(scan(fx).flagged).toEqual([]));
        withEnv({ AC_MEMORY_NOTE_MAX_LINES: "0", AC_MEMORY_NOTE_MAX_BYTES: "100" }, () => {
            expect(signalsOf(scan(fx), "a.md")).toEqual([longSignal(content)]);
        });
        withEnv({ AC_MEMORY_NOTE_MAX_LINES: "-1" }, () => expect(scan(fx).flagged).toHaveLength(1));
    });

    test("never judges a user or feedback note stale", () => {
        const fx = fixture();
        const body = "Shipped. TODO next step. `~/nonexistent-ac-memory/x.ts`";
        seed(fx.memory, {
            "u.md": note({ type: "user", days: 200, body }),
            "f.md": note({ type: "feedback", days: 200, body: "resolved `~/nonexistent-ac-memory/y.ts` pending" }),
        });

        expect(scan(fx).flagged).toEqual([]);
    });

    test("reads a top-level type and falls back to mtime without a modified field", () => {
        const fx = fixture();
        put(join(fx.memory, "a.md"), "---\nname: a\ndescription: d\ntype: project\n---\nshipped\n", 90);
        put(join(fx.memory, "MEMORY.md"), "- [A](a.md)\n");

        const flagged = scan(fx).flagged[0];

        expect(flagged?.type).toBe("project");
        expect(flagged?.ageDays).toBe(90);
        expect(flagged?.signals).toEqual(["done", "cold"]);
    });
});

describe("opened count", () => {
    test("counts Read and Bash calls in session, subagent and worktree transcripts of the last 30 days", () => {
        const fx = fixture();
        seed(fx.memory, {
            "read.md": note({ days: 100 }),
            "cold.md": note({ days: 100, body: "something else entirely" }),
        });
        const read = toolUse("t1", "Read", { file_path: `${fx.memory}/read.md` });
        put(
            join(fx.data, "s1.jsonl"),
            [
                read,
                "{ malformed /memory/read.md \"tool_use\"",
                toolUse("t2", "Edit", { file_path: `${fx.memory}/cold.md` }),
                JSON.stringify({ type: "user", message: { content: `see ${fx.memory}/cold.md` } }),
                "",
            ].join("\n"),
            1,
        );
        put(
            join(fx.data, "s1", "subagents", "agent-1.jsonl"),
            `${read}\n${toolUse("t3", "Bash", { command: `cat ${fx.memory}/read.md | wc -l` })}\n`,
            1,
        );
        put(
            join(`${fx.data}--claude-worktrees-x`, "s2.jsonl"),
            `${toolUse("t4", "Read", { file_path: `${fx.memory}/read.md` })}\n`,
            1,
        );
        put(join(fx.data, "old.jsonl"), `${toolUse("t5", "Read", { file_path: `${fx.memory}/cold.md` })}\n`, 31);

        const report = scan(fx);

        expect(signalsOf(report, "read.md")).toEqual([]);
        expect(report.flagged.map((flagged) => [flagged.file, flagged.opened, flagged.signals])).toEqual([
            ["cold.md", 0, ["cold"]],
        ]);
        expect(scan(fx, true).flagged.find((flagged) => flagged.file === "read.md")).toBeUndefined();
    });

    test("prints the number of opens on a flagged note", () => {
        const fx = fixture();
        seed(fx.memory, { "a.md": note({ body: "row\n".repeat(50) }) });
        put(join(fx.data, "s.jsonl"), `${toolUse("t1", "Read", { file_path: `${fx.memory}/a.md` })}\n`, 1);

        expect(scan(fx).flagged[0]?.opened).toBe(1);
    });
});

describe("state and work notes", () => {
    test("skips a note unchanged since mark, unless --all", () => {
        const fx = fixture();
        const long = "row\n".repeat(50);
        seed(fx.memory, { "a.md": note({ body: long }), "b.md": note({ body: `${"other\n".repeat(50)}` }) });
        open(fx, "a.md", "b.md");

        expect(mark(fx)).toBe(2);
        const state = JSON.parse(readFileSync(join(fx.data, "memory-audit.json"), "utf8")) as {
            audited_at: string;
            notes: Record<string, { sha: string; signals: string[] }>;
        };
        expect(state.audited_at).toBe(NOW.toISOString());
        expect(state.notes["a.md"]?.sha).toMatch(/^[0-9a-f]{64}$/);
        expect(state.notes["a.md"]?.signals).toEqual([longSignal(note({ body: long }))]);

        expect(scan(fx).flagged).toEqual([]);
        put(join(fx.memory, "a.md"), note({ body: `${long}changed` }));
        const report = scan(fx);
        expect(report.changed).toBe(1);
        expect(report.flagged.map((flagged) => flagged.file)).toEqual(["a.md"]);
        expect(scan(fx, true).flagged.map((flagged) => flagged.file).sort()).toEqual(["a.md", "b.md"]);
        expect(report.auditedAt).toBe(NOW.toISOString());
    });

    test("reports a dup pair when either side changed, on the unchanged older note too", () => {
        const fx = fixture();
        const shared = "gemini image queue flag stays off until the sidecar drains its backlog";
        seed(fx.memory, {
            "old.md": note({ days: 20, body: shared }),
            "other.md": note({ body: "flutter image rollback digest onboarding runner pool" }),
            "third.md": note({ body: "docker host safety never prune foreign containers" }),
        });
        mark(fx);
        put(join(fx.memory, "new.md"), note({ days: 1, body: shared }));
        put(join(fx.memory, "MEMORY.md"), "- [a](old.md) [b](new.md) [c](other.md) [d](third.md)\n");

        expect(signalsOf(scan(fx), "old.md")).toEqual(["dup:new.md"]);

        // The pair is already on record, and editing the newer side still brings it back.
        mark(fx);
        expect(scan(fx).flagged).toEqual([]);
        put(join(fx.memory, "new.md"), note({ days: 1, body: `${shared} now` }));
        expect(signalsOf(scan(fx), "old.md")).toEqual(["dup:new.md"]);
    });

    test("prints an unchanged note again when it gained cold since the mark", () => {
        const fx = fixture();
        seed(fx.memory, { "a.md": note({ days: 55 }) });
        mark(fx);

        const report = scanAt(fx, 10);

        expect(report.changed).toBe(0);
        expect(signalsOf(report, "a.md")).toEqual(["cold"]);
    });

    test("shows an unchanged note with its new signals only, so nobody judges the settled ones again", () => {
        const fx = fixture();
        const content = note({ type: "project", days: 90, body: `shipped\n${"row\n".repeat(50)}` });
        seed(fx.memory, { "a.md": content });
        withEnv({ AC_MEMORY_NOTE_MAX_LINES: "0" }, () => mark(fx));

        const report = scan(fx);

        expect(signalsOf(report, "a.md")).toEqual([longSignal(content)]);
        expect(partOf(report.flagged, 1, 1)).toEqual([]);
        expect(signalsOf(scan(fx, true), "a.md")).toEqual(["done", "cold", longSignal(content)]);
    });

    test("hides an unchanged note whose signals are all on record", () => {
        const fx = fixture();
        seed(fx.memory, { "a.md": note({ days: 90, body: "row\n".repeat(50) }) });
        mark(fx);

        expect(scanAt(fx, 10).flagged).toEqual([]);
    });

    test("does not print a settled note for becoming an orphan, but counts it", () => {
        const fx = fixture();
        seed(fx.memory, { "a.md": note() });
        mark(fx);
        put(join(fx.memory, "MEMORY.md"), "empty\n");

        const report = scan(fx);

        expect(report.orphans).toBe(1);
        expect(report.flagged).toEqual([]);
        expect(scan(fx, true).flagged[0]?.signals).toEqual(["orphan"]);
    });

    test("shows an excepted note again and refuses a name that is not a note", () => {
        const fx = fixture();
        seed(fx.memory, { "a.md": note({ days: 90 }), "b.md": note({ days: 90, body: "other words" }) });
        const mark = (except: string[]): number =>
            markAudited({ memoryDir: fx.memory, projectDir: fx.project, except, now: NOW }).marked;

        expect(() => mark(["typo.md"])).toThrow("no such note: typo.md");
        expect(existsSync(join(fx.data, "memory-audit.json"))).toBe(false);
        expect(mark(["b.md"])).toBe(1);
        expect(scan(fx).flagged.map((flagged) => flagged.file)).toEqual(["b.md"]);
    });

    test.each([
        ["truncated JSON", "{\"audited_at\": "],
        ["the older string shape", "{\"audited_at\": \"2026-12-01T00:00:00Z\", \"notes\": {\"a.md\": \"abc\"}}"],
        ["a non-object", "[]"],
    ])("treats a state file holding %s as never audited", (_label, content) => {
        const fx = fixture();
        seed(fx.memory, { "a.md": note({ days: 90 }) });
        put(join(fx.data, "memory-audit.json"), content);

        const report = scan(fx);

        expect(report.auditedAt).toBeUndefined();
        expect(report.changed).toBe(1);
        expect(report.flagged).toHaveLength(1);
    });

    test("lists only work notes older than 14 days", () => {
        const fx = fixture();
        put(join(fx.data, "work", "stale.md"), "---\ndescription: half done\n---\n", 15);
        put(join(fx.data, "work", "fresh.md"), "---\ndescription: running\n---\n", 13);

        expect(scan(fx).expiredWork).toEqual([{ file: "stale.md", ageDays: 15, description: "half done" }]);
    });

    test("writes nothing", () => {
        const fx = fixture();
        seed(fx.memory, { "a.md": note({ days: 100, body: "`gone/x.ts`" }) });
        put(join(fx.memory, "MEMORY.md"), "- [Dead](dead.md)\n");
        put(join(fx.data, "work", "stale.md"), "x", 40);
        const before = snapshot(fx.root);

        formatScan(scan(fx), 60);

        expect(snapshot(fx.root)).toEqual(before);
        expect(existsSync(join(fx.data, "memory-audit.json"))).toBe(false);
    });
});

describe("index budget", () => {
    test("reports an index past 90% of its budget, by lines or by bytes, even right after a mark", () => {
        const fx = fixture();
        put(join(fx.memory, "MEMORY.md"), "line\n".repeat(73));
        put(join(fx.memory, "_index-a.md"), "z".repeat(9217));
        put(join(fx.memory, "_index-b.md"), "line\n".repeat(72));
        mark(fx);

        expect(scan(fx).heavyIndexes).toEqual([
            { file: "MEMORY.md", lines: 73, bytes: 365, longLines: 0, overTarget: true },
            { file: "_index-a.md", lines: 1, bytes: 9217, longLines: 0, overTarget: true },
        ]);
    });

    test("reports pointer lines over 200 bytes in an index that is within its budget", () => {
        const fx = fixture();
        const pointer = "- [A](a.md) - ";
        put(join(fx.memory, "a.md"), note());
        put(
            join(fx.memory, "MEMORY.md"),
            `${pointer}${"x".repeat(200 - pointer.length)}\n${pointer}${"x".repeat(201 - pointer.length)}\n`
                + `${"prose ".repeat(50)}\n`,
        );
        put(join(fx.memory, "_index-a.md"), `${pointer}${"x".repeat(300)}\n`);

        expect(scan(fx).heavyIndexes).toMatchObject([{ file: "MEMORY.md", longLines: 1, overTarget: false }]);
    });

    test("takes the index budget from the hook's variables, in the scan and in fix-index", () => {
        const fx = fixture();
        put(join(fx.memory, "a.md"), note());
        put(join(fx.memory, "MEMORY.md"), "line\n".repeat(9));

        withEnv({ AC_MEMORY_INDEX_MAX_LINES: "9" }, () => {
            expect(scan(fx).heavyIndexes).toHaveLength(1);
            fixIndex(fx.memory);
        });
        withEnv({ AC_MEMORY_INDEX_MAX_LINES: "9", AC_MEMORY_INDEX_MAX_BYTES: "0" }, () => {
            expect(formatScan(scan(fx), 60)).toMatch(/^index MEMORY\.md 10L\/\d+B, target 8L$/m);
        });

        expect(existsSync(join(fx.memory, "_index-unsorted.md"))).toBe(true);
    });

    test("mark names every note and index still over budget", () => {
        const fx = fixture();
        const long = note({ body: "row\n".repeat(50) });
        seed(fx.memory, { "a.md": long, "b.md": note({ body: "other words" }) });
        put(join(fx.memory, "MEMORY.md"), `[a](a.md) [b](b.md)\n${"line\n".repeat(80)}`);

        const result = markAudited({ memoryDir: fx.memory, projectDir: fx.project, now: NOW });

        expect(result.marked).toBe(2);
        expect(result.overBudget).toEqual([
            `a.md ${longSignal(long).slice("long:".length)}`,
            "MEMORY.md 81L/420B, target 72L/9216B",
        ]);
    });
});

describe("formatScan", () => {
    test("prints the header, dead pointers, sorted and cut lines, and the work section", () => {
        const fx = fixture();
        const long = "row\n".repeat(50);
        const both = note({ days: 3, type: "project", body: `${long}TODO`, description: "d".repeat(150) });
        const older = note({ days: 9, body: `${"one\n".repeat(50)}` });
        const index = `- [o](older.md)\n- [n](newer.md) ${"x".repeat(200)}\n- [gone](gone.md)\n`;
        put(join(fx.memory, "both.md"), both);
        put(join(fx.memory, "older.md"), older);
        put(join(fx.memory, "newer.md"), note({ days: 4, body: `${"two\n".repeat(50)}` }));
        put(join(fx.memory, "MEMORY.md"), index);
        put(join(fx.data, "work", "w.md"), "---\ndescription: left over\n---\n", 20);
        open(fx, "both.md", "older.md", "newer.md");

        expect(formatScan(scan(fx), 2).split("\n")).toEqual([
            "notes 3, changed 3, flagged 3 (2 only long), orphans 1, last audit never, note target 36L/2764B",
            `memory ${fx.memory}`,
            `project ${fx.project}`,
            "dead pointers: MEMORY.md -> gone.md",
            `index MEMORY.md 3L/${Buffer.byteLength(index)}B, 1 lines over 200B`,
            `both.md | project | 3d | opened 1 | orphan open ${longSignal(both)} | ${"d".repeat(100)}`,
            `older.md | reference | 9d | opened 1 | ${longSignal(older)} | a description`,
            "+1 more (raise --limit)",
            "work:",
            "w.md | 20d | left over",
        ]);
    });

    test("omits the dead pointer and work lines when empty", () => {
        const fx = fixture();
        seed(fx.memory, { "a.md": note() });
        mark(fx);

        expect(formatScan(scan(fx), 60)).toBe(
            "notes 1, changed 0, flagged 0 (0 only long), orphans 0, last audit 2026-12-22, "
                + `note target 36L/2764B\nmemory ${fx.memory}\nproject ${fx.project}`,
        );
    });
});

describe("partOf", () => {
    const flag = (file: string, ...signals: string[]) => ({
        file,
        type: "project",
        ageDays: 90,
        opened: 0,
        signals,
        description: "",
    });

    test("splits the flagged notes into parts that cover each once and keep a dup pair together", () => {
        const flagged = [flag("a.md", "dup:e.md"), flag("b.md", "cold"), flag("c.md", "cold"), flag("d.md", "cold"),
            flag("e.md", "open")];

        const parts = [1, 2].map((part) => partOf(flagged, part, 2).map((note) => note.file));

        expect(parts).toEqual([["a.md", "e.md", "b.md"], ["c.md", "d.md"]]);
    });

    test("leaves out the notes that are only long, which need condensing and no judgement", () => {
        const flagged = [flag("a.md", "long:50L/900B"), flag("b.md", "orphan", "long:50L/900B"),
            flag("c.md", "cold", "long:50L/900B"), flag("d.md", "orphan"), flag("e.md", "open")];

        expect(partOf(flagged, 1, 1).map((note) => note.file)).toEqual(["c.md", "d.md", "e.md"]);
    });

    test("leaves a part empty when there are fewer notes than parts", () => {
        expect(partOf([flag("a.md", "cold")], 2, 3)).toEqual([]);
    });

    test("prints a share with its own size and none of the project's totals", () => {
        const fx = fixture();
        seed(fx.memory, { "a.md": note({ days: 90 }), "b.md": note({ days: 90, body: "other words" }) });
        put(join(fx.memory, "MEMORY.md"), "- [a](a.md)\n- [b](b.md)\n- [x](gone.md)\n");

        const lines = formatPart(scan(fx), 1, 2).split("\n");

        expect(lines[0]).toBe("share 1 of 2: 1 notes, all listed here");
        expect(lines).toHaveLength(4);
    });
});

describe("fixIndex", () => {
    test("leaves alone a note reached through a hub note, and links one only an orphan points at", () => {
        const fx = fixture();
        seed(fx.memory, {
            "hub.md": note({ body: "- [Old](old.md)" }),
            "old.md": note({ body: "[Hub](hub.md)" }),
            "lost.md": note({ body: "- [Also lost](lost-child.md)" }),
            "lost-child.md": note(),
        });
        put(join(fx.memory, "MEMORY.md"), "- [Hub](hub.md)\n");

        const added = fixIndex(fx.memory).added.map((change) => change.line);

        expect(added.filter((line) => line.includes("(old.md)"))).toEqual([]);
        expect(added).toHaveLength(2);
    });

    test("keeps a line whose dead note link sits beside a live web link", () => {
        const fx = fixture();
        const line = "- [Gone](gone.md) and the runbook [R](https://x.dev/runbook.md)\n";
        put(join(fx.memory, "MEMORY.md"), line);

        expect(fixIndex(fx.memory).removed).toEqual([]);
        expect(readFileSync(join(fx.memory, "MEMORY.md"), "utf8")).toBe(line);
    });

    test("links a name with parentheses once", () => {
        const fx = fixture();
        put(join(fx.memory, "n (1).md"), note());

        expect(fixIndex(fx.memory).added).toHaveLength(1);
        expect(fixIndex(fx.memory)).toEqual({ removed: [], added: [] });
    });

    test("removes dead lines and adds orphans to MEMORY.md, idempotently", () => {
        const fx = fixture();
        put(join(fx.memory, "kept.md"), note());
        put(join(fx.memory, "lost.md"), note({ name: "lost-note", description: "e".repeat(120) }));
        put(join(fx.memory, "bare.md"), "no frontmatter\n");
        put(
            join(fx.memory, "MEMORY.md"),
            "Intro\n- [K](kept.md) - x\n- [Gone](gone.md) - x\n- [K](kept.md) and [Gone](gone.md)\n"
                + "- [T](_index-a.md)\n",
        );
        put(join(fx.memory, "_index-a.md"), "- [Gone](gone-too.md)\n- [K](kept.md)\n");
        const topics = ["kept.md", "lost.md", "bare.md"].map((file) => readFileSync(join(fx.memory, file), "utf8"));

        const result = fixIndex(fx.memory);

        expect(result.removed).toEqual([
            { index: "MEMORY.md", line: "- [Gone](gone.md) - x" },
            { index: "_index-a.md", line: "- [Gone](gone-too.md)" },
        ]);
        expect(result.added.map((change) => change.line)).toEqual([
            "- [bare](bare.md)",
            `- [lost-note](lost.md) - ${"e".repeat(100)}`,
        ]);
        expect(readFileSync(join(fx.memory, "MEMORY.md"), "utf8")).toBe(
            "Intro\n- [K](kept.md) - x\n- [K](kept.md) and [Gone](gone.md)\n- [T](_index-a.md)\n- [bare](bare.md)\n"
                + `- [lost-note](lost.md) - ${"e".repeat(100)}\n`,
        );
        expect(readFileSync(join(fx.memory, "_index-a.md"), "utf8")).toBe("- [K](kept.md)\n");
        expect(["kept.md", "lost.md", "bare.md"].map((file) => readFileSync(join(fx.memory, file), "utf8")))
            .toEqual(topics);

        const before = snapshot(fx.memory);
        expect(fixIndex(fx.memory)).toEqual({ removed: [], added: [] });
        expect(snapshot(fx.memory)).toEqual(before);
    });

    test("puts every orphan in _index-unsorted.md when MEMORY.md would pass 72 lines", () => {
        const fx = fixture();
        put(join(fx.memory, "a.md"), note({ name: "a", description: "first" }));
        put(join(fx.memory, "b.md"), note({ name: "b", description: "second" }));
        put(join(fx.memory, "MEMORY.md"), "line\n".repeat(71));

        const result = fixIndex(fx.memory);

        const unsorted = readFileSync(join(fx.memory, "_index-unsorted.md"), "utf8");
        expect(unsorted).toBe(
            "---\nname: index-unsorted\ndescription: \"Notes not yet filed under a theme\"\nmetadata:\n"
                + "  type: reference\n---\n\n- [a](a.md) - first\n- [b](b.md) - second\n",
        );
        expect(result.added.map((change) => change.index)).toEqual([
            "_index-unsorted.md",
            "_index-unsorted.md",
            "MEMORY.md",
        ]);
        expect(readFileSync(join(fx.memory, "MEMORY.md"), "utf8")).toEndWith("](_index-unsorted.md) - "
            + "Notes not yet filed under a theme\n");
        const before = snapshot(fx.memory);
        expect(fixIndex(fx.memory)).toEqual({ removed: [], added: [] });
        expect(snapshot(fx.memory)).toEqual(before);

        put(join(fx.memory, "c.md"), note({ name: "c", description: "third" }));
        expect(fixIndex(fx.memory).added).toEqual([
            { index: "_index-unsorted.md", line: "- [c](c.md) - third" },
        ]);
        expect(readFileSync(join(fx.memory, "MEMORY.md"), "utf8").match(/_index-unsorted\.md/g)).toHaveLength(1);
    });

    test("links a sub-index no other index names, and scan reports it until then", () => {
        const fx = fixture();
        put(join(fx.memory, "a.md"), note());
        put(join(fx.memory, "MEMORY.md"), "- [Linked](_index-linked.md)\n");
        put(join(fx.memory, "_index-linked.md"), "- [Nested](_index-nested.md)\n");
        put(join(fx.memory, "_index-nested.md"), "nothing\n");
        put(join(fx.memory, "_index-lost.md"), "---\nname: lost\ndescription: \"some keywords\"\n---\n- [A](a.md)\n");

        expect(formatScan(scan(fx), 60)).toEndWith("\nunlinked index: _index-lost.md");
        expect(fixIndex(fx.memory)).toEqual({
            removed: [],
            added: [{ index: "MEMORY.md", line: "- [lost](_index-lost.md) - some keywords" }],
        });
        expect(fixIndex(fx.memory)).toEqual({ removed: [], added: [] });
        expect(scan(fx).unlinkedIndexes).toEqual([]);
    });

    test("lostPointers ignores a target that is gone or that another index took over", () => {
        const fx = fixture();
        seed(fx.memory, { "gone.md": note(), "moved.md": note(), "lost.md": note() });
        const backup = backupMemory(fx.memory, NOW);
        rmSync(join(fx.memory, "gone.md"));
        put(join(fx.memory, "MEMORY.md"), "- [T](_index-t.md)\n");
        put(join(fx.memory, "_index-t.md"), "- [Moved](moved.md)\n");

        expect(lostPointers(fx.memory, backup)).toEqual(["lost.md"]);
    });

    test("overflows on bytes too", () => {
        const fx = fixture();
        put(join(fx.memory, "a.md"), note());
        put(join(fx.memory, "MEMORY.md"), `${"z".repeat(9200)}\n`);

        fixIndex(fx.memory);

        expect(existsSync(join(fx.memory, "_index-unsorted.md"))).toBe(true);
    });
});

describe("backupMemory", () => {
    test("copies memory and work without ever overwriting an earlier backup", () => {
        const fx = fixture();
        put(join(fx.memory, "a.md"), "one");
        put(join(fx.data, "work", "w.md"), "two", 9);

        const first = backupMemory(fx.memory, NOW);
        // A restored work note must keep its age, or an expired one would come back as live.
        expect(statSync(join(first, "work", "w.md")).mtimeMs).toBe(daysAgo(9).getTime());
        put(join(fx.memory, "a.md"), "changed");
        const second = backupMemory(fx.memory, NOW);

        expect(second).not.toBe(first);
        expect(dirname(first)).toBe(join(fx.data, "memory-backups"));
        expect(readFileSync(join(first, "memory", "a.md"), "utf8")).toBe("one");
        expect(readFileSync(join(first, "work", "w.md"), "utf8")).toBe("two");
        expect(readFileSync(join(second, "memory", "a.md"), "utf8")).toBe("changed");
    });

    test("copies the notes themselves when the memory directory is a symlink", () => {
        const fx = fixture();
        const target = join(fx.root, "synced");
        put(join(target, "a.md"), "one");
        rmSync(fx.memory, { recursive: true });
        symlinkSync(target, fx.memory);

        const created = backupMemory(fx.memory, NOW);
        rmSync(join(target, "a.md"));

        expect(readFileSync(join(created, "memory", "a.md"), "utf8")).toBe("one");
    });

    test("copies memory alone when there is no work directory", () => {
        const fx = fixture();
        put(join(fx.memory, "a.md"), "one");

        const created = backupMemory(fx.memory, NOW);

        expect(readdirSync(created)).toEqual(["memory"]);
    });
});

describe("ac memory command", () => {
    function run(args: readonly string[], env: Record<string, string> = {}) {
        const result = Bun.spawnSync(["bun", join(import.meta.dir, "index.ts"), "memory", ...args], {
            env: { ...process.env, ...env },
        });

        return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
    }

    test.each(["scan", "backup", "fix-index", "mark"])("%s exits 2 on a missing memory directory", (command) => {
        const missing = join(tempDir(), "memory");

        const result = run([command, "--memory-dir", missing]);

        expect(result.code).toBe(2);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe(`ac memory: no memory directory at ${missing}\n`);
    });

    test("resolves the memory directory from --dir under the configured projects root", () => {
        const config = tempDir();
        const project = tempDir();
        const memory = join(config, "projects", project.replace(/[^A-Za-z0-9]/g, "-"), "memory");
        put(join(memory, "a.md"), "body\n");

        const result = run(["scan", "--dir", project], { CLAUDE_CONFIG_DIR: config });

        expect(result.code).toBe(0);
        expect(result.stdout).toStartWith(
            "notes 1, changed 1, flagged 1 (0 only long), orphans 1, last audit never, note target 36L/2764B\n"
                + `memory ${memory}\nproject ${project}\na.md | `,
        );
    });

    test("mark prints what is still over budget, and nothing about it when all fits", () => {
        const fx = fixture();
        const long = note({ body: "row\n".repeat(50) });
        seed(fx.memory, { "a.md": long });
        const args = ["mark", "--memory-dir", fx.memory, "--dir", fx.project];

        expect(run(args).stdout).toBe(
            "marked 1 notes as audited\nstill over budget or target:\n"
                + `a.md ${longSignal(long).slice("long:".length)}\n`,
        );
        put(join(fx.memory, "a.md"), note());
        expect(run(args).stdout).toBe("marked 1 notes as audited\n");
    });

    test("fix-index --before names the pointers lost since the backup and refuses a directory that is none", () => {
        const fx = fixture();
        seed(fx.memory, { "hub.md": note({ body: "[Kept](kept.md)" }), "kept.md": note() });
        const backup = backupMemory(fx.memory, NOW);
        put(join(fx.memory, "MEMORY.md"), "- [Hub](hub.md)\n");
        const args = ["fix-index", "--memory-dir", fx.memory, "--before"];

        expect(run([...args, backup]).stdout).toBe("nothing to change\nlost pointer: kept.md\n");
        const wrong = run([...args, fx.root]);
        expect(wrong.code).toBe(2);
        expect(wrong.stderr).toBe(`ac memory: no backup at ${fx.root}\n`);
    });
});
