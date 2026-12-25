import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
    chmodSync,
    closeSync,
    existsSync,
    ftruncateSync,
    mkdirSync,
    mkdtempSync,
    openSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The hook is a shell script under the plugin, not TypeScript, but CI only runs `bun test` here,
// so this is where its contract is pinned: an ac subagent gets a deny that carries the working
// recipe for an unbounded search, and everything else (the main thread, another agent, a bounded
// search, a command it cannot judge) passes silently.
const HOOK = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "..",
    "plugins",
    "ac",
    "hooks",
    "pretooluse-subagent-bash-guard.sh",
);

const SPARSE_BYTES = 115_343_360;

let root: string;
let home: string;
let project: string;
let big: string;
let small: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ac-subagent-bash-guard-"));
    home = join(root, "home");
    project = join(root, "project");
    mkdirSync(home, { recursive: true });
    mkdirSync(project, { recursive: true });

    // A sparse 110 MB file costs no disk space; wc -c reads its size from the inode.
    big = join(root, "big.bin");
    const fd = openSync(big, "w");
    ftruncateSync(fd, SPARSE_BYTES);
    closeSync(fd);

    small = join(root, "small.bin");
    writeFileSync(small, Buffer.alloc(1024, 0x61));
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

interface HookResult {
    exitCode: number;
    stdout: string;
}

function runHook(stdin: string): HookResult {
    const result = Bun.spawnSync(["sh", HOOK], {
        stdin: Buffer.from(stdin),
        env: {
            ...process.env,
            HOME: home,
            TMPDIR: root,
        },
    });

    return {
        exitCode: result.exitCode,
        stdout: result.stdout.toString(),
    };
}

function payload(command: string, agentType?: string, cwd?: string): string {
    return JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command },
        cwd: cwd ?? project,
        agent_type: agentType,
        agent_id: agentType === undefined ? undefined : "a1124775fb6dfdb02",
    });
}

function denyReason(result: HookResult): string {
    expect(result.exitCode).toBe(0);
    const output = JSON.parse(result.stdout) as {
        hookSpecificOutput?: { hookEventName?: string; permissionDecision?: string; permissionDecisionReason?: string };
    };
    expect(output.hookSpecificOutput?.hookEventName).toBe("PreToolUse");
    expect(output.hookSpecificOutput?.permissionDecision).toBe("deny");
    expect(output.hookSpecificOutput?.permissionDecisionReason).toEndWith(
        "\n\nNothing in this command ran, its other parts included.",
    );

    return output.hookSpecificOutput?.permissionDecisionReason ?? "";
}

const silent = { exitCode: 0, stdout: "" };

test("find from the filesystem root is denied with the Glob recipe", () => {
    const reason = denyReason(runHook(payload("find / -name x.py 2>/dev/null | head", "ac:oracle")));

    expect(reason).toContain("Glob");
    expect(reason).toContain("path");
});

test("a root find with -path and -prune is denied", () => {
    const command = "find / -path /System -prune -o -name 'arrays.xml' -path '*ivicar*' -print";

    expect(denyReason(runHook(payload(command, "ac:explore")))).toContain("Glob");
});

test("find over the home directory is denied in every spelling", () => {
    for (const root_ of ["~", "$HOME", '"$HOME"', "${HOME}", "~/", home]) {
        const reason = denyReason(runHook(payload(`find ${root_} -name '*.xcframework'`, "ac:oracle")));

        expect(reason).toContain("Glob");
    }
});

test("a home search with rg, fd or recursive grep is denied", () => {
    for (const command of ["rg -n foo ~", "rg --files /", "fd . /", "fd -e rs foo ~", "grep -rn foo ~", "grep -R foo /"]) {
        denyReason(runHook(payload(command, "ac:plan-worker-junior-high")));
    }
});

test("a root search behind a wrapper, an assignment or a path prefix is denied", () => {
    for (const command of [
        "timeout 60 find / -name x",
        "LC_ALL=C /usr/bin/find / -name x",
        "echo start && find / -name x",
        "files=$(find / -name x | head)",
    ]) {
        denyReason(runHook(payload(command, "ac:oracle")));
    }
});

test("a relative operand resolves against the payload cwd", () => {
    denyReason(runHook(payload("find . -name x", "ac:oracle", home)));
    denyReason(runHook(payload("grep -r foo ..", "ac:oracle", join(home, "one"))));
    expect(runHook(payload("find . -name x", "ac:oracle", project))).toEqual(silent);
});

test("a relative operand is not judged once the command changes directory", () => {
    expect(runHook(payload(`cd ${project} && find . -name x`, "ac:oracle", home))).toEqual(silent);
});

test("a transcript grep names search-history for the denylist agents", () => {
    for (const agent of ["ac:oracle", "ac:librarian", "ac:plan-reviewer", "ac:plan-code-review", "oracle"]) {
        const reason = denyReason(runHook(payload("grep -rl 4f11fdad-acdc ~/.claude/projects", agent)));

        expect(reason).toContain("mcp__plugin_ac_ac__search-history");
    }
});

test("a transcript grep names Grep with path for the other agents", () => {
    for (const agent of ["ac:explore", "ac:plan-worker-junior", "qa-tester"]) {
        const reason = denyReason(runHook(payload("grep -rl 4f11fdad-acdc ~/.claude/projects", agent)));

        expect(reason).toContain("Grep");
        expect(reason).toContain("path");
        expect(reason).not.toContain("mcp__plugin_ac_ac__search-history");
    }
});

test("rg over the projects directory or one project directory is denied", () => {
    denyReason(runHook(payload("rg -l 4f11 $HOME/.claude/projects", "ac:oracle")));
    denyReason(runHook(payload("rg x ~/.claude/projects/p", "ac:explore")));
    denyReason(runHook(payload("grep -R x ~/.claude/projects/-Users-x-app", "ac:explore")));
});

test("cat of the projects directory itself is denied", () => {
    mkdirSync(join(home, ".claude", "projects", "p"), { recursive: true });

    denyReason(runHook(payload("cat ~/.claude/projects", "ac:explore")));
    denyReason(runHook(payload("cat ~/.claude/projects/p", "ac:explore")));
});

test("a regular file under the projects directory is readable", () => {
    const project_ = join(home, ".claude", "projects", "p");
    mkdirSync(join(project_, "memory"), { recursive: true });
    writeFileSync(join(project_, "memory", "MEMORY.md"), "- note\n");
    writeFileSync(join(project_, "s.jsonl"), "{}\n");

    for (const command of [
        "cat ~/.claude/projects/p/memory/MEMORY.md",
        "rg -n foo ~/.claude/projects/p/s.jsonl",
        "grep -n foo $HOME/.claude/projects/p/s.jsonl",
        `cat ${project_}/s.jsonl | head`,
        "grep -rn foo ~/.claude/projects/p/memory",
    ]) {
        expect({ command, result: runHook(payload(command, "ac:explore")) }).toEqual({ command, result: silent });
    }
});

test("a find or search shallower than three levels from the home directory is allowed", () => {
    for (const command of [
        "find ~ -maxdepth 1 -name .zshrc",
        "find ~ -maxdepth 2 -name x",
        "find / -maxdepth 1 -name x",
        "rg --max-depth 1 x ~",
        "rg -d 2 x ~",
        "fd --max-depth=1 foo ~",
        "fd -d 1 foo /",
    ]) {
        expect({ command, result: runHook(payload(command, "ac:explore")) }).toEqual({ command, result: silent });
    }
});

test("a find or search of depth three or more from the home directory is still denied", () => {
    for (const command of ["find ~ -maxdepth 3 -name x", "rg --max-depth 3 x ~", "fd -d 4 foo ~", "find ~ -mindepth 1 -name x"]) {
        denyReason(runHook(payload(command, "ac:explore")));
    }
});

test("strings on a file over 100 MiB is denied with the mmap recipe", () => {
    const reason = denyReason(runHook(payload(`strings ${big} | grep foo`, "ac:oracle")));

    expect(reason).toContain("python3 -I -c");
    expect(reason).toContain("mmap.find");
});

test("a text-mode grep or rg on a file over 100 MiB is denied with the mmap recipe", () => {
    for (const command of [
        `LC_ALL=C grep -a -o 'x' ${big}`,
        `grep -ao x ${big}`,
        `grep --binary-files=text x ${big}`,
        `grep -a -E '.{0,255}X.{0,255}' "${big}"`,
        `rg -a x ${big}`,
        `rg --text x ${big}`,
    ]) {
        expect(denyReason(runHook(payload(command, "ac:librarian")))).toContain("mmap.find");
    }
});

test("a large file named through an earlier assignment is resolved", () => {
    const reason = denyReason(runHook(payload(`B=${big}; LC_ALL=C grep -a -o 'x' $B`, "ac:oracle")));

    expect(reason).toContain("mmap.find");
    expect(denyReason(runHook(payload(`B=${big}; strings "$B" | grep -oE x`, "ac:oracle")))).toContain("mmap.find");
});

test("bounded and ordinary searches pass silently", () => {
    for (const command of [
        "find . -name x",
        "find /Users/x/proj/src -name y",
        `find ${project} -name y`,
        "find ~/Code -name y",
        "grep -r foo src/",
        "grep -n foo /etc/hosts",
        'rg -n "find / -name" docs',
        "rg -n 'grep -rl x ~/.claude/projects' docs",
        'echo "find / -name x"',
        "rg foo",
        "fd -e rs",
        `strings ${small}`,
        `grep -a x ${small}`,
        `grep x ${big}`,
        `strings ${join(root, "missing.bin")}`,
        "ls ~/.claude",
        "grep -rn foo ~/Code/app",
    ]) {
        expect({ command, result: runHook(payload(command, "ac:oracle")) }).toEqual({ command, result: silent });
    }
});

test("an unresolvable operand fails open", () => {
    for (const command of ["find $ROOT -name x", "find `pwd` -name x", `grep -a x $UNSET`, "find ~other -name x"]) {
        expect({ command, result: runHook(payload(command, "ac:oracle")) }).toEqual({ command, result: silent });
    }
});

test("the same denied commands pass from the main thread and from another agent", () => {
    for (const command of ["find / -name x", "grep -rl 4f11 ~/.claude/projects", `strings ${big}`]) {
        expect(runHook(payload(command))).toEqual(silent);
        expect(runHook(payload(command, "general-purpose"))).toEqual(silent);
        expect(runHook(payload(command, "my-plugin:explore"))).toEqual(silent);
    }
});

test("all twelve bare ac agent names are in scope", () => {
    for (const agent of [
        "explore",
        "librarian",
        "oracle",
        "plan-worker-quick",
        "plan-worker-junior",
        "plan-worker-junior-high",
        "plan-worker-senior",
        "plan-reviewer",
        "plan-code-review",
        "auto-verifier",
        "qa-tester",
        "design-director",
    ]) {
        denyReason(runHook(payload("find / -name x", agent)));
    }
});

test("a recursive grep from a repository root is denied with the rg recipe", () => {
    mkdirSync(join(project, ".git"));
    mkdirSync(join(project, "src"));

    for (const command of ['grep -ril "rockalpha" . 2>/dev/null | head -20', `grep -rn foo ${project}`, "grep -R foo"]) {
        const reason = denyReason(runHook(payload(command, "ac:plan-worker-junior-high")));
        expect(reason).toContain("rg");
        expect(reason).toContain(".gitignore");
    }
});

test("a recursive grep below the root, rg from the root, or a repo-less tree pass", () => {
    mkdirSync(join(project, ".git"));
    mkdirSync(join(project, "src"));

    for (const command of [
        "grep -rn foo src",
        "rg -n foo .",
        "grep -n foo README.md",
        "cd src && grep -r foo .",
        "grep -rn foo src/*.ts",
        'grep -rn foo "$DIR"',
        "grep -rn foo $(git ls-files)",
    ]) {
        expect(runHook(payload(command, "ac:plan-worker-junior-high"))).toEqual(silent);
    }
    expect(runHook(payload("grep -r foo .", "ac:explore", root))).toEqual(silent);
    expect(runHook(payload("grep -r foo .", undefined))).toEqual(silent);
});

// The single-file shell replace rule. TMPDIR is a fresh directory per test, so the once-per-command
// markers never leak between tests.
function runEditHook(stdin: string, extraEnv: Record<string, string> = {}): HookResult {
    const result = Bun.spawnSync(["sh", HOOK], {
        stdin: Buffer.from(stdin),
        env: {
            ...process.env,
            HOME: home,
            TMPDIR: root,
            ...extraEnv,
        },
    });

    return {
        exitCode: result.exitCode,
        stdout: result.stdout.toString(),
    };
}

function editPayload(command: string, agentType?: string, sessionId = "s-edit-1"): string {
    return JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command },
        cwd: project,
        session_id: sessionId,
        agent_type: agentType,
        agent_id: agentType === undefined ? undefined : "a1124775fb6dfdb02",
    });
}

const SINGLE_FILE_EDITS = [
    "sed -i 's/foo/bar/' src/app.php",
    "sed -i '' -e 's/foo/bar/' src/app.php",
    "sed -i.bak 's/foo/bar/' src/app.php",
    "sed --in-place -e 's/foo/bar/' src/app.php",
    "perl -pi -e 's/foo/bar/' src/app.php",
    "perl -pi.bak -e 's/foo/bar/' src/app.php",
    "perl -p -i -e 's/foo/bar/' src/app.php",
];

// A python block rewrite is how a worker edits a block too large for an exact-match Edit, so it passes.
const PYTHON_REPLACE = [
    "python3 - <<'EOF'",
    "p='src/app.php'",
    "s=open(p).read()",
    "s=s.replace('old_name','new_name')",
    "open(p,'w').write(s)",
    "EOF",
].join("\n");

const PYTHON_BLOCK_REWRITES = [
    PYTHON_REPLACE,
    "python3 -c \"p='a.txt'; s=open(p).read(); open(p,'w').write(s.replace('x','y'))\"",
    "cat <<'EOF' | python3 -\nfrom pathlib import Path\np=Path('a.txt')\np.write_text(p.read_text().replace('x','y'))\nEOF",
    [
        "python3 - <<'EOF'",
        "# find the old name and replace it; a fix for the bug, no glob involved",
        "p='src/app.php'",
        "s=open(p).read()",
        "open(p,'w').write(s.replace('->find(', '->findOrFail('))",
        "EOF",
    ].join("\n"),
];

test("a single-file shell replace is denied for the plan workers with the Edit rewrite", () => {
    for (const agent of ["ac:plan-worker-senior", "plan-worker-quick"]) {
        for (const command of SINGLE_FILE_EDITS) {
            const reason = denyReason(runEditHook(editPayload(command, agent, `s-${agent.replace(":", "-")}`)));

            expect({ command, mentionsEdit: reason.includes("Edit tool") }).toEqual({ command, mentionsEdit: true });
            expect(reason).toContain("same command again");
        }
    }
});

test("a single-file shell replace under the temp directory passes at once", () => {
    const targets = [`${root}/x.txt`, "/tmp/x.txt", "/private/tmp/x.txt"];

    for (const target of targets) {
        const command = `sed -i 's/a/b/' ${target}`;

        expect({ command, result: runEditHook(editPayload(command, "ac:plan-worker-junior", "s-tmp")) })
            .toEqual({ command, result: silent });
    }

    // A trailing slash on TMPDIR is normalised, and the shell-expanded form is never judged at all.
    expect(runEditHook(editPayload(`sed -i 's/a/b/' ${root}/x.txt`, "ac:plan-worker-junior", "s-tmp-slash"), { TMPDIR: `${root}/` }))
        .toEqual(silent);
    expect(runEditHook(editPayload(`sed -i 's/a/b/' "$TMPDIR/x.txt"`, "ac:plan-worker-junior", "s-tmp-var")))
        .toEqual(silent);
});

test("a path that only starts like the temp directory is still denied, with the Read-first hint", () => {
    // TMPDIR is pinned outside /tmp, fresh per run: on Linux the test root itself sits under /tmp, which is exempt
    // on its own, and the guard keeps its retry markers under TMPDIR.
    const tempRoot = mkdtempSync("/var/tmp/ac-guard-tmpdir-");
    try {
        for (const target of ["src/a.txt", "/tmpfoo/a.txt", `${tempRoot}-other/a.txt`, "/private/tmpfoo/a.txt"]) {
            const reason = denyReason(
                runEditHook(editPayload(`sed -i 's/a/b/' ${target}`, "ac:plan-worker-junior", "s-notmp"), { TMPDIR: tempRoot }),
            );

            expect({ target, readFirst: reason.includes("Read the file first") }).toEqual({ target, readFirst: true });
        }
    } finally {
        rmSync(tempRoot, { recursive: true, force: true });
    }
});

test("a python block rewrite passes for the plan workers, general-purpose and the main thread", () => {
    for (const agent of ["ac:plan-worker-senior", "plan-worker-quick", "ac:plan-worker-junior", "general-purpose", undefined]) {
        for (const command of PYTHON_BLOCK_REWRITES) {
            expect({ agent, command, result: runEditHook(editPayload(command, agent, "s-python")) })
                .toEqual({ agent, command, result: silent });
        }
    }
});

test("the identical command passes on its second attempt, and a new session is denied again", () => {
    const command = "sed -i 's/foo/bar/' src/app.php";
    const first = runEditHook(editPayload(command, "ac:plan-worker-junior", "s-a"));
    denyReason(first);

    expect(runEditHook(editPayload(command, "ac:plan-worker-junior", "s-a"))).toEqual(silent);
    denyReason(runEditHook(editPayload(command, "ac:plan-worker-junior", "s-b")));
    denyReason(runEditHook(editPayload("sed -i 's/a/b/' other.txt", "ac:plan-worker-junior", "s-a")));
});

test("a single-file shell replace is denied once for the main thread and general-purpose too", () => {
    for (const agent of [undefined, "general-purpose"]) {
        for (const command of ["sed -i 's/foo/bar/' src/app.php", "gsed -i 's/foo/bar/' src/app.php"]) {
            const session = `s-${agent ?? "main"}`;
            const reason = denyReason(runEditHook(editPayload(command, agent, session)));

            expect({ agent, command, mentionsEdit: reason.includes("Edit tool") }).toEqual({ agent, command, mentionsEdit: true });
            expect(runEditHook(editPayload(command, agent, session))).toEqual(silent);
        }
    }
});

test("the main thread is judged for shell edits only, never for the search rules", () => {
    for (const command of ["find / -name x", "grep -ril x .", "ls -la", "git status"]) {
        expect({ command, result: runEditHook(editPayload(command, undefined, "s-main-search")) })
            .toEqual({ command, result: silent });
    }
});

test("words in a trailing comment are not operands", () => {
    denyReason(runEditHook(editPayload("sed -i 's/a/b/' f.txt # TODO find callers for this", "ac:plan-worker-junior", "s-comment")));
});

test("a single-file shell replace passes for every agent that is not a worker or general-purpose", () => {
    const shapes = [
        "sed -i 's/foo/bar/' src/app.php",
        "perl -pi -e 's/foo/bar/' src/app.php",
    ];

    for (const agent of ["ac:oracle", "ac:explore", "ac:qa-tester"]) {
        for (const command of shapes) {
            expect({ agent, command, result: runEditHook(editPayload(command, agent)) })
                .toEqual({ agent, command, result: silent });
        }
    }
});

test("bulk rewrites, analysis scripts and non-editing commands pass for a worker", () => {
    for (const command of [
        "sed -i 's/foo/bar/' a.php b.php",
        "find . -name '*.php' | xargs sed -i 's/foo/bar/'",
        "git ls-files '*.php' | xargs perl -pi -e 's/foo/bar/'",
        "for f in a.php b.php; do sed -i 's/x/y/' \"$f\"; done",
        "sed -i 's/foo/bar/' src/*.php",
        "sed -n '1,20p' src/app.php",
        "sed 's/foo/bar/' src/app.php > out.php",
        "perl -ne 'print if /x/' src/app.php",
        'echo "sed -i x y"',
        "python3 - <<'EOF'\np='a.txt'\ns=open(p).read()\nprint(s.replace('x','y'))\nEOF",
        [
            "python3 - <<'EOF'",
            "from pathlib import Path",
            "for p in Path('.').rglob('*.php'):",
            "    p.write_text(p.read_text().replace('x','y'))",
            "EOF",
        ].join("\n"),
        [
            "python3 - <<'EOF'",
            "open('a','w').write(open('a').read().replace('x','y'))",
            "open('b','w').write(open('b').read().replace('x','y'))",
            "open('c','w').write(open('c').read().replace('x','y'))",
            "open('d','w').write(open('d').read().replace('x','y'))",
            "EOF",
        ].join("\n"),
        "python3 scripts/migrate.py",
        "python3 - <<'EOF'\nimport sys\nsys.stdout.write(open('a.txt').read().replace('x','y'))\nEOF",
        "python3 - <<'EOF'\nfor p in ['a.txt','b.txt']:\n    open(p,'w').write(open(p).read().replace('x','y'))\nEOF",
    ]) {
        expect({ command, result: runEditHook(editPayload(command, "ac:plan-worker-senior")) })
            .toEqual({ command, result: silent });
    }
});

test("a sed on /dev/null changes no file, so it passes", () => {
    for (const agent of [undefined, "ac:plan-worker-senior"]) {
        expect(runEditHook(editPayload("sed -i '' 's/a/b/' /dev/null 2>/dev/null; git status", agent, "s-null"))).toEqual(silent);
    }
});

test("a main-thread command no rule can match exits before jq starts", () => {
    const bin = join(root, "bin");
    const log = join(root, "jq.log");
    mkdirSync(bin);
    writeFileSync(join(bin, "jq"), `#!/bin/sh\necho jq >> "${log}"\nexec "${Bun.which("jq")}" "$@"\n`);
    chmodSync(join(bin, "jq"), 0o755);
    const env = { PATH: `${bin}:${process.env.PATH}` };

    expect(runEditHook(editPayload("git status --short", undefined, "s-fast"), env)).toEqual(silent);
    expect(existsSync(log)).toBe(false);

    denyReason(runEditHook(editPayload("sed -i 's/a/b/' f.txt", undefined, "s-fast"), env));
    denyReason(runEditHook(editPayload("find / -name x", "ac:plan-worker-senior", "s-fast"), env));
});

test("AC_BASH_EDIT_GUARD=0 turns only the edit rule off", () => {
    expect(runEditHook(editPayload("sed -i 's/foo/bar/' src/app.php", "ac:plan-worker-senior"), { AC_BASH_EDIT_GUARD: "0" }))
        .toEqual(silent);
    denyReason(runEditHook(editPayload("find / -name x", "ac:plan-worker-senior"), { AC_BASH_EDIT_GUARD: "0" }));
});

// Rule f: a whole-file read, a search or a heredoc write through the shell is steered to Read, Grep or Write,
// once per class per agent. The test root sits under TMPDIR (and on macOS under /var/folders), both of which the
// rule exempts, so these tests use a project under /var/tmp and name it through CLAUDE_PROJECT_DIR.
describe("whole test suites from a plan worker", () => {
    const WHOLE_SUITES = [
        "flutter test",
        "flutter test --no-pub 2>&1 | tail -5",
        "cd app && timeout 600 flutter test --concurrency=2 > /tmp/t.log 2>&1",
        "flutter test -j 2 -r compact test/",
        "php artisan test --parallel --processes=4",
        "vendor/bin/pest",
        "php -d memory_limit=1G vendor/bin/phpunit -c phpunit.xml",
        "vendor/bin/pest --compact --configuration=phpunit.xml.dist",
        "composer test",
    ];

    const NARROW_RUNS = [
        "flutter test test/ui/button_test.dart",
        "flutter test --no-pub $FILES",
        "flutter test --plain-name 'signs in'",
        "flutter test test/ui",
        "flutter build web",
        "php artisan test --filter=PoolTest",
        "php artisan migrate --env=testing",
        "vendor/bin/pest tests/Feature/PoolTest.php",
        "vendor/bin/pest --group billing",
        "composer test -- --filter=PoolTest",
        "flutter test `git diff --name-only -- test`",
        "cat > run.sh <<'EOF'\nflutter test\nEOF",
        "git commit -F - <<'EOF'\nfix: x\n\nflutter test\nEOF",
        "vendor/bin/pest --shard=1/4",
        "vendor/bin/pest --test-directory=tests/Unit",
        "vendor/bin/phpunit --covers=App\\\\Pool",
        "vendor/bin/phpunit -c phpunit.unit.xml",
        "flutter test --shard-index=0 --total-shards=8",
        "rg -n 'flutter test' test/ui/button_test.dart | wc -l",
    ];

    test("each spelling is denied once per agent and names the related tests", () => {
        for (const command of WHOLE_SUITES) {
            const reason = denyReason(runHook(payload(command, "ac:plan-worker-senior")));
            expect(reason).toContain("orchestrator");
            expect(reason).toContain("one command");
            expect(runHook(payload(command, "ac:plan-worker-senior"))).toEqual(silent);
            rmSync(join(root, "ac-suite-guard"), { recursive: true, force: true });
        }
    });

    test("a run that names a file, a directory or a filter passes", () => {
        for (const command of NARROW_RUNS) {
            expect({ command, ...runHook(payload(command, "ac:plan-worker-junior-high")) }).toEqual({
                command,
                ...silent,
            });
        }
    });

    test("the main thread and the reviewers run the whole suite freely", () => {
        for (const agent of [undefined, "ac:oracle", "ac:plan-code-review", "general-purpose"]) {
            expect(runHook(payload("flutter test", agent))).toEqual(silent);
        }
    });

    test("AC_SUITE_GUARD=0 turns the rule off", () => {
        expect(runEditHook(payload("flutter test", "ac:plan-worker-senior"), { AC_SUITE_GUARD: "0" })).toEqual(silent);
    });
});

describe("file operations through the shell", () => {
    let fileProject: string;

    beforeEach(() => {
        fileProject = mkdtempSync("/var/tmp/ac-file-guard-");
        mkdirSync(join(fileProject, "src"));
        writeFileSync(join(fileProject, "README.md"), "# readme\n");
    });

    afterEach(() => {
        rmSync(fileProject, { recursive: true, force: true });
    });

    function runFileHook(stdin: string, extraEnv: Record<string, string> = {}): HookResult {
        const result = Bun.spawnSync(["sh", HOOK], {
            stdin: Buffer.from(stdin),
            env: {
                ...process.env,
                HOME: home,
                TMPDIR: root,
                CLAUDE_PROJECT_DIR: fileProject,
                ...extraEnv,
            },
        });

        return {
            exitCode: result.exitCode,
            stdout: result.stdout.toString(),
        };
    }

    function filePayload(command: string, agentType: string | undefined, agentId?: string, cwd?: string): string {
        return JSON.stringify({
            hook_event_name: "PreToolUse",
            tool_name: "Bash",
            tool_input: { command },
            cwd: cwd ?? fileProject,
            session_id: "s-file-1",
            agent_type: agentType,
            agent_id: agentId,
        });
    }

    function expectPass(commands: string[], agentType = "ac:plan-worker-junior", extraEnv: Record<string, string> = {}): void {
        commands.forEach((command, i) => {
            expect({ command, result: runFileHook(filePayload(command, agentType, `a-pass-${i}`), extraEnv) })
                .toEqual({ command, result: silent });
        });
    }

    function expectDeny(commands: string[], needle: string, agentType = "ac:plan-worker-junior"): void {
        commands.forEach((command, i) => {
            const result = runFileHook(filePayload(command, agentType, `a-deny-${agentType.replace(":", "-")}-${i}`));
            const reason = result.stdout === "" ? "" : denyReason(result);

            expect({ command, steered: reason.includes(needle) }).toEqual({ command, steered: true });
        });
    }

    const HEREDOC_WRITE = "cat > notes.md <<'EOF'\n# notes\nsome $text `here`\nEOF";

    test("each class is denied once per agent, then passes, and is denied again for another agent", () => {
        for (const [first, second, needle] of [
            ["cat README.md", "sed -n '1,5p' src/app.ts", "Read tool"],
            ["rg -n foo src", "grep -rn bar .", "Grep tool"],
            [HEREDOC_WRITE, "cat <<EOF > src/b.ts\nplain\nEOF", "Write tool"],
        ] as const) {
            expect(denyReason(runFileHook(filePayload(first, "ac:plan-worker-junior", "a-one")))).toContain(needle);
            expect(runFileHook(filePayload(first, "ac:plan-worker-junior", "a-one"))).toEqual(silent);
            expect(runFileHook(filePayload(second, "ac:plan-worker-junior", "a-one"))).toEqual(silent);
            expect(denyReason(runFileHook(filePayload(second, "ac:plan-worker-junior", "a-two")))).toContain(needle);
        }
    });

    test("the main thread and general-purpose are covered, the main thread keyed on its session", () => {
        for (const [agent, agentId] of [[undefined, undefined], ["general-purpose", "a-gp"]] as const) {
            expect(denyReason(runFileHook(filePayload("cat README.md", agent, agentId)))).toContain("Read tool");
            expect(runFileHook(filePayload("cat README.md", agent, agentId))).toEqual(silent);
            expect(denyReason(runFileHook(filePayload("grep -n foo README.md", agent, agentId)))).toContain("Grep tool");
        }
    });

    test("an agent outside the ac namespace is left alone", () => {
        expectPass(["cat README.md", "rg foo", HEREDOC_WRITE], "my-plugin:explore");
    });

    test("every read shape is steered to Read", () => {
        expectDeny([
            "cat README.md",
            "sed -n '10,40p' src/app.ts",
            "sed -n 5p src/app.ts",
            "sed -n '10,$p' src/app.ts",
            "head -n 50 README.md",
            "head -20 README.md",
            "head README.md",
            "cat README.md | head -n 20",
            "sed -n '1,400p' src/app.ts | head",
            "cat a.md; echo ---; cat b.md",
            "sed -n '1,5p' a.md && printf '\\n' && sed -n '1,5p' b.md",
            "cd src && cat app.ts",
            `cd ${fileProject} && sed -n '1,9p' README.md`,
            `cat "${fileProject}/README.md"`,
        ], "Read tool");
    });

    test("every search shape is steered to Grep", () => {
        expectDeny([
            "grep -rn foo src",
            "grep -n foo README.md",
            "grep -R foo",
            "rg foo",
            "rg -n foo src",
            "rg -l foo -g '*.ts'",
            "LC_ALL=C grep -rn foo src 2>/dev/null",
            "cd src && rg -n foo",
        ], "Grep tool");
    });

    test("every heredoc write shape is steered to Write", () => {
        expectDeny([
            HEREDOC_WRITE,
            "cat <<EOF > src/b.ts\nplain text\nEOF",
            'cat > src/a.ts << "EOF"\nexport const a = $b;\nEOF\n',
            "cd src && cat > a.ts <<'EOF'\nx\nEOF",
        ], "Write tool");
    });

    test("agents without Write get no heredoc deny, but a read is still steered", () => {
        for (const agent of [
            "ac:explore",
            "explore",
            "ac:oracle",
            "ac:librarian",
            "ac:plan-reviewer",
            "ac:plan-code-review",
            "ac:design-director",
        ]) {
            expectPass([HEREDOC_WRITE], agent);
            expectDeny(["cat README.md"], "Read tool", agent);
        }
    });

    test("ac:auto-verifier runs criterion commands as written, so no class is steered", () => {
        for (const agent of ["ac:auto-verifier", "auto-verifier"]) {
            expectPass([HEREDOC_WRITE, "cat README.md", "rg -F 'pin' src"], agent);
        }
    });

    test("scratch, system and transcript paths pass", () => {
        expectPass([
            `cat ${root}/x.txt`,
            "cat /tmp/x.txt",
            "cat /private/tmp/x.txt",
            "sed -n '1,5p' /var/folders/ab/T/x.txt",
            "head -n 5 /dev/null",
            "head /proc/cpuinfo",
            "cat > /tmp/x <<EOF\nscratch\nEOF",
            `rg foo ${root}`,
        ]);
        // Point HOME inside the project, so only the projects exemption can let the transcript read through.
        expectPass(
            ["cat ~/.claude/projects/p/memory/MEMORY.md", "rg foo ~/.claude/projects/p/s.jsonl"],
            "ac:plan-worker-junior",
            { HOME: fileProject },
        );
    });

    test("a path outside the project passes, and the payload cwd stands in for an unset project dir", () => {
        expectPass(["cat /etc/hosts", "grep -n foo /etc/hosts", "sed -n '1,5p' /Users/x/other/a.md"]);

        const env: Record<string, string | undefined> = { ...process.env, HOME: home, TMPDIR: root };
        delete env.CLAUDE_PROJECT_DIR;
        const run = (command: string, agentId: string): HookResult => {
            const result = Bun.spawnSync(["sh", HOOK], {
                stdin: Buffer.from(filePayload(command, "ac:plan-worker-junior", agentId)),
                env,
            });

            return { exitCode: result.exitCode, stdout: result.stdout.toString() };
        };
        expect(denyReason(run("cat README.md", "a-cwd-1"))).toContain("Read tool");
        expect(run("cat /var/tmp/elsewhere/a.md", "a-cwd-2")).toEqual(silent);
    });

    test("lock, map, transcript, minified and binary files pass", () => {
        expectPass([
            "cat s.jsonl",
            "cat app.js.map",
            "cat composer.lock",
            "cat bun.lock",
            "cat pubspec.lock",
            "cat yarn.lock",
            "cat package-lock.json",
            "cat app.min.js",
            "head logo.png",
            "head photo.JPEG",
            "cat data.sqlite",
            "sed -n '1,5p' a.pdf",
            "rg foo dump.db",
        ]);
    });

    test("cat with a flag, a regex sed address or the l command passes", () => {
        expectPass([
            "cat -A a.md",
            "cat -v a.md",
            "cat -e a.md",
            "cat -n a.md",
            "cat -s a.md",
            "sed -n '/start/,/end/p' a.md",
            "sed -n '1,5l' a.md",
            "sed -n l a.md",
            "head -c 100 a.md",
        ]);
    });

    test("a grep or rg flag the Grep tool lacks passes", () => {
        expectPass([
            "grep -v foo a.md",
            "grep -rv foo src",
            "rg --invert-match foo",
            "grep -rL foo src",
            "grep --files-without-match -r foo src",
            "rg -z foo",
            "grep -Z -r foo src",
            "grep -a foo a.md",
            "rg --text foo",
            "rg --json foo",
            "rg -ob foo",
            "rg -o -b foo",
            "rg --no-ignore foo",
            "rg -u foo",
            "rg -uu foo",
            "rg --hidden foo",
            "rg -F 'a.b(' src",
            "grep -rF 'a.b(' src",
            "rg -q foo src",
            "grep -rq foo src",
            "rg -P '(?<=a)b' src",
            "rg --pcre2 foo",
            "rg --type-list",
        ]);
    });

    test("a search inside a dependency, build or git directory passes", () => {
        expectPass([
            "rg foo node_modules/x",
            "grep -rn foo vendor",
            "rg foo .dart_tool",
            "rg foo build",
            "rg foo dist/a.js",
            "rg foo ios/Pods",
            "rg foo .pub-cache",
            "grep -rn foo .git",
            "cd node_modules && rg foo",
        ]);
    });

    test("a substitution, a mixed command, a pipe or a redirect passes", () => {
        expectPass([
            "cat $(git ls-files | head -1)",
            "cat `ls | head -1`",
            'echo "$(cat README.md)"',
            "git status; cat README.md",
            "cat README.md && bun test",
            "ls; head README.md",
            "wc -l README.md",
            "tail -n 20 README.md",
            "jq . a.json",
            "awk 'NR<5' a.md",
            "cat README.md | grep foo",
            "cat README.md | wc -l",
            "rg foo | head",
            "grep -rn foo src | head -5",
            "sed -n '1,5p' a.md | sort",
            "cat a.md > b.md",
            "head a.md >> out.md",
            "cat src/*.ts",
            "cat a.md b.md",
            "cat",
            "grep foo",
            "cat >> notes.md <<'EOF'\nmore\nEOF",
            "cat > a.md <<EOF\n$(date)\nEOF",
            "cat > a.md <<'EOF'\nx\nEOF\nbun test",
            "cat > $OUT <<'EOF'\nx\nEOF",
        ]);
    });

    test("AC_BASH_FILE_GUARD=0 turns only the file rule off", () => {
        expectPass(["cat README.md", "rg foo", HEREDOC_WRITE], "ac:plan-worker-junior", { AC_BASH_FILE_GUARD: "0" });
        expectPass(["cat README.md"], "general-purpose", { AC_BASH_FILE_GUARD: "0" });
        expect(
            denyReason(
                runFileHook(filePayload("sed -i 's/a/b/' README.md", "ac:plan-worker-junior", "a-off"), {
                    AC_BASH_FILE_GUARD: "0",
                }),
            ),
        ).toContain("Edit tool");
    });
});

test("an unparseable payload or an absent command fails open", () => {
    expect(runHook("not json")).toEqual(silent);
    expect(runHook("")).toEqual(silent);
    expect(runHook(JSON.stringify({ agent_type: "ac:oracle", tool_input: {} }))).toEqual(silent);
});
