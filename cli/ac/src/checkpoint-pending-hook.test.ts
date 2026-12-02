import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// lib/checkpoint-pending.sh decides whether the turn that is ending just scheduled a checkpoint
// (the mod tool that compacts the session after the turn and resumes it). Every Stop guard allows
// that stop, so the contract is pinned here once through the function, and once more through the
// announce guard, which has no test file of its own.
const HOOKS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "plugins", "ac", "hooks");
const LIB = join(HOOKS, "lib", "checkpoint-pending.sh");
const ANNOUNCE = join(HOOKS, "stop-guard-announce.sh");

const TOOL = "mcp__ac-checkpoint__checkpoint";
const SCHEDULED = "Checkpoint scheduled: the session compacts after this turn and resumes.";

let root: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ac-checkpoint-pending-"));
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

function toolUse(id: string, name: string = TOOL): string {
    return JSON.stringify({
        type: "assistant",
        message: { role: "assistant", content: [{ type: "tool_use", id, name, input: {} }] },
    });
}

function toolResult(id: string, content: unknown): string {
    return JSON.stringify({
        type: "user",
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] },
    });
}

function typedPrompt(content: unknown, extra: Record<string, unknown> = {}): string {
    return JSON.stringify({ type: "user", message: { role: "user", content }, ...extra });
}

function compactBoundary(): string {
    return JSON.stringify({ type: "system", subtype: "compact_boundary" });
}

function writeTranscript(lines: string[]): string {
    const path = join(root, "session.jsonl");
    writeFileSync(path, `${lines.join("\n")}\n`);

    return path;
}

function scheduled(id = "toolu_cp"): string[] {
    return [toolUse(id), toolResult(id, SCHEDULED)];
}

function pending(transcript: string): boolean {
    const result = Bun.spawnSync(["sh", "-c", '. "$1"; ac_checkpoint_pending "$2"', "sh", LIB, transcript]);

    return result.exitCode === 0;
}

describe("ac_checkpoint_pending", () => {
    test("a scheduled result as the last tool result is pending", () => {
        expect(pending(writeTranscript(scheduled()))).toBe(true);
    });

    test("a string and an array of text blocks both carry the result", () => {
        const asArray = [{ type: "text", text: SCHEDULED }];

        expect(pending(writeTranscript([toolUse("toolu_cp"), toolResult("toolu_cp", SCHEDULED)]))).toBe(true);
        expect(pending(writeTranscript([toolUse("toolu_cp"), toolResult("toolu_cp", asArray)]))).toBe(true);
    });

    test("No checkpoint needed and Checkpoint not now results are not pending", () => {
        const refusals = ["No checkpoint needed: the context is small.", "Checkpoint not now: a worker is running."];

        for (const text of refusals) {
            expect(pending(writeTranscript([toolUse("toolu_cp"), toolResult("toolu_cp", text)]))).toBe(false);
        }
    });

    test("another tool's later result cancels it", () => {
        const lines = [...scheduled(), toolUse("toolu_bash", "Bash"), toolResult("toolu_bash", "ok")];

        expect(pending(writeTranscript(lines))).toBe(false);
    });

    test("a scheduled text from some other tool is not a checkpoint", () => {
        const lines = [toolUse("toolu_x", "Bash"), toolResult("toolu_x", SCHEDULED)];

        expect(pending(writeTranscript(lines))).toBe(false);
    });

    test("a later typed prompt cancels it, as a string or as a text block", () => {
        expect(pending(writeTranscript([...scheduled(), typedPrompt("go on")]))).toBe(false);
        expect(pending(writeTranscript([...scheduled(), typedPrompt([{ type: "text", text: "go on" }])]))).toBe(false);
    });

    test("a later injected isMeta user record does not cancel it", () => {
        const lines = [...scheduled(), typedPrompt("<system-reminder>note</system-reminder>", { isMeta: true })];

        expect(pending(writeTranscript(lines))).toBe(true);
    });

    test("a later compact_boundary cancels it", () => {
        expect(pending(writeTranscript([...scheduled(), compactBoundary()]))).toBe(false);
    });

    test("an old scheduled checkpoint followed by a prompt and fresh work is not pending", () => {
        const lines = [
            ...scheduled(),
            compactBoundary(),
            typedPrompt("continue"),
            toolUse("toolu_b", "Bash"),
            toolResult("toolu_b", "ok"),
        ];

        expect(pending(writeTranscript(lines))).toBe(false);
    });

    test("a missing, empty or unreadable transcript is not pending", () => {
        const unreadable = join(root, "unreadable.jsonl");
        writeFileSync(unreadable, `${scheduled().join("\n")}\n`);
        chmodSync(unreadable, 0o000);

        expect(pending(join(root, "missing.jsonl"))).toBe(false);
        expect(pending("")).toBe(false);
        expect(pending(writeTranscript([]))).toBe(false);
        if (process.getuid?.() !== 0) {
            expect(pending(unreadable)).toBe(false);
        }
    });

    test("only the last 300 lines are read", () => {
        const filler = Array.from({ length: 300 }, () => typedPrompt("x", { isMeta: true }));

        expect(pending(writeTranscript([...scheduled(), ...filler]))).toBe(false);
    });
});

describe("stop-guard-announce.sh", () => {
    // A fake `claude` that always judges the ending a premature stop, so the guard blocks unless an
    // earlier gate lets the stop through.
    function runAnnounce(transcript: string): { exitCode: number; stdout: string } {
        const bin = join(root, "bin");
        mkdirSync(bin, { recursive: true });
        const claude = join(bin, "claude");
        writeFileSync(claude, `#!/bin/sh\ncat >/dev/null\nprintf '%s' '{"structured_output":{"ok":false}}'\n`);
        chmodSync(claude, 0o755);
        const scratch = join(root, "tmp");
        mkdirSync(scratch, { recursive: true });

        const result = Bun.spawnSync(["sh", ANNOUNCE], {
            stdin: Buffer.from(
                JSON.stringify({
                    hook_event_name: "Stop",
                    session_id: "sess-announce-1",
                    cwd: join(root, "project"),
                    transcript_path: transcript,
                    stop_hook_active: false,
                    background_tasks: [],
                    last_assistant_message: "I fixed the first file.\n\nNow I am moving on to the second file.",
                }),
            ),
            env: {
                ...process.env,
                PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
                TMPDIR: scratch,
                CLAUDE_CODE_ENTRYPOINT: "cli",
                ANTHROPIC_BASE_URL: "",
                AC_ANNOUNCE_JUDGE: "",
            },
        });

        return { exitCode: result.exitCode, stdout: result.stdout.toString() };
    }

    test("a premature ending blocks, and a scheduled checkpoint at the end of the transcript lets it through", () => {
        const blocked = runAnnounce(writeTranscript([typedPrompt("do both files")]));

        expect(blocked.exitCode).toBe(0);
        expect(blocked.stdout).toContain("additionalContext");

        const allowed = runAnnounce(writeTranscript([typedPrompt("do both files"), ...scheduled()]));

        expect(allowed).toEqual({ exitCode: 0, stdout: "" });
    });
});
