import { afterEach, beforeEach, expect, test } from "bun:test";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// session-start-work-notes.sh tells a new session about unfinished work (work notes beside the project's
// auto memory) and tells the user, through systemMessage only, that a memory audit is due.
const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "plugins", "ac");
const HOOK = join(PLUGIN, "hooks", "session-start-work-notes.sh");

const SESSION = "sess-wn-1";
const DAY = 24 * 3600;

let root: string;
let project: string;
let projects: string;
let projectDir: string;

function keyOf(path: string): string {
    return path.replace(/[^A-Za-z0-9]/g, "-");
}

beforeEach(() => {
    // realpath: git answers with resolved paths and macOS puts the temp directory behind a symlink.
    root = realpathSync(mkdtempSync(join(tmpdir(), "ac-work-notes-")));
    project = join(root, "project");
    mkdirSync(project);
    projects = join(root, "config", "projects");
    projectDir = join(projects, keyOf(project));
    mkdirSync(projectDir, { recursive: true });
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

interface RunOptions {
    source?: string;
    session?: string;
    cwd?: string;
    transcript?: string | null;
    env?: Record<string, string>;
}

function runHook(options: RunOptions = {}): string {
    const transcript =
        options.transcript === undefined ? join(projectDir, `${SESSION}.jsonl`) : options.transcript;
    const result = Bun.spawnSync(["sh", HOOK], {
        stdin: Buffer.from(
            JSON.stringify({
                hook_event_name: "SessionStart",
                session_id: options.session ?? SESSION,
                cwd: options.cwd ?? project,
                source: options.source ?? "startup",
                ...(transcript === null ? {} : { transcript_path: transcript }),
            }),
        ),
        // bun test reads dates in UTC, so the hook has to print its date in UTC too.
        env: {
            ...process.env,
            TZ: "UTC",
            AC_WORK_NOTES: "",
            AC_MEMORY_REMINDER: "",
            CLAUDE_CODE_ENTRYPOINT: "cli",
            ...options.env,
        },
    });
    expect(result.exitCode).toBe(0);

    return result.stdout.toString();
}

interface HookOutput {
    systemMessage?: string;
    hookSpecificOutput?: { hookEventName: string; additionalContext: string };
}

function context(stdout: string): string {
    const output = JSON.parse(stdout) as HookOutput;
    expect(output.hookSpecificOutput?.hookEventName).toBe("SessionStart");

    return output.hookSpecificOutput?.additionalContext ?? "";
}

function age(path: string, seconds: number): void {
    const when = new Date(Date.now() - seconds * 1000);
    utimesSync(path, when, when);
}

function writeNote(topic: string, description: string, body = "", ageSeconds = 0, dir = projectDir): string {
    mkdirSync(join(dir, "work"), { recursive: true });
    const path = join(dir, "work", `${topic}.md`);
    writeFileSync(path, `---\ndescription: ${description}\n---\n${body}`);
    age(path, ageSeconds);

    return path;
}

function writeOwner(topic: string, session: string): void {
    mkdirSync(join(projectDir, "work", ".owners"), { recursive: true });
    writeFileSync(join(projectDir, "work", ".owners", `${topic}.md`), session);
}

function writeMemory(count: number, ageSeconds = 0, prefix = "note"): void {
    mkdirSync(join(projectDir, "memory"), { recursive: true });
    for (let i = 0; i < count; i++) {
        const path = join(projectDir, "memory", `${prefix}-${i}.md`);
        writeFileSync(path, `fact ${i}\n`);
        age(path, ageSeconds);
    }
}

function writeStamp(name: string, ageSeconds: number): string {
    const path = join(projectDir, name);
    writeFileSync(path, "");
    age(path, ageSeconds);

    return path;
}

function localDate(path: string): string {
    return statSync(path).mtime.toISOString().slice(0, 10);
}

test("a project with no notes and no due audit prints nothing", () => {
    expect(runHook()).toBe("");
    expect(runHook({ source: "compact" })).toBe("");
});

test("an unparseable or empty payload fails open", () => {
    for (const stdin of ["not json", ""]) {
        const result = Bun.spawnSync(["sh", HOOK], { stdin: Buffer.from(stdin) });

        expect(result.exitCode).toBe(0);
        expect(result.stdout.toString()).toBe("");
    }
});

test("live notes are listed newest first under a heading naming the work directory", () => {
    writeNote("older", "\"second state\"", "", 3 * DAY);
    writeNote("newer", "first state", "", 60);

    const lines = context(runHook()).split("\n");

    expect(lines[0]).toContain(join(projectDir, "work"));
    expect(lines.slice(1)).toEqual(["- newer: first state (0d ago)", "- older: second state (3d ago)"]);
});

test("a note older than 14 days is not listed, and alone it prints nothing", () => {
    writeNote("stale", "forgotten", "", 15 * DAY);

    expect(runHook()).toBe("");

    writeNote("fresh", "current", "", 13 * DAY);
    const text = context(runHook());

    expect(text).toContain("- fresh: current (13d ago)");
    expect(text).not.toContain("stale");
});

test("more than five live notes are counted on a last line", () => {
    for (let i = 0; i < 7; i++) {
        writeNote(`topic-${i}`, `state ${i}`, "", i * 3600);
    }

    const lines = context(runHook()).split("\n");

    expect(lines).toHaveLength(7);
    expect(lines[5]).toStartWith("- topic-4:");
    expect(lines[6]).toBe("- +2 more");
});

test("a description is cut to 160 characters and stays literal text", () => {
    writeNote("long", "ğ".repeat(200));
    writeNote("shell", "$(touch pwned) `id` \"quoted\"", "", 60);

    const text = context(runHook());

    expect(text).toContain(`- long: ${"ğ".repeat(160)} (0d ago)`);
    expect(text).toContain("- shell: $(touch pwned) `id` \"quoted\" (0d ago)");
    expect(existsSync(join(project, "pwned"))).toBe(false);
});

test("on compact, the body of a note this session owns follows the list", () => {
    writeNote("mine", "state", "BODY-MINE\nsecond line\n");
    writeNote("theirs", "state", "BODY-THEIRS\n");
    writeOwner("mine", SESSION);
    writeOwner("theirs", "sess-other");

    const text = context(runHook({ source: "compact" }));

    expect(text).toContain("BODY-MINE\nsecond line");
    expect(text).not.toContain("BODY-THEIRS");
    expect(text).not.toContain("description:");

    expect(context(runHook({ source: "startup" }))).not.toContain("BODY-MINE");
    expect(context(runHook({ source: "clear" }))).not.toContain("BODY-MINE");
});

test("owned bodies share a 3000 character cap, and each cut names its file", () => {
    const first = writeNote("first", "state", "a".repeat(2500), 60);
    const second = writeNote("second", "state", "b".repeat(2500), 120);
    const third = writeNote("third", "state", "c".repeat(100), 180);
    for (const topic of ["first", "second", "third"]) {
        writeOwner(topic, SESSION);
    }

    const text = context(runHook({ source: "compact" }));

    expect(text).toContain("a".repeat(2500));
    expect(text).toContain("b".repeat(500));
    expect(text).not.toContain("b".repeat(501));
    expect(text).not.toContain("c".repeat(100));
    expect(text).not.toContain(`read ${first}`);
    expect(text).toContain(`read ${second}`);
    expect(text).toContain(`read ${third}`);
});

test("AC_WORK_NOTES=0 turns off the list and the bodies, not the reminder", () => {
    writeNote("mine", "state", "BODY-MINE\n");
    writeOwner("mine", SESSION);
    expect(runHook({ source: "compact", env: { AC_WORK_NOTES: "0" } })).toBe("");

    writeMemory(20);
    const output = JSON.parse(runHook({ env: { AC_WORK_NOTES: "0" } })) as HookOutput;

    expect(output.systemMessage).toContain("20 notes, never audited");
    expect(output.hookSpecificOutput).toBeUndefined();
});

test("twenty notes and no audit remind the user once, then stay silent", () => {
    writeMemory(20);

    const output = JSON.parse(runHook()) as HookOutput;

    expect(output).toEqual({
        systemMessage: "Memory audit suggested: 20 notes, never audited. Run /ac:memory.",
    });
    expect(existsSync(join(projectDir, "memory-audit-reminded"))).toBe(true);
    expect(runHook()).toBe("");
});

test("a headless run neither shows the reminder nor uses it up", () => {
    writeMemory(20);

    expect(runHook({ env: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" } })).toBe("");
    expect(existsSync(join(projectDir, "memory-audit-reminded"))).toBe(false);
});

test("a path outside the basic plane gets the key Claude Code gives it", () => {
    const cwd = join(root, "\u{1F4C1}app");
    mkdirSync(cwd);
    writeNote("release", "waits on review", "", 0, join(projects, keyOf(cwd)));

    expect(context(runHook({ cwd }))).toContain("- release: waits on review");
});

test("the index and sub-index files do not count toward the twenty", () => {
    writeMemory(19);
    writeFileSync(join(projectDir, "memory", "MEMORY.md"), "- pointer\n");
    writeFileSync(join(projectDir, "memory", "_index-hooks.md"), "- pointer\n");

    expect(runHook()).toBe("");
});

test("only notes newer than an audit over 30 days old count, and the message carries its date", () => {
    const audit = writeStamp("memory-audit.json", 40 * DAY);
    writeMemory(19, DAY);
    writeMemory(5, 50 * DAY, "old");

    expect(runHook()).toBe("");

    writeMemory(1, DAY, "extra");

    expect((JSON.parse(runHook()) as HookOutput).systemMessage).toBe(
        `Memory audit suggested: 20 notes changed since ${localDate(audit)}. Run /ac:memory.`,
    );
});

test("a recent audit, a recent reminder, a non-startup source or the off switch keep the reminder quiet", () => {
    writeMemory(20);

    const audit = writeStamp("memory-audit.json", 29 * DAY);
    age(join(projectDir, "memory", "note-0.md"), 0);
    expect(runHook()).toBe("");
    rmSync(audit);

    const stamp = writeStamp("memory-audit-reminded", 6 * DAY);
    expect(runHook()).toBe("");
    rmSync(stamp);

    expect(runHook({ source: "compact" })).toBe("");
    expect(runHook({ source: "clear" })).toBe("");
    expect(runHook({ env: { AC_MEMORY_REMINDER: "0" } })).toBe("");
    expect(existsSync(stamp)).toBe(false);

    writeStamp("memory-audit-reminded", 8 * DAY);
    expect(runHook()).toContain("Memory audit suggested");
    expect(Date.now() - statSync(stamp).mtimeMs).toBeLessThan(DAY * 1000);
});

test("notes and a due audit share one JSON object", () => {
    writeNote("mine", "state");
    writeMemory(20);

    const output = JSON.parse(runHook()) as HookOutput;

    expect(output.systemMessage).toContain("Memory audit suggested");
    expect(output.hookSpecificOutput?.additionalContext).toContain("- mine: state (0d ago)");
});

test("a git worktree session reads the notes of the main project", () => {
    const git = (...args: string[]): void => {
        const result = Bun.spawnSync(["git", "-C", project, ...args], {
            env: {
                ...process.env,
                GIT_AUTHOR_NAME: "test",
                GIT_AUTHOR_EMAIL: "test@example.invalid",
                GIT_COMMITTER_NAME: "test",
                GIT_COMMITTER_EMAIL: "test@example.invalid",
                GIT_CONFIG_GLOBAL: "/dev/null",
            },
        });
        expect(result.exitCode).toBe(0);
    };
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "init");
    const worktree = join(root, "worktree");
    git("worktree", "add", "-q", worktree);
    mkdirSync(join(worktree, "sub"));
    writeNote("shared", "from the main project");

    const transcript = join(projects, keyOf(worktree), `${SESSION}.jsonl`);

    for (const cwd of [worktree, join(worktree, "sub")]) {
        expect(context(runHook({ cwd, transcript }))).toContain("- shared: from the main project");
    }
});

test("each non-ASCII character of the root becomes one dash in the key", () => {
    const cwd = join(root, "çalışma alanı");
    mkdirSync(cwd);
    writeNote("topic", "state", "", 0, join(projects, keyOf(cwd)));

    expect(context(runHook({ cwd }))).toContain("- topic: state");
});

test("without a transcript path the projects directory comes from CLAUDE_CONFIG_DIR", () => {
    writeNote("topic", "state");

    expect(context(runHook({ transcript: null, env: { CLAUDE_CONFIG_DIR: join(root, "config") } }))).toContain(
        "- topic: state",
    );
});

test("hooks.json registers the script on startup, clear and compact", () => {
    const parsed = JSON.parse(readFileSync(join(PLUGIN, "hooks", "hooks.json"), "utf8")) as {
        hooks: { SessionStart: { matcher?: string; hooks: { command: string }[] }[] };
    };
    const groups = parsed.hooks.SessionStart.filter((group) =>
        group.hooks.some((hook) => hook.command.endsWith("/hooks/session-start-work-notes.sh")),
    );

    expect(groups.map((group) => group.matcher)).toEqual(["startup|clear|compact"]);
});
