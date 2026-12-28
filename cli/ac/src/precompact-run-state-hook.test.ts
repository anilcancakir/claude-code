import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// precompact-run-state.sh turns a main-thread PreCompact event into summary instructions: always the bounded
// shape, and the paths of the ac runs the session owns. Its stdout is the contract (exit 0, plain text); every
// marker gate is exercised on both sides: an owned one is listed, a foreign, absent or unreadable one is not.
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

function runRaw(stdin: string, env: Record<string, string> = {}): string {
    const result = Bun.spawnSync(["sh", HOOK], {
        stdin: Buffer.from(stdin),
        env: { ...process.env, CLAUDE_PROJECT_DIR: "", AC_COMPACT_SHAPE: "", ...env },
    });
    expect(result.exitCode).toBe(0);

    return result.stdout.toString();
}

function runHook(payload: Record<string, unknown> = {}, env: Record<string, string> = {}): string {
    return runRaw(
        JSON.stringify({
            hook_event_name: "PreCompact",
            trigger: "manual",
            custom_instructions: null,
            session_id: SESSION,
            cwd: project,
            ...payload,
        }),
        env,
    );
}

/** The shape alone: what a session that owns no run gets. */
function expectNoRun(text: string): void {
    expect(text).toContain("Rules from the user");
    expect(text).not.toContain("Active ac runs");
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

test("every main-thread compaction gets six capped sections whose caps fit the total", () => {
    const text = runHook();

    const sections = [...text.matchAll(/^\d\. (.+?) \(up to ([\d,]+)/gm)];
    const caps = sections.map((section) => Number(section[2]?.replace(",", "")));
    const total = Number(text.match(/whole summary under ([\d,]+) characters/)?.[1]?.replace(",", ""));

    expect(sections.map((section) => section[1])).toEqual([
        "Now",
        "Running",
        "Rules from the user",
        "Open work",
        "Decisions and dead ends",
        "References",
    ]);
    expect(caps.reduce((sum, cap) => sum + cap, 0)).toBe(total);
    expect(text).toContain("Do not copy the earlier summary forward whole");
    expect(text).toContain("Compact Instructions section in CLAUDE.md win over");
});

test("AC_COMPACT_SHAPE=0 leaves only the runs the session owns", () => {
    const off = { AC_COMPACT_SHAPE: "0" };
    expect(runHook({}, off)).toBe("");

    writeFlowMarker();
    const text = runHook({}, off);

    expect(text).toContain(".ac/state/flow.json");
    expect(text).not.toContain("Rules from the user");
});

test("an execute run this session owns adds its paths after the shape", () => {
    writeExecuteMarker("ship-auth");

    const text = runHook();

    expect(text.indexOf("Active ac runs")).toBeGreaterThan(text.indexOf("6. References"));
    expect(text).toContain("verbatim");
    expect(text).toContain(".ac/state/execute/ship-auth.json");
    expect(text).toContain(".ac/plans/ship-auth/plan.md");
});

test("an execute marker another session owns, and the stop-guard counter, are not listed", () => {
    writeExecuteMarker("theirs", "sess-other");
    writeFileSync(
        join(project, ".ac", "state", "execute", "mine.stop-guard.json"),
        JSON.stringify({ session_id: SESSION, blocks: 1 }),
    );

    expectNoRun(runHook());
});

test("a fresh flow marker this session owns prints the marker and plan paths", () => {
    writeFlowMarker();

    const text = runHook();

    expect(text).toContain("tidy-hooks");
    expect(text).toContain(".ac/state/flow.json");
    expect(text).toContain(".ac/flow/tidy-hooks/plan.md");
});

test("a flow marker of another session, 25 hours old, or malformed is not listed", () => {
    writeFlowMarker({ session_id: "sess-other" });
    expectNoRun(runHook());

    writeFlowMarker({ started_at: utc(25) });
    expectNoRun(runHook());

    writeFileSync(join(project, ".ac", "state", "flow.json"), "{not json");
    expectNoRun(runHook());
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

test("an auto marker of another session is not listed", () => {
    writeState("active-auto.json", { slug: "night-run", session_id: "sess-other" });

    expectNoRun(runHook());
});

test("several runs are all listed and the text stays under 4000 characters", () => {
    writeExecuteMarker("ship-auth");
    writeFlowMarker();
    writeState("active-auto.json", { slug: "night-run", session_id: SESSION });

    const text = runHook();

    expect(text).toContain(".ac/state/execute/ship-auth.json");
    expect(text).toContain(".ac/state/flow.json");
    expect(text).toContain(".ac/state/active-auto.json");
    expect(text.length).toBeLessThan(4000);
});

test("no active run, and a project without ac state, still get the shape", () => {
    expectNoRun(runHook());
    expectNoRun(runHook({ cwd: root }));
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
    writeState("active-auto.json", { slug: "../escape", session_id: SESSION });

    const text = runHook();

    expectNoRun(text);
    expect(text).not.toContain("escape");
});
