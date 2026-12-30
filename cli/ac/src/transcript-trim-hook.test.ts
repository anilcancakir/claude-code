import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// A stand-in `node` first on PATH records its arguments, so no test starts the real trim.
const HOOK = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "..",
    "plugins",
    "ac",
    "hooks",
    "session-transcript-trim.sh",
);

let scratch = "";
let project = "";

beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "ac-transcript-trim-hook-"));
    project = join(scratch, "projects", "-work-my app");
    mkdirSync(project, { recursive: true });
    mkdirSync(join(scratch, "bin"));
    writeFileSync(join(scratch, "bin", "node"), `#!/bin/sh\nshift\nprintf '%s|' "$@" >> "${scratch}/calls"\necho >> "${scratch}/calls"\n`);
    chmodSync(join(scratch, "bin", "node"), 0o755);
});

afterEach(() => {
    rmSync(scratch, { force: true, recursive: true });
});

function runHook(event: string, days: string | undefined, payload: Record<string, unknown> = {}): string[] {
    const env: Record<string, string | undefined> = {
        ...process.env,
        PATH: `${join(scratch, "bin")}${delimiter}${process.env["PATH"] ?? ""}`,
        TMPDIR: scratch,
        AC_TRANSCRIPT_TRIM_DAYS: days,
    };
    const result = Bun.spawnSync(["/bin/sh", HOOK], {
        stdin: Buffer.from(JSON.stringify({
            hook_event_name: event,
            session_id: "s",
            transcript_path: join(project, "s.jsonl"),
            ...payload,
        })),
        env,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toBe("");
    const calls = join(scratch, "calls");
    return existsSync(calls) ? readFileSync(calls, "utf8").trimEnd().split("\n") : [];
}

test("trims the project that holds the session's transcript", () => {
    expect(runHook("SessionStart", "14")).toEqual([`transcript|trim|--project|${project}|--days|14|--session|s|--detach|`]);
});

test.each([undefined, "", "0", "007", "x", "-3", "1.5"])("stays off with AC_TRANSCRIPT_TRIM_DAYS=%p", (days) => {
    expect(runHook("SessionStart", days)).toEqual([]);
});

test("runs on every start, and on a Stop only once in 6 hours", () => {
    expect(runHook("Stop", "14")).toHaveLength(1);
    expect(runHook("Stop", "14")).toHaveLength(1);
    expect(runHook("SessionStart", "14")).toHaveLength(2);

    const stamp = readdirSync(scratch).find((name) => name.endsWith(".stamp")) ?? "";
    const old = new Date(Date.now() - 7 * 3_600_000);
    utimesSync(join(scratch, stamp), old, old);
    expect(runHook("Stop", "14")).toHaveLength(3);
});

test("does nothing without a session or a transcript folder", () => {
    expect(runHook("SessionStart", "14", { session_id: undefined })).toEqual([]);
    expect(runHook("SessionStart", "14", { transcript_path: join(scratch, "gone", "s.jsonl") })).toEqual([]);
    expect(runHook("SessionStart", "14", { transcript_path: undefined })).toEqual([]);
});
