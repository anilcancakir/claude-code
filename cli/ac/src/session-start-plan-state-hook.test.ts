import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// session-start-plan-state.sh surfaces an active plan as resume context. The coordinator note is the
// addition under test: it appears only for the session that owns active-coordinate.json, and the
// execute-marker output stays exactly what it was.
const HOOK = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "..",
    "plugins",
    "ac",
    "hooks",
    "session-start-plan-state.sh",
);

const SESSION = "sess-ss-1";
const PLAN = "demo-plan";

let root: string;
let project: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ac-session-start-plan-state-"));
    project = join(root, "project");
    mkdirSync(join(project, ".ac", "state"), { recursive: true });
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

function runHook(session: string = SESSION, source: string = "resume"): string {
    const result = Bun.spawnSync(["sh", HOOK], {
        stdin: Buffer.from(
            JSON.stringify({ hook_event_name: "SessionStart", session_id: session, cwd: project, source }),
        ),
        env: { ...process.env, CLAUDE_PROJECT_DIR: "" },
    });
    expect(result.exitCode).toBe(0);

    return result.stdout.toString();
}

function context(stdout: string): string {
    const output = JSON.parse(stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");

    return output.hookSpecificOutput.additionalContext;
}

function writeCoordinateMarker(fields: Record<string, unknown> = {}): void {
    writeFileSync(
        join(project, ".ac", "state", "active-coordinate.json"),
        JSON.stringify({
            slug: "ship-auth",
            session_id: SESSION,
            started_at: "2026-10-19T08:00:00Z",
            phase: "dispatch",
            note: "b1 executing, b2 waiting on b1",
            ...fields,
        }),
    );
}

function writeExecuteMarker(slug: string, fields: Record<string, unknown> = {}): void {
    mkdirSync(join(project, ".ac", "state", "execute"), { recursive: true });
    writeFileSync(join(project, ".ac", "state", "execute", `${slug}.json`), JSON.stringify({ slug, ...fields }));
}

function writePlan(withMarker: boolean = true, slug: string = PLAN): void {
    mkdirSync(join(project, ".ac", "plans", slug), { recursive: true });
    writeFileSync(join(project, ".ac", "plans", slug, "plan.md"), "# Plan\n\n- [ ] **Step 1**: first\n- [x] **Step 2**: second\n");

    if (withMarker) {
        writeExecuteMarker(slug);
    }
}

test("surfaces the slug, phase and note of a coordinator run this session owns", () => {
    mkdirSync(join(project, ".ac", "plans"), { recursive: true });
    writeCoordinateMarker();

    const text = context(runHook());

    expect(text).toContain("/ac:coordinate");
    expect(text).toContain("ship-auth");
    expect(text).toContain("dispatch");
    expect(text).toContain("b1 executing, b2 waiting on b1");
});

test("surfaces the coordinator note when no .ac/plans directory exists", () => {
    writeCoordinateMarker();

    expect(context(runHook())).toContain("ship-auth");
});

test("adds the coordinator note after the active plan block without changing it", () => {
    writePlan();
    const without = context(runHook());

    writeCoordinateMarker();
    const withNote = context(runHook());

    expect(withNote).toContain("Active plan: demo-plan (1 of 2 steps checked, 1 unchecked)");
    expect(withNote).toContain("ship-auth");
    expect(withNote.startsWith(without)).toBe(true);
});

test("stays silent about a coordinator run another session owns", () => {
    mkdirSync(join(project, ".ac", "plans"), { recursive: true });
    writeCoordinateMarker({ session_id: "sess-other" });

    expect(runHook()).toBe("");
});

test("a slug outside the allowed charset is never used in a path or surfaced", () => {
    writePlan();
    writeCoordinateMarker({ slug: "../escape" });

    const text = context(runHook());

    expect(text).not.toContain("escape");
    expect(text).toContain("Active plan: demo-plan");
});

test("an execute marker alone produces the same output as before", () => {
    writePlan();
    writeExecuteMarker(PLAN, { session_id: SESSION, current_wave: 2, note: "wave two" });

    const text = context(runHook());

    expect(text).toContain(`Marker .ac/state/execute/${PLAN}.json reports wave 2`);
    expect(text).toContain("owned by this session");
    expect(text).toContain("Marker note: wave two");
    expect(text).not.toContain("coordinate");
});

test("two markers of two sessions are both reported, each with its owner", () => {
    writePlan(false, "plan-a");
    writePlan(false, "plan-b");
    writeExecuteMarker("plan-a", { session_id: SESSION, current_wave: 1, note: "mine" });
    writeExecuteMarker("plan-b", { session_id: "sess-other", current_wave: 3, note: "theirs" });

    const mine = context(runHook());
    const theirs = context(runHook("sess-other"));

    const line = (slug: string, wave: number, owner: string): string =>
        `Marker .ac/state/execute/${slug}.json reports wave ${wave}, so an /ac:execute run was in flight; owned by ${owner}.`;

    expect(mine).toContain("Active plan: plan-a (1 of 2 steps checked, 1 unchecked)");
    expect(mine).toContain("Active plan: plan-b (1 of 2 steps checked, 1 unchecked)");
    expect(mine).toContain(line("plan-a", 1, "this session"));
    expect(mine).toContain(line("plan-b", 3, "another session"));
    expect(mine).toContain("Marker note: mine");
    expect(mine).toContain("Marker note: theirs");
    expect(theirs).toContain(line("plan-a", 1, "another session"));
    expect(theirs).toContain(line("plan-b", 3, "this session"));
});

test("a marker file whose name is not a plain slug is not reported", () => {
    writePlan(false);
    writeExecuteMarker("bad slug", { slug: PLAN, session_id: SESSION });

    expect(runHook()).toBe("");
});

test("the per-slug stop-guard counter is not reported as a marker", () => {
    writePlan(false);
    writeFileSync(join(project, ".ac", "plans", PLAN, "plan.md"), "# Plan\n\n- [ ] **Step 1**: first\n");
    mkdirSync(join(project, ".ac", "state", "execute"), { recursive: true });
    writeFileSync(
        join(project, ".ac", "state", "execute", `${PLAN}.stop-guard.json`),
        JSON.stringify({ run: "x", blocks: 1 }),
    );

    expect(runHook()).toBe("");
});

test("an unchecked plan with no execute marker prints nothing", () => {
    writePlan(false);

    expect(runHook()).toBe("");
});

test("an unchecked plan with no execute marker leaves only the coordinator note for the owning session", () => {
    writePlan(false);
    writeCoordinateMarker();

    const text = context(runHook());

    expect(text).toContain("ship-auth");
    expect(text).not.toContain("Active plan");
});

test("an execute marker naming a missing plan prints nothing even when another plan is unchecked", () => {
    writePlan(false);
    writeExecuteMarker("gone-plan");

    expect(runHook()).toBe("");
});

test("on compact, a coordinator run alone carries the 5,000-token guidance for ac:coordinate", () => {
    writeCoordinateMarker();

    const text = context(runHook(SESSION, "compact"));

    expect(text).toContain("ship-auth");
    expect(text).toContain("first 5,000 tokens");
    expect(text).toContain("the ac:coordinate body");
});

test("on compact, the plan path with a coordinator run names ac:coordinate in the guidance", () => {
    writePlan();
    writeCoordinateMarker();

    const text = context(runHook(SESSION, "compact"));

    expect(text).toContain("Active plan: demo-plan");
    expect(text).toContain("both the ac:plan and ac:execute bodies");
    expect(text).toContain("the ac:coordinate body");
});

test("on compact, the plan path alone keeps the ac:plan and ac:execute guidance", () => {
    writePlan();

    const text = context(runHook(SESSION, "compact"));

    expect(text).toContain("This session resumed from a compaction.");
    expect(text).toContain(
        "A re-attached skill keeps only its first 5,000 tokens, and both the ac:plan and ac:execute bodies",
    );
    expect(text).toContain("run well past that");
    expect(text).not.toContain("ac:coordinate");
});

test("a resumed coordinator run carries no compaction guidance", () => {
    writeCoordinateMarker();

    const text = context(runHook(SESSION, "resume"));

    expect(text).toContain("ship-auth");
    expect(text).not.toContain("5,000");
    expect(text).not.toContain("the ac:coordinate body");
});

// ac:flow keeps .ac/state/flow.json while a run lives. The hook injects the run's header, and the
// plan itself on compact, only for the owning session, inside 24 hours, with a readable plan.
const FLOW_SLUG = "tidy-hooks";
const FLOW_PLAN = `.ac/flow/${FLOW_SLUG}/plan.md`;
const FLOW_HEADER = `Active ac:flow run ${FLOW_SLUG}: plan at ${FLOW_PLAN}; re-read it before acting, continue at the first slice whose Status is not done, unless the user has moved on since (then delete .ac/state/flow.json).`;

function utc(hoursAgo: number): string {
    return new Date(Date.now() - hoursAgo * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function writeFlow(fields: Record<string, unknown> = {}, planBody: string | null = "# Flow plan\n\nSLICE-ONE-MARKER\n"): void {
    writeFileSync(
        join(project, ".ac", "state", "flow.json"),
        JSON.stringify({ slug: FLOW_SLUG, session_id: SESSION, started_at: utc(1), plan: FLOW_PLAN, ...fields }),
    );

    if (planBody !== null) {
        mkdirSync(join(project, ".ac", "flow", FLOW_SLUG), { recursive: true });
        writeFileSync(join(project, FLOW_PLAN), planBody);
    }
}

test("a fresh flow marker this session owns adds the header and, on compact, the plan", () => {
    writeFlow();

    const text = context(runHook(SESSION, "compact"));

    expect(text).toContain(FLOW_HEADER);
    expect(text).toContain("SLICE-ONE-MARKER");
});

test("on startup and resume a flow run adds the header without the plan content", () => {
    writeFlow();

    for (const source of ["startup", "resume"]) {
        const text = context(runHook(SESSION, source));

        expect(text).toContain(FLOW_HEADER);
        expect(text).not.toContain("SLICE-ONE-MARKER");
    }
});

test("a flow plan over 6000 characters is cut with a note", () => {
    writeFlow({}, `START\n${"x".repeat(7000)}\nEND-OF-PLAN\n`);

    const text = context(runHook(SESSION, "compact"));

    expect(text).toContain("START");
    expect(text).not.toContain("END-OF-PLAN");
    expect(text).toContain("cut at 6000 characters");
});

test("a flow run stands beside a plan block and a coordinator note", () => {
    writePlan();
    writeCoordinateMarker();
    writeFlow();

    const text = context(runHook());

    expect(text).toContain("Active plan: demo-plan");
    expect(text).toContain("ship-auth");
    expect(text).toContain(FLOW_HEADER);
});

test("a flow marker of another session, 25 hours old, malformed or without a plan injects nothing", () => {
    writeFlow({ session_id: "sess-other" });
    expect(runHook(SESSION, "compact")).toBe("");

    writeFlow({ started_at: utc(25) });
    expect(runHook(SESSION, "compact")).toBe("");

    writeFlow({ started_at: "yesterday" });
    expect(runHook(SESSION, "compact")).toBe("");

    writeFileSync(join(project, ".ac", "state", "flow.json"), "{not json");
    expect(runHook(SESSION, "compact")).toBe("");

    writeFlow({}, null);
    rmSync(join(project, ".ac", "flow"), { recursive: true, force: true });
    expect(runHook(SESSION, "compact")).toBe("");
});

test("a flow plan path that leaves the project is not read", () => {
    writeFlow({ plan: "../../etc/passwd" });

    expect(runHook(SESSION, "compact")).toBe("");
});

test("a cwd that holds only flow.json is accepted as the project dir", () => {
    const bare = join(root, "bare");
    mkdirSync(join(bare, ".ac", "state"), { recursive: true });
    mkdirSync(join(bare, ".ac", "flow", FLOW_SLUG), { recursive: true });
    writeFileSync(join(bare, FLOW_PLAN), "# Flow plan\n");
    writeFileSync(
        join(bare, ".ac", "state", "flow.json"),
        JSON.stringify({ slug: FLOW_SLUG, session_id: SESSION, started_at: utc(1), plan: FLOW_PLAN }),
    );

    const result = Bun.spawnSync(["sh", HOOK], {
        stdin: Buffer.from(JSON.stringify({ session_id: SESSION, cwd: bare, source: "resume" })),
        env: { ...process.env, CLAUDE_PROJECT_DIR: join(root, "elsewhere") },
    });

    expect(result.exitCode).toBe(0);
    expect(context(result.stdout.toString())).toContain(FLOW_HEADER);
});
