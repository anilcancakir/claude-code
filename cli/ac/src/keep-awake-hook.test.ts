import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The hook drives macOS caffeinate, so the suite runs only where /usr/bin/caffeinate exists. Each
// test spawns `sh <hook>` straight from bun. Under a claude session the hook binds the assertion to
// that claude ancestor, elsewhere to its parent, this test process; either way runHook caps it at
// 30 seconds, so a caffeinate a killed run leaves behind does not hold the Mac awake for long.
const HOOK = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "..",
    "plugins",
    "ac",
    "hooks",
    "stop-keep-awake.sh",
);
const SESSION = "keep-awake-test-session";
const HAS_CAFFEINATE = existsSync("/usr/bin/caffeinate");
const GONE_WAIT_MILLIS = 2_000;

let scratch: string;
let markerDir: string;
let spawned: Bun.Subprocess[];

beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "ac-keep-awake-"));
    markerDir = join(scratch, "ac-keep-awake");
    spawned = [];
});

afterEach(() => {
    for (const marker of markers()) {
        killQuietly(Number(readFileSync(marker, "utf8").trim()));
    }
    for (const proc of spawned) {
        proc.kill("SIGKILL");
    }
    rmSync(scratch, { recursive: true, force: true });
});

function killQuietly(pid: number): void {
    if (!Number.isInteger(pid) || pid <= 1) return;
    try {
        process.kill(pid, "SIGKILL");
    } catch {
        // Already gone, which is what a passing test leaves behind.
    }
}

function markers(): string[] {
    if (!existsSync(markerDir)) return [];

    return readdirSync(markerDir)
        .filter((name) => name.startsWith(`${SESSION}.`) && name.endsWith(".pid"))
        .map((name) => join(markerDir, name));
}

function runHook(payload: Record<string, unknown>, env: Record<string, string> = {}): number {
    const result = Bun.spawnSync(["/bin/sh", HOOK], {
        stdin: Buffer.from(JSON.stringify(payload)),
        env: {
            ...process.env,
            TMPDIR: scratch,
            AC_KEEP_AWAKE: "",
            AC_KEEP_AWAKE_SECONDS: "30",
            ...env,
        },
    });

    return result.exitCode;
}

function stop(backgroundTasks: unknown[], env: Record<string, string> = {}): number {
    return runHook(
        {
            hook_event_name: "Stop",
            session_id: SESSION,
            background_tasks: backgroundTasks,
        },
        env,
    );
}

function commandOf(pid: number): string {
    const result = Bun.spawnSync(["ps", "-ww", "-o", "args=", "-p", String(pid)]);

    return result.stdout.toString().trim();
}

// A SIGTERM'd orphan can still show in ps until launchd reaps it.
async function expectGone(pid: number): Promise<void> {
    const deadline = Date.now() + GONE_WAIT_MILLIS;
    while (commandOf(pid) !== "" && Date.now() < deadline) {
        await Bun.sleep(50);
    }
    expect(commandOf(pid)).toBe("");
}

function heldMarker(): string {
    const found = markers();
    expect(found).toHaveLength(1);

    return found[0] ?? "";
}

function heldPid(): number {
    return Number(readFileSync(heldMarker(), "utf8").trim());
}

const SUBAGENT = {
    id: "a1",
    type: "subagent",
};

describe.skipIf(!HAS_CAFFEINATE)("stop-keep-awake.sh", () => {
    test("a Stop with a background subagent holds caffeinate -i bound to the owning process", () => {
        expect(stop([SUBAGENT], { AC_KEEP_AWAKE_SECONDS: "" })).toBe(0);

        const args = commandOf(heldPid());
        expect(args).toStartWith("/usr/bin/caffeinate -i -w ");
        expect(args).toEndWith("-t 21600");

        const owner = Number(/-w (\d+)/.exec(args)?.[1]);
        expect(heldMarker()).toEndWith(`${SESSION}.${owner}.pid`);
        expect(owner === process.pid || /^(\S*\/)?claude( |$)/.test(commandOf(owner))).toBe(true);
    });

    test("a background shell that ends on its own counts, a dev server does not", () => {
        expect(stop([{ id: "b1", type: "shell", command: "npm run dev" }])).toBe(0);
        expect(markers()).toEqual([]);

        expect(stop([{ id: "b2", type: "shell", command: "sleep 150" }])).toBe(0);
        expect(commandOf(heldPid())).toStartWith("/usr/bin/caffeinate -i -w ");
    });

    test("a Stop with nothing in flight releases the assertion", async () => {
        stop([SUBAGENT]);
        const pid = heldPid();

        expect(stop([])).toBe(0);
        expect(markers()).toEqual([]);
        await expectGone(pid);
    });

    test("a Stop whose count cannot be read releases the assertion", async () => {
        stop([SUBAGENT]);
        const pid = heldPid();

        expect(runHook({ hook_event_name: "Stop", session_id: SESSION, background_tasks: "garbled" })).toBe(0);
        expect(markers()).toEqual([]);
        await expectGone(pid);
    });

    test("a second Stop with work replaces the assertion, restarting its cap", async () => {
        stop([SUBAGENT]);
        const first = heldPid();

        stop([SUBAGENT]);
        const second = heldPid();

        expect(second).not.toBe(first);
        await expectGone(first);
        expect(commandOf(second)).toStartWith("/usr/bin/caffeinate -i -w ");
    });

    test("SessionEnd releases the assertion", async () => {
        stop([SUBAGENT]);
        const pid = heldPid();

        expect(runHook({ hook_event_name: "SessionEnd", session_id: SESSION, reason: "prompt_input_exit" })).toBe(0);
        expect(markers()).toEqual([]);
        await expectGone(pid);
    });

    test("a marker naming a process this hook did not start is dropped without killing it", () => {
        stop([SUBAGENT]);
        const marker = heldMarker();
        killQuietly(heldPid());

        const bystanders = [
            Bun.spawn(["sleep", "30"]),
            Bun.spawn(["/usr/bin/caffeinate", "-i", "-t", "30"]),
        ];
        spawned.push(...bystanders);

        for (const bystander of bystanders) {
            writeFileSync(marker, `${bystander.pid}\n`);

            expect(stop([])).toBe(0);
            expect(existsSync(marker)).toBe(false);
            expect(commandOf(bystander.pid)).not.toBe("");
        }
    });

    test("AC_KEEP_AWAKE_SECONDS sets the cap", () => {
        stop([SUBAGENT], { AC_KEEP_AWAKE_SECONDS: "120" });

        expect(commandOf(heldPid())).toEndWith("-t 120");
    });

    test("the assertion runs from /, not the session's working directory", () => {
        stop([SUBAGENT]);
        const result = Bun.spawnSync(["lsof", "-a", "-p", String(heldPid()), "-d", "cwd", "-Fn"]);

        expect(result.stdout.toString()).toContain("\nn/\n");
    });

    test("AC_KEEP_AWAKE=0, an unsafe session id and an unreadable payload hold nothing", () => {
        expect(stop([SUBAGENT], { AC_KEEP_AWAKE: "0" })).toBe(0);
        expect(markers()).toEqual([]);

        expect(runHook({ hook_event_name: "Stop", session_id: "../escape", background_tasks: [SUBAGENT] })).toBe(0);
        expect(existsSync(markerDir)).toBe(false);

        const garbled = Bun.spawnSync(["/bin/sh", HOOK], {
            stdin: Buffer.from("not json"),
            env: {
                ...process.env,
                TMPDIR: scratch,
            },
        });
        expect(garbled.exitCode).toBe(0);
        expect(existsSync(markerDir)).toBe(false);
    });
});
