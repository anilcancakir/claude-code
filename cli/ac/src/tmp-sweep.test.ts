import { afterEach, beforeEach, expect, test } from "bun:test";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    realpathSync,
    rmSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LeaseError } from "./lease.ts";
import type { ProcessEntry } from "./lease.ts";
import { defaultTmpSweepDeps, sweepTempDirs } from "./tmp-sweep.ts";
import type { TmpSweepDeps } from "./tmp-sweep.ts";

const MINUTE = 60;
const HOUR = 3_600;
const NAME = "flutter_tools.AbC123";
const OTHER_NAME = "flutter_tools.XyZ789";
const FLUTTER_DAEMON = "/opt/flutter/bin/cache/dart-sdk/bin/dartvm --packages=/opt/flutter/package_config.json "
    + "/opt/flutter/bin/cache/flutter_tools.snapshot daemon";

let scratch = "";

beforeEach(() => {
    // The real path, so the expected paths match on macOS, where the temp root sits behind a symlink.
    scratch = realpathSync(mkdtempSync(join(tmpdir(), "ac-tmp-sweep-test-")));
});

afterEach(() => {
    rmSync(scratch, { force: true, recursive: true });
});

/** Deps over the scratch root, `ageSeconds` after the directories were made, with no process and no open file. */
function sweepDeps(ageSeconds: number, overrides: Partial<TmpSweepDeps> = {}): TmpSweepDeps {
    const now = new Date(Date.now() + ageSeconds * 1_000);
    return {
        flutterRoots: [scratch],
        probeRoots: [scratch],
        uid: process.getuid?.() ?? -1,
        now: () => now,
        listProcesses: () => [],
        listOpenFiles: () => [],
        spawnDetached: (): void => {
            throw new Error("unexpected relaunch");
        },
        ...overrides,
    };
}

function makeDir(name: string, root: string = scratch): string {
    const path = join(root, name);
    mkdirSync(join(path, "nested"), { recursive: true });
    writeFileSync(join(path, "nested", "output.dill"), "x");
    return path;
}

function processEntry(overrides: Partial<ProcessEntry> = {}): ProcessEntry {
    return {
        pid: 100,
        ppid: 1,
        uid: 501,
        elapsedSeconds: 3 * HOUR,
        command: FLUTTER_DAEMON,
        ...overrides,
    };
}

/** Sweeps one directory and says whether it survived, with the reason printed for it. */
function verdict(path: string, deps: TmpSweepDeps): { status: string; reason: string; exists: boolean } {
    const outcomes = sweepTempDirs({}, deps).outcomes;
    expect(outcomes.map((outcome) => outcome.path)).toEqual([path]);
    return {
        status: outcomes[0]?.status ?? "",
        reason: outcomes[0]?.reason ?? "",
        exists: existsSync(path),
    };
}

test("a directory nothing guards is removed with its contents", () => {
    const path = makeDir(NAME);

    expect(verdict(path, sweepDeps(2 * HOUR))).toMatchObject({
        status: "removed",
        exists: false,
    });
});

test("a directory younger than 30 minutes is kept, and one just past it is removed", () => {
    const path = makeDir(NAME);

    const young = verdict(path, sweepDeps(29 * MINUTE));
    expect(young).toMatchObject({
        status: "kept",
        exists: true,
    });
    expect(young.reason).toContain("minimum");
    expect(verdict(path, sweepDeps(31 * MINUTE)).status).toBe("removed");
});

test("an old directory with a recent mtime is kept", () => {
    const path = makeDir(NAME);
    const deps = sweepDeps(2 * HOUR);
    const recent = new Date(deps.now().getTime() - 5 * MINUTE * 1_000);
    utimesSync(path, recent, recent);

    expect(verdict(path, deps)).toMatchObject({
        status: "kept",
        exists: true,
    });
});

test("a directory only a command line names is kept, in either spelling of the temp root", () => {
    const path = makeDir(NAME);
    const result = verdict(path, sweepDeps(2 * HOUR, {
        listProcesses: () => [
            processEntry({
                pid: 321,
                elapsedSeconds: 10,
                command: `/engine/flutter_tester --packages=/var/elsewhere/${NAME}/listener.dill`,
            }),
        ],
    }));

    expect(result).toMatchObject({
        status: "kept",
        exists: true,
    });
    expect(result.reason).toContain("321");
});

test("a directory only an open file names is kept", () => {
    const path = makeDir(NAME);
    const result = verdict(path, sweepDeps(2 * HOUR, {
        listOpenFiles: () => [
            "/dev/null",
            `/private/var/elsewhere/${NAME}/nested/output.dill`,
        ],
    }));

    expect(result).toMatchObject({
        status: "kept",
        exists: true,
    });
    expect(result.reason).toContain("open");
});

test("an older Flutter tool that names no directory keeps it, its own snapshot argument not counting as one", () => {
    const path = makeDir(NAME);
    const result = verdict(path, sweepDeps(2 * HOUR, {
        listProcesses: () => [processEntry({ pid: 654 })],
    }));

    expect(result).toMatchObject({
        status: "kept",
        exists: true,
    });
    expect(result.reason).toContain("654");
});

test("a Flutter tool run from source by flutter-dev keeps it too", () => {
    const path = makeDir(NAME);

    expect(verdict(path, sweepDeps(2 * HOUR, {
        listProcesses: () => [
            processEntry({
                command: "/opt/flutter/bin/cache/dart-sdk/bin/dart run --resident "
                    + "/opt/flutter/packages/flutter_tools/bin/flutter_tools.dart daemon",
            }),
        ],
    })).status).toBe("kept");
});

test("a Flutter tool blocks when it started up to 2 seconds after the birth, not later", () => {
    const path = makeDir(NAME);
    const startedAfterBirth = (seconds: number): TmpSweepDeps => sweepDeps(2 * HOUR, {
        listProcesses: () => [processEntry({ elapsedSeconds: 2 * HOUR - seconds })],
    });

    expect(verdict(path, startedAfterBirth(1)).status).toBe("kept");
    expect(verdict(path, startedAfterBirth(10)).status).toBe("removed");
});

test("an older Flutter tool whose grandchild names another directory does not block", () => {
    const path = makeDir(NAME);

    expect(verdict(path, sweepDeps(2 * HOUR, {
        listProcesses: () => [
            processEntry({
                pid: 102,
                ppid: 101,
                command: `/engine/flutter_tester /tmp/${OTHER_NAME}/listener.dill`,
            }),
            processEntry({
                pid: 101,
                ppid: 100,
                command: "/bin/sh -c tester",
            }),
            processEntry(),
        ],
    })).status).toBe("removed");
});

test("one Flutter tool with its own directory does not clear a second one without", () => {
    const path = makeDir(NAME);
    const result = verdict(path, sweepDeps(2 * HOUR, {
        listProcesses: () => [
            processEntry({ command: `${FLUTTER_DAEMON} /tmp/${OTHER_NAME}/app.dill` }),
            processEntry({ pid: 200 }),
        ],
    }));

    expect(result.status).toBe("kept");
    expect(result.reason).toContain("200");
});

test("a directory named under a nested Flutter tool does not clear the older tool above it", () => {
    const path = makeDir(NAME);
    const result = verdict(path, sweepDeps(2 * HOUR, {
        listProcesses: () => [
            processEntry({ pid: 300 }),
            processEntry({
                pid: 301,
                ppid: 300,
                elapsedSeconds: 10,
            }),
            processEntry({
                pid: 302,
                ppid: 301,
                elapsedSeconds: 5,
                command: `/engine/flutter_tester /tmp/${OTHER_NAME}/listener.dill`,
            }),
        ],
    }));

    expect(result).toMatchObject({
        status: "kept",
        exists: true,
    });
    expect(result.reason).toContain("300");
});

test("a symlink is kept and its target is untouched", () => {
    const target = makeDir("target");
    const path = join(scratch, NAME);
    symlinkSync(target, path);

    expect(verdict(path, sweepDeps(2 * HOUR))).toMatchObject({
        status: "kept",
        exists: true,
    });
    expect(existsSync(join(target, "nested", "output.dill"))).toBe(true);
});

test("a symlink inside a removed directory is not followed", () => {
    const target = makeDir("target");
    const path = makeDir(NAME);
    symlinkSync(target, join(path, "link"));

    expect(verdict(path, sweepDeps(2 * HOUR)).status).toBe("removed");
    expect(existsSync(join(target, "nested", "output.dill"))).toBe(true);
});

test("another user's directory is kept", () => {
    const path = makeDir(NAME);

    expect(verdict(path, sweepDeps(2 * HOUR, { uid: 99_999 }))).toMatchObject({
        status: "kept",
        exists: true,
    });
});

test("names outside the two patterns are ignored, and with no candidate neither ps nor lsof runs", () => {
    const names = [
        "flutter_tools.AbC12",
        "flutter_tools.AbC1234",
        "my_flutter_tools.AbC123",
        "flutter_tools.AbC_23",
        "ac-probe.AbC1234",
        "ac-probe",
    ];
    names.forEach((name) => makeDir(name));
    makeDir(NAME, join(scratch, "ac-probe"));
    const unexpected = (): never => {
        throw new Error("must not run");
    };

    const report = sweepTempDirs({}, sweepDeps(48 * HOUR, {
        listProcesses: unexpected,
        listOpenFiles: unexpected,
    }));

    expect(report.outcomes).toEqual([]);
    expect(names.filter((name) => !existsSync(join(scratch, name)))).toEqual([]);
});

test("a failed ps and a failed lsof each delete nothing", () => {
    const path = makeDir(NAME);
    const fail = (): never => {
        throw new LeaseError("listing failed");
    };

    expect(() => sweepTempDirs({}, sweepDeps(2 * HOUR, { listProcesses: fail }))).toThrow(LeaseError);
    expect(() => sweepTempDirs({}, sweepDeps(2 * HOUR, { listOpenFiles: fail }))).toThrow(LeaseError);
    expect(existsSync(path)).toBe(true);
});

test("the default open-file reader throws when lsof is missing", () => {
    const original = process.env.PATH;
    try {
        process.env.PATH = scratch;
        expect(() => defaultTmpSweepDeps().listOpenFiles()).toThrow(LeaseError);
    } finally {
        process.env.PATH = original;
    }
});

test("a dry run deletes nothing and lists kept and removable directories with a reason", () => {
    const removable = makeDir(NAME);
    const kept = makeDir(OTHER_NAME);

    const report = sweepTempDirs({ dryRun: true }, sweepDeps(2 * HOUR, {
        listOpenFiles: () => [kept],
    }));

    expect(report.outcomes.map(({ path, status }) => [path, status]).sort()).toEqual([
        [removable, "would remove"],
        [kept, "kept"],
    ]);
    expect(report.outcomes.every((outcome) => outcome.reason !== "")).toBe(true);
    expect(existsSync(removable)).toBe(true);
    expect(existsSync(kept)).toBe(true);
});

test("a removal that fails is reported and the sweep goes on", () => {
    const stuck = makeDir("flutter_tools.AAAAAA");
    const removable = makeDir("flutter_tools.BBBBBB");
    chmodSync(join(stuck, "nested"), 0o500);
    try {
        const report = sweepTempDirs({}, sweepDeps(2 * HOUR));

        expect(report.outcomes.map(({ path, status }) => [path, status]).sort()).toEqual([
            [stuck, "failed"],
            [removable, "removed"],
        ]);
        expect(existsSync(removable)).toBe(false);
    } finally {
        chmodSync(join(stuck, "nested"), 0o700);
    }
});

test("an ac-probe directory is kept at 23 hours and removed at 25 in every root, whatever Flutter runs", () => {
    const roots = [
        "tmpdir",
        "tmp",
        "claude",
    ].map((name) => join(scratch, name));
    const paths = roots.map((root) => makeDir("ac-probe.AbC123", root));
    const deps = (age: number): TmpSweepDeps => sweepDeps(age, {
        probeRoots: [
            ...roots,
            join(scratch, "missing"),
        ],
        listProcesses: () => [processEntry({ elapsedSeconds: 72 * HOUR })],
    });

    expect(sweepTempDirs({}, deps(23 * HOUR)).outcomes.map((outcome) => outcome.status)).toEqual([
        "kept",
        "kept",
        "kept",
    ]);
    expect(paths.every((path) => existsSync(path))).toBe(true);
    expect(sweepTempDirs({}, deps(25 * HOUR)).outcomes.map((outcome) => outcome.status)).toEqual([
        "removed",
        "removed",
        "removed",
    ]);
    expect(paths.some((path) => existsSync(path))).toBe(false);
});

test("two roots with one real path list a candidate once", () => {
    const root = join(scratch, "real");
    const path = makeDir("ac-probe.AbC123", root);
    symlinkSync(root, join(scratch, "alias"));

    expect(verdict(path, sweepDeps(25 * HOUR, {
        probeRoots: [
            join(scratch, "alias"),
            root,
        ],
    })).status).toBe("removed");
});

test("--detach relaunches without --detach and deletes nothing", () => {
    const path = makeDir(NAME);
    const relaunches: string[][] = [];
    const deps = sweepDeps(2 * HOUR, {
        spawnDetached: (argv: string[]): void => {
            relaunches.push(argv);
        },
    });

    expect(sweepTempDirs({ detach: true }, deps)).toEqual({
        outcomes: [],
        detached: true,
    });
    sweepTempDirs(
        {
            detach: true,
            dryRun: true,
        },
        deps,
    );

    expect(relaunches).toEqual([
        [
            "tmp",
            "sweep",
        ],
        [
            "tmp",
            "sweep",
            "--dry-run",
        ],
    ]);
    expect(existsSync(path)).toBe(true);
});

test("the default roots follow TMPDIR and CLAUDE_CODE_TMPDIR", () => {
    const original = process.env.CLAUDE_CODE_TMPDIR;
    const uid = process.getuid?.();
    try {
        process.env.CLAUDE_CODE_TMPDIR = scratch;
        const deps = defaultTmpSweepDeps();
        expect(deps.flutterRoots).toEqual([tmpdir()]);
        expect(deps.probeRoots).toEqual([
            tmpdir(),
            "/tmp",
            join(scratch, `claude-${uid}`),
        ]);
        delete process.env.CLAUDE_CODE_TMPDIR;
        expect(defaultTmpSweepDeps().probeRoots[2]).toBe(`/tmp/claude-${uid}`);
    } finally {
        if (original === undefined) {
            delete process.env.CLAUDE_CODE_TMPDIR;
        } else {
            process.env.CLAUDE_CODE_TMPDIR = original;
        }
    }
});
