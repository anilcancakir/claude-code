import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// A fork re-reads the whole parent context on every call, so the hook denies one spawned from a
// main thread over 150k tokens. Everything else, including any input it cannot judge, passes silently.
const HOOK = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "..",
    "plugins",
    "ac",
    "hooks",
    "pretooluse-fork-guard.sh",
);

let scratch: string;

beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "ac-fork-guard-"));
});

afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
});

interface HookResult {
    exitCode: number;
    stdout: string;
}

interface Usage {
    input: number;
    cacheRead: number;
    cacheCreation: number;
}

const SILENT: HookResult = { exitCode: 0, stdout: "" };

function assistantLine(usage: Usage, isSidechain = false): string {
    return JSON.stringify({
        type: "assistant",
        isSidechain,
        message: {
            usage: {
                input_tokens: usage.input,
                cache_read_input_tokens: usage.cacheRead,
                cache_creation_input_tokens: usage.cacheCreation,
                output_tokens: 10,
            },
        },
    });
}

function transcript(lines: string[]): string {
    const path = join(scratch, "transcript.jsonl");
    writeFileSync(path, `${lines.join("\n")}\n`);

    return path;
}

function transcriptWithContext(total: number): string {
    return transcript([assistantLine({ input: 5, cacheRead: total - 1005, cacheCreation: 1000 })]);
}

function runRaw(stdin: string, env: Record<string, string> = {}): HookResult {
    const result = Bun.spawnSync(["sh", HOOK], {
        stdin: Buffer.from(stdin),
        env: { ...process.env, TMPDIR: scratch, AC_FORK_GUARD: "", ...env },
    });

    return { exitCode: result.exitCode, stdout: result.stdout.toString() };
}

function runHook(
    transcriptPath: string,
    options: { subagentType?: string; agentId?: string; env?: Record<string, string> } = {},
): HookResult {
    const { subagentType = "fork", agentId, env = {} } = options;
    const payload = {
        hook_event_name: "PreToolUse",
        transcript_path: transcriptPath,
        ...(agentId === undefined ? {} : { agent_type: "ac:plan-worker-senior", agent_id: agentId }),
        tool_name: "Agent",
        tool_input: { subagent_type: subagentType, prompt: "do the thing" },
    };

    return runRaw(JSON.stringify(payload), env);
}

function parseReason(result: HookResult): string {
    expect(result.exitCode).toBe(0);
    const output = JSON.parse(result.stdout) as {
        hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string };
    };
    expect(output.hookSpecificOutput.hookEventName).toBe("PreToolUse");
    expect(output.hookSpecificOutput.permissionDecision).toBe("deny");

    return output.hookSpecificOutput.permissionDecisionReason;
}

describe("a fork from the main thread", () => {
    test("over 150k tokens is denied and the reason names the context, the extra cost and the way out", () => {
        const reason = parseReason(runHook(transcriptWithContext(380_000)));

        expect(reason).toContain("380k tokens");
        expect(reason).toContain("$0.07");
        expect(reason).toContain("ac:plan-worker-");
        expect(reason).toContain("SendMessage");
        expect(reason).toContain("AC_FORK_GUARD=0");
    });

    test("sums input, cache read and cache creation tokens", () => {
        const path = transcript([assistantLine({ input: 50_000, cacheRead: 60_000, cacheCreation: 50_001 })]);

        expect(parseReason(runHook(path))).toContain("160k tokens");
    });

    test("at exactly 150k tokens is allowed", () => {
        expect(runHook(transcriptWithContext(150_000))).toEqual(SILENT);
    });

    test("under 150k tokens is allowed", () => {
        expect(runHook(transcriptWithContext(90_000))).toEqual(SILENT);
    });

    test("uses the last main-thread usage, ignoring sidechain records after it", () => {
        const path = transcript([
            assistantLine({ input: 5, cacheRead: 399_000, cacheCreation: 1000 }),
            assistantLine({ input: 5, cacheRead: 10_000, cacheCreation: 0 }, true),
        ]);

        expect(parseReason(runHook(path))).toContain("400k tokens");
    });

    test("is allowed when the only large record is a sidechain one", () => {
        const path = transcript([
            assistantLine({ input: 5, cacheRead: 20_000, cacheCreation: 0 }),
            assistantLine({ input: 5, cacheRead: 399_000, cacheCreation: 1000 }, true),
        ]);

        expect(runHook(path)).toEqual(SILENT);
    });

    test("skips an assistant record that carries no usage", () => {
        const path = transcript([
            assistantLine({ input: 5, cacheRead: 299_000, cacheCreation: 1000 }),
            JSON.stringify({ type: "assistant", isSidechain: false, message: { content: [] } }),
            JSON.stringify({ type: "user", message: { content: "hi" } }),
        ]);

        expect(parseReason(runHook(path))).toContain("300k tokens");
    });
});

describe("everything else passes silently", () => {
    test("a non-fork subagent_type over 150k", () => {
        expect(runHook(transcriptWithContext(380_000), { subagentType: "ac:plan-worker-senior" })).toEqual(SILENT);
    });

    test("a call from inside a subagent (payload carries agent_id)", () => {
        expect(runHook(transcriptWithContext(380_000), { agentId: "a1124775fb6dfdb02" })).toEqual(SILENT);
    });

    test("AC_FORK_GUARD=0", () => {
        expect(runHook(transcriptWithContext(380_000), { env: { AC_FORK_GUARD: "0" } })).toEqual(SILENT);
    });

    test("a missing transcript", () => {
        expect(runHook(join(scratch, "absent.jsonl"))).toEqual(SILENT);
    });

    test("a transcript with no assistant usage", () => {
        const path = transcript([JSON.stringify({ type: "user", message: { content: "hi" } })]);

        expect(runHook(path)).toEqual(SILENT);
    });

    test("malformed stdin", () => {
        expect(runRaw("not json {")).toEqual(SILENT);
    });

    test("empty stdin", () => {
        expect(runRaw("")).toEqual(SILENT);
    });
});
