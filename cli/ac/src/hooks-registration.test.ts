import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The hook tests spawn `sh <hook>`, which runs a script whatever its mode, while Claude Code execs
// the command string in hooks.json directly. A script committed without its executable bit passes
// every other test and fails every live event with exit 126 (stop-guard-coordinate.sh shipped that
// way once). This pins the one property the other tests cannot see.
const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "plugins", "ac");
const ROOT_TOKEN = '"${CLAUDE_PLUGIN_ROOT}"/';

type HookEntry = {
    type: string;
    command: string;
    timeout?: number;
    asyncRewake?: boolean;
    rewakeMessage?: string;
};
type HookGroup = { matcher?: string; hooks: HookEntry[] };
type HooksFile = { hooks: Record<string, HookGroup[]> };

function readHooks(): HooksFile {
    return JSON.parse(readFileSync(join(PLUGIN, "hooks", "hooks.json"), "utf8")) as HooksFile;
}

function registeredScripts(): string[] {
    const parsed = readHooks();
    const scripts = new Set<string>();
    for (const groups of Object.values(parsed.hooks)) {
        for (const group of groups) {
            for (const hook of group.hooks) {
                if (hook.type !== "command" || !hook.command.startsWith(ROOT_TOKEN)) continue;
                scripts.add(hook.command.slice(ROOT_TOKEN.length).split(" ")[0] ?? "");
            }
        }
    }
    return [...scripts].filter((script) => script !== "");
}

test("hooks.json registers at least one plugin script", () => {
    expect(registeredScripts().length).toBeGreaterThan(0);
});

test("the CLI diagnostics hook is registered twice on Write|Edit|MultiEdit: a short sync pass and a background rewake pass", () => {
    const group = readHooks().hooks.PostToolUse?.find((candidate) => candidate.matcher === "Write|Edit|MultiEdit");
    const command = `${ROOT_TOKEN}hooks/posttooluse-cli-diagnostics.sh`;
    const entries = group?.hooks.filter((hook) => hook.command.startsWith(command)) ?? [];

    const sync = entries.find((hook) => hook.command === command);
    expect(sync?.asyncRewake).toBeUndefined();
    expect(sync?.timeout).toBe(10);

    const background = entries.find((hook) => hook.command === `${command} --async`);
    expect(background?.type).toBe("command");
    expect(background?.asyncRewake).toBe(true);
    expect(background?.timeout).toBe(60);
    expect(background?.rewakeMessage).toBe("Background dart analyze of a file you just edited:");

    expect(entries).toHaveLength(2);
});

test("the iTerm2 status hook is registered once, unfiltered, on each event iTerm2's cc-status handles", () => {
    const command = `${ROOT_TOKEN}hooks/iterm-agent-status.sh`;
    const events = Object.entries(readHooks().hooks)
        .filter(([, groups]) => groups.some((group) => group.hooks.some((hook) => hook.command === command)))
        .map(([event, groups]) => {
            const owning = groups.filter((group) => group.hooks.some((hook) => hook.command === command));
            expect(owning).toHaveLength(1);
            expect(owning[0]?.matcher).toBeUndefined();

            return event;
        });

    expect(events.sort()).toEqual([
        "Notification",
        "PermissionRequest",
        "PostToolUse",
        "PreToolUse",
        "SessionEnd",
        "SessionStart",
        "Stop",
        "StopFailure",
        "SubagentStop",
        "UserPromptSubmit",
    ]);
});

test("the fork guard is registered once on the PreToolUse Agent|Task matcher", () => {
    const command = `${ROOT_TOKEN}hooks/pretooluse-fork-guard.sh`;
    const groups = readHooks().hooks.PreToolUse?.filter((group) => group.hooks.some((hook) => hook.command === command));

    expect(groups).toHaveLength(1);
    expect(groups?.[0]?.matcher).toBe("Agent|Task");
    expect(groups?.[0]?.hooks).toEqual([{ type: "command", command }]);
});

test("the run-state PreCompact hook is registered once, unfiltered, so manual and auto compaction both reach it", () => {
    const command = `${ROOT_TOKEN}hooks/precompact-run-state.sh`;
    const groups = readHooks().hooks.PreCompact?.filter((group) => group.hooks.some((hook) => hook.command === command));

    expect(groups).toHaveLength(1);
    expect(groups?.[0]?.matcher).toBeUndefined();
    expect(groups?.[0]?.hooks).toEqual([{ type: "command", command }]);
});

test("the keep-awake hook is registered once, unfiltered, on Stop and on SessionEnd", () => {
    const command = `${ROOT_TOKEN}hooks/stop-keep-awake.sh`;
    for (const event of ["Stop", "SessionEnd"]) {
        const groups = readHooks().hooks[event]?.filter((group) => group.hooks.some((hook) => hook.command === command));

        expect(groups).toHaveLength(1);
        expect(groups?.[0]?.matcher).toBeUndefined();
        expect(groups?.[0]?.hooks).toEqual([{ type: "command", command }]);
    }
});

test("every script hooks.json registers is executable by its owner", () => {
    const notExecutable = registeredScripts().filter((script) => (statSync(join(PLUGIN, script)).mode & 0o100) === 0);
    expect(notExecutable).toEqual([]);
});
