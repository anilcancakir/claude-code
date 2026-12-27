import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The project hook denies a `git commit` or `git push` whose cli/ac content differs from the content
// `bun run verify` last passed on, so the golden rule holds without re-running a 270 s suite per commit.
const HOOK = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", ".claude", "hooks", "cli-verify-gate.sh");

const GIT_ENV = {
    GIT_AUTHOR_NAME: "Gate Test",
    GIT_AUTHOR_EMAIL: "gate@test.invalid",
    GIT_COMMITTER_NAME: "Gate Test",
    GIT_COMMITTER_EMAIL: "gate@test.invalid",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
};

let scratch: string;
let repo: string;

function git(cwd: string, ...args: string[]): string {
    const result = Bun.spawnSync(["git", ...args], { cwd, env: { ...process.env, ...GIT_ENV } });
    if (result.exitCode !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`);
    }

    return result.stdout.toString();
}

function write(root: string, path: string, content: string): void {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
}

function record(root: string): number {
    return Bun.spawnSync(["sh", HOOK, "record"], { cwd: join(root, "cli", "ac"), env: { ...process.env, ...GIT_ENV } })
        .exitCode;
}

interface HookResult {
    exitCode: number;
    stdout: string;
}

function runHook(command: string, cwd: string = repo, toolName = "Bash"): HookResult {
    const payload = {
        hook_event_name: "PreToolUse",
        cwd,
        tool_name: toolName,
        tool_input: { command },
    };
    const result = Bun.spawnSync(["sh", HOOK], {
        stdin: Buffer.from(JSON.stringify(payload)),
        env: { ...process.env, ...GIT_ENV },
    });

    return { exitCode: result.exitCode, stdout: result.stdout.toString() };
}

function expectDeny(result: HookResult): string {
    expect(result.exitCode).toBe(0);
    const output = JSON.parse(result.stdout) as {
        hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
    };
    expect(output.hookSpecificOutput.permissionDecision).toBe("deny");

    return output.hookSpecificOutput.permissionDecisionReason;
}

function expectSilent(result: HookResult): void {
    expect(result).toEqual({ exitCode: 0, stdout: "" });
}

beforeEach(() => {
    scratch = realpathSync(mkdtempSync(join(tmpdir(), "ac-verify-gate-")));
    repo = join(scratch, "repo");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    write(repo, "cli/ac/package.json", '{\n    "name": "@anilcancakir/ac-cli"\n}\n');
    write(repo, "cli/ac/src/a.ts", "export const a = 1;\n");
    write(repo, "docs/readme.md", "# readme\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "init");
});

afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
});

describe("branches that CI checks", () => {
    beforeEach(() => {
        git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
        git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
        git(repo, "switch", "-q", "-c", "feat/x");
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        git(repo, "add", "-A");
    });

    test("allows an unverified commit and push of a branch other than main", () => {
        expectSilent(runHook("git commit -m x"));
        git(repo, "commit", "-q", "-m", "x");

        expectSilent(runHook("git push -u origin feat/x"));
        expectSilent(runHook("git push"));
    });

    /** Leave the branch as `git push -u origin feat/x` does: tracked, with nothing left to push. */
    function trackPushedBranch(): void {
        git(repo, "commit", "-q", "-m", "x");
        git(repo, "config", "remote.origin.url", "/nowhere");
        git(repo, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
        git(repo, "config", "branch.feat/x.remote", "origin");
        git(repo, "config", "branch.feat/x.merge", "refs/heads/feat/x");
        git(repo, "update-ref", "refs/remotes/origin/feat/x", "HEAD");
    }

    test.each([
        "git push origin HEAD:main",
        "git push origin +feat/x:refs/heads/main",
        "git push origin main",
        "git push --all origin",
        "git push --mirror",
    ])("still gates a push that reaches main after the branch was pushed: %s", (command) => {
        trackPushedBranch();
        git(repo, "branch", "-f", "main", "HEAD");

        expectDeny(runHook(command));
    });

    test("judges the branch a push sends to main, not the one checked out", () => {
        trackPushedBranch();
        git(repo, "switch", "-q", "main");

        expectDeny(runHook("git push origin feat/x:main"));
        expectSilent(runHook("git push origin main"));
    });

    test("still gates a plain push when the branch pushes to main", () => {
        git(repo, "commit", "-q", "-m", "x");
        git(repo, "config", "remote.origin.url", "/nowhere");
        git(repo, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
        git(repo, "config", "branch.feat/x.remote", "origin");
        git(repo, "config", "branch.feat/x.merge", "refs/heads/main");
        git(repo, "config", "push.default", "upstream");

        expectDeny(runHook("git push"));
    });

    test("still gates a detached HEAD and a command that switches branch first", () => {
        expectDeny(runHook("git switch main && git commit -m x"));

        git(repo, "commit", "-q", "-m", "x");
        git(repo, "switch", "-q", "--detach");
        expectDeny(runHook("git push origin HEAD:refs/heads/y"));
    });
});

describe("commit gate", () => {
    test("denies a staged cli/ac change that verify never recorded", () => {
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        git(repo, "add", "-A");

        expect(expectDeny(runHook('git commit -m "change a"'))).toContain("bun run verify");
    });

    test("allows the commit once verify recorded exactly the staged content", () => {
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        write(repo, "cli/ac/src/b.ts", "export const b = 1;\n");
        git(repo, "add", "-A");
        expect(record(repo)).toBe(0);

        expectSilent(runHook('git commit -m "change a"'));
    });

    test("denies when the content changed after verify recorded it", () => {
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        expect(record(repo)).toBe(0);
        write(repo, "cli/ac/src/a.ts", "export const a = 3;\n");
        git(repo, "add", "-A");

        expectDeny(runHook("git commit -m x"));
    });

    test("denies a partial commit when verify ran on a worktree holding more than the index", () => {
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        write(repo, "cli/ac/src/b.ts", "export const b = 1;\n");
        expect(record(repo)).toBe(0);
        git(repo, "add", "cli/ac/src/a.ts");

        expectDeny(runHook("git commit -m x"));
    });

    test("allows a commit that stages nothing under cli/ac", () => {
        write(repo, "docs/readme.md", "# readme\n\nmore\n");
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        git(repo, "add", "docs/readme.md");

        expectSilent(runHook("git commit -m docs"));
    });

    test("checks the tracked worktree for commit -a", () => {
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        expectDeny(runHook('git commit -am "all"'));

        expect(record(repo)).toBe(0);
        expectSilent(runHook('git commit -am "all"'));
    });

    test("resolves the repository from -C and from a leading cd", () => {
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        git(repo, "add", "-A");

        expectDeny(runHook(`git -C ${repo} commit -m x`, scratch));
        expectDeny(runHook(`cd ${repo} && git add -A && git commit -m x`, scratch));
    });

    test("shares the record across worktrees of one repository", () => {
        const tree = join(scratch, "wt");
        git(repo, "worktree", "add", "-q", tree, "-b", "side");
        write(tree, "cli/ac/src/a.ts", "export const a = 2;\n");
        git(tree, "add", "-A");
        expect(record(tree)).toBe(0);

        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        git(repo, "add", "-A");
        expectSilent(runHook("git commit -m x"));
    });
});

describe("commands that change the index before the commit runs", () => {
    test("denies staging and committing cli/ac changes in one command", () => {
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");

        const reason = expectDeny(runHook('git add -A && git commit -m "x" && git push'));
        expect(reason).toContain("separate");
    });

    test("allows staging and committing in one command when cli/ac is untouched", () => {
        write(repo, "docs/readme.md", "# readme\n\nmore\n");

        expectSilent(runHook('git add -A && git commit -m "docs"'));
    });

    test("denies a pathspec commit that reaches cli/ac and allows one that does not", () => {
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        write(repo, "docs/readme.md", "# readme\n\nmore\n");

        expectDeny(runHook("git commit -m x cli/ac/src/a.ts"));
        expectSilent(runHook("git commit -m x docs/readme.md"));
    });
});

describe("command parsing", () => {
    test("reads a heredoc message as one argument, not as flags or separators", () => {
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        git(repo, "add", "-A");
        expect(record(repo)).toBe(0);
        git(repo, "add", "-A");
        write(repo, "cli/ac/src/a.ts", "export const a = 3;\n");

        const command = 'git commit -m "$(cat <<\'EOF\'\ndrop the -a flag && cd /tmp; git push\nEOF\n)"';
        expectSilent(runHook(command));
    });

    test("composes relative cd segments", () => {
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        git(repo, "add", "-A");

        expectDeny(runHook("cd cli/ac && echo checked && cd ../.. && git commit -m x"));
    });

    test("names the paths that differ from the last record", () => {
        expect(record(repo)).toBe(0);
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        git(repo, "add", "-A");

        expect(expectDeny(runHook("git commit -m x"))).toContain("cli/ac/src/a.ts");
    });
});

describe("records", () => {
    test("keeps earlier records, so a second worktree's verify does not void the first", () => {
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        git(repo, "add", "-A");
        expect(record(repo)).toBe(0);
        write(repo, "cli/ac/src/a.ts", "export const a = 3;\n");
        expect(record(repo)).toBe(0);
        git(repo, "checkout", "--", "cli/ac/src/a.ts");

        expectSilent(runHook("git commit -m x"));
    });
});

describe("push gate", () => {
    test("denies a push whose HEAD cli/ac content was not verified, allows it once recorded", () => {
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        git(repo, "commit", "-q", "-am", "unverified");
        expectDeny(runHook("git push origin main"));

        expect(record(repo)).toBe(0);
        expectSilent(runHook("git push origin main"));
    });

    test("allows a new branch without an upstream when cli/ac matches the remote default branch", () => {
        const origin = join(scratch, "origin.git");
        git(scratch, "init", "-q", "--bare", origin);
        git(repo, "remote", "add", "origin", origin);
        git(repo, "push", "-q", "origin", "main");
        git(repo, "remote", "set-head", "origin", "main");
        git(repo, "switch", "-q", "-c", "docs-fix");
        write(repo, "docs/readme.md", "# readme\n\nmore\n");
        git(repo, "commit", "-q", "-am", "docs");

        expectSilent(runHook("git push -u origin docs-fix"));
    });
});

describe("silence outside its scope", () => {
    test("ignores other tools, other git verbs and other repositories", () => {
        write(repo, "cli/ac/src/a.ts", "export const a = 2;\n");
        git(repo, "add", "-A");
        expectSilent(runHook("git commit -m x", repo, "Read"));
        expectSilent(runHook("git status && git diff --cached"));
        expectSilent(runHook('echo "git commit is not run here"'));

        const other = join(scratch, "other");
        mkdirSync(other);
        git(other, "init", "-q", "-b", "main");
        write(other, "cli/ac/src/a.ts", "x\n");
        git(other, "add", "-A");
        expectSilent(runHook("git commit -m x", other));
    });

    test("passes input it cannot parse", () => {
        const result = Bun.spawnSync(["sh", HOOK], { stdin: Buffer.from("not json") });

        expectSilent({ exitCode: result.exitCode, stdout: result.stdout.toString() });
    });
});
