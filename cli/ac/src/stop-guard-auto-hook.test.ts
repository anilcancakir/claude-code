import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The auto Stop guard over each away source: one owner per phase, and the verdict lives in
// .ac/auto/<slug>/.
const HOOK = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "..",
    "plugins",
    "ac",
    "hooks",
    "stop-guard-auto.sh",
);

const SESSION = "sess-sga-1";
const SLUG = "demo";

let root: string;
let project: string;
let scratch: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ac-stop-guard-auto-"));
    project = join(root, "project");
    scratch = join(root, "tmp");
    mkdirSync(join(project, ".ac", "state"), { recursive: true });
    mkdirSync(scratch, { recursive: true });
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

interface HookResult {
    exitCode: number;
    stdout: string;
}

function runGuard(
    session: string = SESSION,
    extra: { transcript_path?: string; background_tasks?: unknown[] } = {},
): HookResult {
    const stdin = JSON.stringify({
        hook_event_name: "Stop",
        session_id: session,
        cwd: project,
        transcript_path: "",
        stop_hook_active: false,
        background_tasks: [],
        ...extra,
    });
    const result = Bun.spawnSync(["sh", HOOK], {
        stdin: Buffer.from(stdin),
        env: {
            ...process.env,
            TMPDIR: scratch,
            CLAUDE_PROJECT_DIR: "",
            AC_AUTO_MAX_BLOCKS: "",
        },
    });

    return {
        exitCode: result.exitCode,
        stdout: result.stdout.toString(),
    };
}

function isoAgo(hours: number): string {
    return new Date(Date.now() - hours * 3600 * 1000).toISOString().replace(/\.\d+Z$/, "Z");
}

function writeAutoMarker(fields: Record<string, unknown>): void {
    writeFileSync(
        join(project, ".ac", "state", "active-auto.json"),
        JSON.stringify({
            session_id: SESSION,
            slug: SLUG,
            started_at: isoAgo(0),
            phase: "gating",
            ...fields,
        }),
    );
}

function writeExecuteMarker(slug: string, session: string = SESSION): void {
    mkdirSync(join(project, ".ac", "state", "execute"), { recursive: true });
    writeFileSync(
        join(project, ".ac", "state", "execute", `${slug}.json`),
        JSON.stringify({ session_id: session, slug, started_at: isoAgo(0) }),
    );
}

function blockReason(result: HookResult): string {
    expect(result.exitCode).toBe(0);
    const output = JSON.parse(result.stdout) as { decision?: string; reason?: string };
    expect(output.decision).toBe("block");

    return output.reason ?? "";
}

function expectAllow(result: HookResult): void {
    expect(result).toEqual({
        exitCode: 0,
        stdout: "",
    });
}

test("without a marker the guard is silent", () => {
    expectAllow(runGuard());
});

test("a run of another source blocks until .ac/auto/<slug>/verdict.md exists, then once for the close", () => {
    mkdirSync(join(project, ".ac", "auto", SLUG), { recursive: true });
    writeAutoMarker({ source: "new" });

    expect(blockReason(runGuard())).toContain(`.ac/auto/${SLUG}/verdict.md`);

    writeFileSync(join(project, ".ac", "auto", SLUG, "verdict.md"), "# Verdict\n");
    const closing = blockReason(runGuard());
    expect(closing).toContain("judged but not closed");
    expect(closing).toContain("Phase 4");

    expectAllow(runGuard());
});

test("a Monitor that expires on its own lets the run wait, even when its command is an until loop", () => {
    mkdirSync(join(project, ".ac", "auto", SLUG), { recursive: true });
    writeAutoMarker({ source: "new" });
    const waitLoop = { id: "bmon1", type: "shell", command: "until gh pr checks 7 | grep -q pass; do sleep 30; done" };
    const transcript = join(root, "session.jsonl");
    const monitorResult = (taskId: string, extra: Record<string, unknown>) =>
        JSON.stringify({
            type: "user",
            message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_m", content: "Monitor started" }] },
            toolUseResult: { taskId, timeoutMs: 1500000, persistent: false, ...extra },
        });

    // 1. The same loop with no Monitor record is an unbounded background shell: still blocked.
    writeFileSync(transcript, `${monitorResult("bother", {})}\n`);
    expect(blockReason(runGuard(SESSION, { transcript_path: transcript, background_tasks: [waitLoop] }))).toContain(
        "verdict.md",
    );

    // 2. A persistent Monitor never expires, so it does not count either.
    writeFileSync(transcript, `${monitorResult("bmon1", { persistent: true })}\n`);
    expect(blockReason(runGuard(SESSION, { transcript_path: transcript, background_tasks: [waitLoop] }))).toContain(
        "verdict.md",
    );

    // 3. A Monitor with a deadline wakes the session when it ends: the stop is allowed.
    writeFileSync(transcript, `${monitorResult("bmon1", {})}\n`);
    expectAllow(runGuard(SESSION, { transcript_path: transcript, background_tasks: [waitLoop] }));
});

test("an execute source whose execute marker is gone is told to gate", () => {
    mkdirSync(join(project, ".ac", "auto", SLUG), { recursive: true });
    writeAutoMarker({ phase: "executing", source: "execute", source_ref: SLUG });

    expect(blockReason(runGuard())).toContain("has ended (its marker is gone)");
});

test("an execute source still running gets the note, not the gate", () => {
    mkdirSync(join(project, ".ac", "auto", SLUG), { recursive: true });
    writeExecuteMarker(SLUG);
    writeAutoMarker({ phase: "executing", source: "execute", source_ref: SLUG });

    expect(blockReason(runGuard())).toContain("this is a note rather than an instruction");
});

test("an execute source has ended when its own marker is gone and only other sessions' plans still run", () => {
    mkdirSync(join(project, ".ac", "auto", SLUG), { recursive: true });
    writeExecuteMarker("third-plan", "sess-other");
    writeAutoMarker({ phase: "executing", source: "execute", source_ref: SLUG });

    expect(blockReason(runGuard())).toContain("has ended (its marker is gone)");
});

test("an execute source has not ended while this session still runs another plan, which the plan guard blocks for", () => {
    mkdirSync(join(project, ".ac", "auto", SLUG), { recursive: true });
    writeExecuteMarker("other-plan");
    writeAutoMarker({ phase: "executing", source: "execute", source_ref: SLUG });

    expect(blockReason(runGuard())).not.toContain("has ended (its marker is gone)");
});

test("a marker with source coordinate and no .ac/auto/<slug>/ directory does not block the stop", () => {
    mkdirSync(join(project, ".ac", "coord", SLUG), { recursive: true });
    writeAutoMarker({ phase: "executing", source: "coordinate", source_ref: SLUG });

    expectAllow(runGuard());
});

test("a marker owned by another session is never blocked on", () => {
    mkdirSync(join(project, ".ac", "auto", SLUG), { recursive: true });
    writeAutoMarker({ session_id: "sess-other" });

    expectAllow(runGuard());
});

test("a scheduled checkpoint at the end of the transcript lets a blocked stop through", () => {
    mkdirSync(join(project, ".ac", "auto", SLUG), { recursive: true });
    writeAutoMarker({ source: "new" });
    const transcript = join(root, "session.jsonl");
    const result = (text: string) =>
        JSON.stringify({
            type: "user",
            message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_cp", content: text }] },
        });
    const call = JSON.stringify({
        type: "assistant",
        message: {
            role: "assistant",
            content: [{ type: "tool_use", id: "toolu_cp", name: "mcp__ac-checkpoint__checkpoint", input: {} }],
        },
    });

    writeFileSync(transcript, `${call}\n${result("Checkpoint not now: a worker is running.")}\n`);
    blockReason(runGuard(SESSION, { transcript_path: transcript }));

    writeFileSync(transcript, `${call}\n${result("Checkpoint scheduled: compacts after this turn.")}\n`);
    expectAllow(runGuard(SESSION, { transcript_path: transcript }));
});
