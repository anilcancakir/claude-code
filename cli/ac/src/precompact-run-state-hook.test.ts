import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// precompact-run-state.sh turns a PreCompact event into summary instructions when the main thread's
// session owns an ac run. Its stdout is the contract (exit 0, plain text); every gate is exercised on
// both sides: an owned marker prints, a foreign, absent or unreadable one prints nothing.
const HOOK = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "..",
    "plugins",
    "ac",
    "hooks",
    "precompact-run-state.sh",
);

const SESSION = "sess-pc-1";

let root: string;
let project: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ac-precompact-run-state-"));
    project = join(root, "project");
    mkdirSync(join(project, ".ac", "state"), { recursive: true });
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

function runRaw(stdin: string): string {
    const result = Bun.spawnSync(["sh", HOOK], {
        stdin: Buffer.from(stdin),
        env: { ...process.env, CLAUDE_PROJECT_DIR: "" },
    });
    expect(result.exitCode).toBe(0);

    return result.stdout.toString();
}

function runHook(payload: Record<string, unknown> = {}): string {
    return runRaw(
        JSON.stringify({
            hook_event_name: "PreCompact",
            trigger: "manual",
            custom_instructions: null,
            session_id: SESSION,
            cwd: project,
            ...payload,
        }),
    );
}

function utc(hoursAgo: number): string {
    return new Date(Date.now() - hoursAgo * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function writeState(name: string, body: Record<string, unknown>): void {
    writeFileSync(join(project, ".ac", "state", name), JSON.stringify(body));
}

function writeExecuteMarker(slug: string, session: string = SESSION): void {
    mkdirSync(join(project, ".ac", "state", "execute"), { recursive: true });
    writeFileSync(join(project, ".ac", "state", "execute", `${slug}.json`), JSON.stringify({ slug, session_id: session }));
}

function writeFlowMarker(fields: Record<string, unknown> = {}): void {
    writeState("flow.json", {
        slug: "tidy-hooks",
        session_id: SESSION,
        started_at: utc(1),
        plan: ".ac/flow/tidy-hooks/plan.md",
        ...fields,
    });
    mkdirSync(join(project, ".ac", "flow", "tidy-hooks"), { recursive: true });
    writeFileSync(join(project, ".ac", "flow", "tidy-hooks", "plan.md"), "# Plan\n\n| 1 | slice | todo |\n");
}

test("an execute run this session owns prints the handoff instructions and its paths", () => {
    writeExecuteMarker("ship-auth");

    const text = runHook();

    expect(text).toContain("ac run is in progress");
    expect(text).toContain("progress and decisions");
    expect(text).toContain("constraints and user preferences");
    expect(text).toContain("next steps");
    expect(text).toContain("critical references");
    expect(text).toContain("verbatim");
    expect(text).toContain(".ac/state/execute/ship-auth.json");
    expect(text).toContain(".ac/plans/ship-auth/plan.md");
});

test("an execute marker another session owns, and the stop-guard counter, print nothing", () => {
    writeExecuteMarker("theirs", "sess-other");
    writeFileSync(
        join(project, ".ac", "state", "execute", "mine.stop-guard.json"),
        JSON.stringify({ session_id: SESSION, blocks: 1 }),
    );

    expect(runHook()).toBe("");
});

test("a fresh flow marker this session owns prints the marker and plan paths", () => {
    writeFlowMarker();

    const text = runHook();

    expect(text).toContain("tidy-hooks");
    expect(text).toContain(".ac/state/flow.json");
    expect(text).toContain(".ac/flow/tidy-hooks/plan.md");
});

test("a flow marker of another session, 25 hours old, or malformed prints nothing", () => {
    writeFlowMarker({ session_id: "sess-other" });
    expect(runHook()).toBe("");

    writeFlowMarker({ started_at: utc(25) });
    expect(runHook()).toBe("");

    writeFileSync(join(project, ".ac", "state", "flow.json"), "{not json");
    expect(runHook()).toBe("");
});

test("an ac:auto run this session owns prints its decisions file and criteria path", () => {
    writeState("active-auto.json", {
        slug: "night-run",
        session_id: SESSION,
        decisions: ".ac/away/night-run/decisions.md",
    });

    const text = runHook();

    expect(text).toContain(".ac/state/active-auto.json");
    expect(text).toContain(".ac/away/night-run/decisions.md");
    expect(text).toContain(".ac/auto/night-run/criteria.md");
});

test("an ac:coordinate run this session owns prints its state directory", () => {
    writeState("active-coordinate.json", { slug: "ship-auth", session_id: SESSION, phase: "dispatch" });

    const text = runHook();

    expect(text).toContain(".ac/state/active-coordinate.json");
    expect(text).toContain(".ac/coord/ship-auth/");
});

test("auto and coordinate markers of another session print nothing", () => {
    writeState("active-auto.json", { slug: "night-run", session_id: "sess-other" });
    writeState("active-coordinate.json", { slug: "ship-auth", session_id: "sess-other" });

    expect(runHook()).toBe("");
});

test("several runs are all listed and the text stays under 1500 characters", () => {
    writeExecuteMarker("ship-auth");
    writeFlowMarker();
    writeState("active-auto.json", { slug: "night-run", session_id: SESSION });
    writeState("active-coordinate.json", { slug: "ship-auth", session_id: SESSION });

    const text = runHook();

    expect(text).toContain(".ac/state/execute/ship-auth.json");
    expect(text).toContain(".ac/state/flow.json");
    expect(text).toContain(".ac/state/active-auto.json");
    expect(text).toContain(".ac/state/active-coordinate.json");
    expect(text.length).toBeLessThan(1500);
});

test("no active run prints nothing", () => {
    expect(runHook()).toBe("");
});

test("a subagent payload prints nothing even when its session owns a run", () => {
    writeExecuteMarker("ship-auth");

    expect(runHook({ agent_id: "agent-1", agent_type: "ac:explore" })).toBe("");
});

test("malformed or empty stdin exits 0 silently", () => {
    expect(runRaw("{not json")).toBe("");
    expect(runRaw("")).toBe("");
});

test("a slug outside the allowed charset is never printed", () => {
    writeState("active-coordinate.json", { slug: "../escape", session_id: SESSION });

    expect(runHook()).toBe("");
});
