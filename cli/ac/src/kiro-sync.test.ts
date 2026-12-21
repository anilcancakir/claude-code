import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { syncKiro } from "./kiro-sync.ts";

let root: string;
let home: string;

function write(relativePath: string, content: string): string {
    const file = join(root, relativePath);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);

    return file;
}

function read(relativePath: string): string {
    return readFileSync(join(root, relativePath), "utf8");
}

function sync() {
    return syncKiro(root, { home });
}

function excludeText(): string {
    return readFileSync(join(root, ".git", "info", "exclude"), "utf8");
}

/** Runs `action` with stderr captured and returns what it wrote. */
function captureStderr(action: () => void): string {
    const original = process.stderr.write;
    let captured = "";
    process.stderr.write = ((chunk: string | Uint8Array) => {
        captured += String(chunk);

        return true;
    }) as typeof process.stderr.write;
    try {
        action();
    } finally {
        process.stderr.write = original;
    }

    return captured;
}

beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "ac-kiro-sync-")));
    home = realpathSync(mkdtempSync(join(tmpdir(), "ac-kiro-home-")));
    execFileSync("git", ["init", "-q", root]);
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
});

describe("rule steering", () => {
    test("a scoped rule becomes a fileMatch steering file with minimatch patterns", () => {
        write(".claude/rules/api/auth.md", '---\npaths:\n  - "src/api/**"\n  - "*.php"\n---\n\n# Auth\n');

        const result = sync();

        expect(result).toEqual({ root, written: 1, removed: 0 });
        expect(read(".kiro/steering/claude-rule-api--auth.md")).toBe(
            [
                "---",
                "inclusion: fileMatch",
                'fileMatchPattern: ["src/api","src/api/**","**/*.php","**/*.php/**"]',
                "---",
                "Project rule from .claude/rules/api/auth.md:",
                "",
                "# Auth",
                "",
            ].join("\n"),
        );
    });

    test("an unscoped rule is always on", () => {
        write(".claude/rules/golden rules.md", "# Golden\n");

        sync();

        expect(read(".kiro/steering/claude-rule-golden-rules.md")).toBe(
            "---\ninclusion: always\n---\nProject rule from .claude/rules/golden rules.md:\n\n# Golden\n",
        );
    });

    test("rules whose slugs collide get a numeric suffix", () => {
        write(".claude/rules/a b.md", "one");
        write(".claude/rules/a-b.md", "two");

        sync();

        expect(read(".kiro/steering/claude-rule-a-b.md")).toContain("one");
        expect(read(".kiro/steering/claude-rule-a-b-2.md")).toContain("two");
    });
});

describe("nested CLAUDE.md", () => {
    test("a nested file is scoped to its directory; the root file and ignored files are not mirrored", () => {
        write("CLAUDE.md", "root instructions");
        write(".gitignore", "vendor/\n");
        write("packages/api/CLAUDE.md", "\napi instructions\n");
        write("vendor/lib/CLAUDE.md", "vendored");

        sync();

        expect(read(".kiro/steering/claude-md-packages--api.md")).toBe(
            [
                "---",
                "inclusion: fileMatch",
                'fileMatchPattern: ["packages/api/**"]',
                "---",
                "Instructions from packages/api/CLAUDE.md:",
                "",
                "api instructions",
                "",
            ].join("\n"),
        );
        expect(existsSync(join(root, ".kiro", "steering", "claude-md-vendor--lib.md"))).toBe(false);
        expect(existsSync(join(root, ".kiro", "steering", "claude-md-.md"))).toBe(false);
    });

    test("the .claude/CLAUDE.md of the project is not mirrored", () => {
        write(".claude/CLAUDE.md", "loaded as an agent resource already");

        expect(sync()).toEqual({ root, written: 0, removed: 0 });
        expect(existsSync(join(root, ".kiro"))).toBe(false);
    });

    test("a directory that is not a git repository is not scanned", () => {
        const plain = realpathSync(mkdtempSync(join(tmpdir(), "ac-kiro-plain-")));
        try {
            mkdirSync(join(plain, "pkg"));
            writeFileSync(join(plain, "pkg", "CLAUDE.md"), "x");
            mkdirSync(join(plain, ".claude", "rules"), { recursive: true });
            writeFileSync(join(plain, ".claude", "rules", "r.md"), "rule");

            const result = syncKiro(plain, { home });

            expect(result.written).toBe(1);
            expect(existsSync(join(plain, ".kiro", "steering", "claude-md-pkg.md"))).toBe(false);
        } finally {
            rmSync(plain, { recursive: true, force: true });
        }
    });
});

describe("imports", () => {
    test("a project import and a home import become always-on steering", () => {
        write("docs/style.md", "# Style\n");
        mkdirSync(join(home, ".claude"), { recursive: true });
        writeFileSync(join(home, ".claude", "mine.md"), "personal\n");
        write("CLAUDE.md", "@docs/style.md\n");
        write("CLAUDE.local.md", "@~/.claude/mine.md\n");

        sync();

        expect(read(".kiro/steering/claude-import-style.md")).toBe(
            "---\ninclusion: always\n---\nImported by the project CLAUDE.md: docs/style.md\n\n# Style\n",
        );
        expect(read(".kiro/steering/claude-import-mine.md")).toContain(
            "Imported by the project CLAUDE.md: ~/.claude/mine.md\n\npersonal\n",
        );
    });

    test("imports with the same base name get a numeric suffix", () => {
        write("a/notes.md", "first");
        write("b/notes.md", "second");
        write("CLAUDE.md", "@a/notes.md @b/notes.md\n");

        sync();

        expect(read(".kiro/steering/claude-import-notes.md")).toContain("first");
        expect(read(".kiro/steering/claude-import-notes-2.md")).toContain("second");
    });
});

describe("skills", () => {
    test("a skill with a description and no name is copied under its directory name", () => {
        write(".claude/skills/deploy/SKILL.md", "---\ndescription: Ship it\n---\n# Deploy\n\nSteps.\n");
        write(".claude/skills/named/SKILL.md", "---\nname: named\ndescription: Already fine\n---\nbody\n");
        write(".claude/skills/nodesc/SKILL.md", "---\nallowed-tools: Bash\n---\nbody\n");
        write(".claude/skills/plain/SKILL.md", "no frontmatter\n");

        const result = sync();

        expect(result.written).toBe(1);
        expect(read(".kiro/claude-skills/deploy/SKILL.md")).toBe(
            [
                "---",
                'name: "deploy"',
                "description: Ship it",
                "---",
                "This skill's files live in .claude/skills/deploy/; read the files it references from there.",
                "",
                "# Deploy",
                "",
                "Steps.",
                "",
            ].join("\n"),
        );
        expect(existsSync(join(root, ".kiro", "claude-skills", "named"))).toBe(false);
    });
});

describe("MCP servers", () => {
    test("Claude servers are converted and merged, keeping a foreign server and skipping a name clash", () => {
        write(
            ".mcp.json",
            JSON.stringify({
                mcpServers: {
                    local: { command: "node", args: ["s.js"], env: { A: "${A}" } },
                    remote: { type: "http", url: "https://example.com/mcp", headers: { Authorization: "Bearer x" } },
                    clash: { command: "claude-version" },
                },
            }),
        );
        write(
            ".kiro/settings/mcp.json",
            JSON.stringify({ mcpServers: { foreign: { command: "keep" }, clash: { command: "kiro-version" } } }),
        );

        const warning = captureStderr(() => {
            sync();
        });

        expect(JSON.parse(read(".kiro/settings/mcp.json"))).toEqual({
            mcpServers: {
                foreign: { command: "keep" },
                clash: { command: "kiro-version" },
                local: { command: "node", args: ["s.js"], env: { A: "${A}" } },
                remote: { url: "https://example.com/mcp", headers: { Authorization: "Bearer x" } },
            },
        });
        expect(warning).toContain('"clash"');
        expect(warning.trim().split("\n")).toHaveLength(1);
        expect(JSON.parse(read(".kiro/.ac-claude-sync.json"))).toEqual({
            version: 1,
            files: [],
            mcpServers: ["local", "remote"],
            mcpFileCreated: false,
        });
    });

    test("an owned server that left .mcp.json is removed and a foreign one stays", () => {
        write(".mcp.json", JSON.stringify({ mcpServers: { a: { command: "a" }, b: { command: "b" } } }));
        write(".kiro/settings/mcp.json", JSON.stringify({ mcpServers: { foreign: { command: "keep" } } }));
        sync();

        write(".mcp.json", JSON.stringify({ mcpServers: { b: { command: "b" } } }));
        const result = sync();

        expect(result.written).toBe(1);
        expect(Object.keys(JSON.parse(read(".kiro/settings/mcp.json")).mcpServers)).toEqual(["foreign", "b"]);
        expect(JSON.parse(read(".kiro/.ac-claude-sync.json")).mcpServers).toEqual(["b"]);
    });

    test("a file we created is deleted once no server is left", () => {
        write(".mcp.json", JSON.stringify({ mcpServers: { a: { command: "a" } } }));
        sync();
        expect(JSON.parse(read(".kiro/.ac-claude-sync.json")).mcpFileCreated).toBe(true);
        expect(excludeText()).toContain("/.kiro/settings/mcp.json");

        rmSync(join(root, ".mcp.json"));
        const result = sync();

        expect(result).toEqual({ root, written: 0, removed: 1 });
        expect(existsSync(join(root, ".kiro", "settings", "mcp.json"))).toBe(false);
        expect(existsSync(join(root, ".kiro", ".ac-claude-sync.json"))).toBe(false);
    });

    test("a Kiro mcp.json that is not valid JSON throws an error naming the file", () => {
        write(".mcp.json", JSON.stringify({ mcpServers: { a: { command: "a" } } }));
        write(".kiro/settings/mcp.json", "{ nope");

        expect(() => sync()).toThrow(join(root, ".kiro", "settings", "mcp.json"));
    });

    test("local-scope servers from ~/.claude.json merge in and win a name clash with .mcp.json", () => {
        write(".mcp.json", JSON.stringify({ mcpServers: { shared: { command: "project" }, docs: { url: "https://d" } } }));
        writeFileSync(
            join(home, ".claude.json"),
            JSON.stringify({
                mcpServers: { userScoped: { command: "not-synced" } },
                projects: {
                    [root]: { mcpServers: { ops: { type: "http", url: "https://ops/secret" }, shared: { command: "local" } } },
                    "/elsewhere": { mcpServers: { other: { command: "other" } } },
                },
            }),
        );

        sync();

        expect(JSON.parse(read(".kiro/settings/mcp.json")).mcpServers).toEqual({
            shared: { command: "local" },
            docs: { url: "https://d" },
            ops: { url: "https://ops/secret" },
        });
        expect(JSON.parse(read(".kiro/.ac-claude-sync.json")).mcpServers).toEqual(["shared", "docs", "ops"]);
        expect(excludeText()).toContain("/.kiro/settings/mcp.json");
        expect(statSync(join(root, ".kiro", "settings", "mcp.json")).mode & 0o777).toBe(0o600);
    });

    test("local-scope servers stay out of a Kiro mcp.json git would commit", () => {
        write(".mcp.json", JSON.stringify({ mcpServers: { docs: { url: "https://d" } } }));
        write(".kiro/settings/mcp.json", JSON.stringify({ mcpServers: {} }));
        execFileSync("git", ["-C", root, "add", ".kiro/settings/mcp.json"]);
        writeFileSync(
            join(home, ".claude.json"),
            JSON.stringify({ projects: { [root]: { mcpServers: { ops: { url: "https://ops/secret" } } } } }),
        );

        const warning = captureStderr(() => {
            sync();
        });

        expect(Object.keys(JSON.parse(read(".kiro/settings/mcp.json")).mcpServers)).toEqual(["docs"]);
        expect(warning).toContain('"ops"');
        expect(read(".kiro/settings/mcp.json")).not.toContain("secret");
    });

    test("the local-scope servers come from CLAUDE_CONFIG_DIR when it is set", () => {
        const configDir = join(home, "profile");
        mkdirSync(configDir);
        writeFileSync(
            join(configDir, ".claude.json"),
            JSON.stringify({ projects: { [root]: { mcpServers: { ops: { command: "ops" } } } } }),
        );

        syncKiro(root, { home, claudeConfigDir: configDir });

        expect(JSON.parse(read(".kiro/settings/mcp.json")).mcpServers).toEqual({ ops: { command: "ops" } });
    });

    test("a worktree takes the local-scope servers Claude Code keys on the main repository", () => {
        const commit = ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"];
        execFileSync("git", ["-C", root, ...commit]);
        const worktree = join(root, ".claude", "worktrees", "w");
        execFileSync("git", ["-C", root, "worktree", "add", "-q", worktree]);
        writeFileSync(
            join(home, ".claude.json"),
            JSON.stringify({ projects: { [root]: { mcpServers: { ops: { url: "https://ops" } } } } }),
        );

        syncKiro(worktree, { home });

        expect(JSON.parse(readFileSync(join(worktree, ".kiro", "settings", "mcp.json"), "utf8")).mcpServers).toEqual({
            ops: { url: "https://ops" },
        });
    });

    test("a ~/.claude.json that is not valid JSON skips the local-scope servers with a warning", () => {
        write(".mcp.json", JSON.stringify({ mcpServers: { docs: { url: "https://d" } } }));
        writeFileSync(join(home, ".claude.json"), "{ nope");

        const warning = captureStderr(() => {
            sync();
        });

        expect(warning).toContain(join(home, ".claude.json"));
        expect(Object.keys(JSON.parse(read(".kiro/settings/mcp.json")).mcpServers)).toEqual(["docs"]);
    });
});

describe("idempotence and cleanup", () => {
    test("a second run writes and removes nothing", () => {
        write(".claude/rules/r.md", "---\npaths: src/**\n---\nrule");
        write("pkg/CLAUDE.md", "nested");
        write("docs/x.md", "imported");
        write("CLAUDE.md", "@docs/x.md");
        write(".claude/skills/s/SKILL.md", "---\ndescription: d\n---\nbody");
        write(".mcp.json", JSON.stringify({ mcpServers: { a: { command: "a" } } }));

        expect(sync().written).toBe(5);
        expect(sync()).toEqual({ root, written: 0, removed: 0 });
    });

    test("deleting a rule or a skill removes its generated file and the empty directory", () => {
        write(".claude/rules/keep.md", "keep");
        write(".claude/rules/gone.md", "gone");
        write(".claude/skills/s/SKILL.md", "---\ndescription: d\n---\nbody");
        write(".kiro/steering/mine.md", "user file");
        sync();

        rmSync(join(root, ".claude", "rules", "gone.md"));
        rmSync(join(root, ".claude", "skills"), { recursive: true });
        const result = sync();

        expect(result).toEqual({ root, written: 0, removed: 2 });
        expect(existsSync(join(root, ".kiro", "steering", "claude-rule-gone.md"))).toBe(false);
        expect(existsSync(join(root, ".kiro", "steering", "claude-rule-keep.md"))).toBe(true);
        expect(existsSync(join(root, ".kiro", "claude-skills"))).toBe(false);
        expect(read(".kiro/steering/mine.md")).toBe("user file");
    });

    test("a project without Claude Code configuration is left untouched", () => {
        write("README.md", "hello");

        expect(sync()).toEqual({ root, written: 0, removed: 0 });
        expect(existsSync(join(root, ".kiro"))).toBe(false);
        expect(excludeText()).not.toContain("ac kiro-sync");
    });

    test("running in the home directory writes nothing", () => {
        mkdirSync(join(home, ".claude", "rules"), { recursive: true });
        writeFileSync(join(home, ".claude", "rules", "r.md"), "rule");

        expect(syncKiro(home, { home })).toEqual({ root: home, written: 0, removed: 0 });
        expect(existsSync(join(home, ".kiro"))).toBe(false);
    });

    test("a manifest entry outside the generated shapes is never deleted", () => {
        const victim = write("victim.txt", "precious");
        write(".claude/rules/r.md", "rule");
        write(
            ".kiro/.ac-claude-sync.json",
            JSON.stringify({ version: 1, files: ["../victim.txt", ".kiro/steering/mine.md"], mcpServers: [] }),
        );
        write(".kiro/steering/mine.md", "user file");

        sync();

        expect(readFileSync(victim, "utf8")).toBe("precious");
        expect(read(".kiro/steering/mine.md")).toBe("user file");
    });
});

describe("symlink safety", () => {
    let outside: string;

    function link(target: string, relativePath: string): string {
        const path = join(root, relativePath);
        mkdirSync(dirname(path), { recursive: true });
        symlinkSync(target, path);

        return path;
    }

    beforeEach(() => {
        outside = realpathSync(mkdtempSync(join(tmpdir(), "ac-kiro-outside-")));
        // Non-empty on purpose: an empty directory would be rmdir'ed through the link and hide a missing check.
        writeFileSync(join(outside, "keep.txt"), "keep");
    });

    afterEach(() => {
        rmSync(outside, { recursive: true, force: true });
    });

    test("a symlinked .kiro/claude-skills is refused and nothing is written through it", () => {
        write(".claude/skills/deploy/SKILL.md", "---\ndescription: d\n---\nbody\n");
        const path = link(outside, ".kiro/claude-skills");

        expect(() => sync()).toThrow(path);
        expect(readdirSync(outside)).toEqual(["keep.txt"]);
    });

    test("a symlinked skill directory is refused", () => {
        write(".claude/skills/deploy/SKILL.md", "---\ndescription: d\n---\nbody\n");
        const path = link(outside, ".kiro/claude-skills/deploy");

        expect(() => sync()).toThrow(path);
        expect(readdirSync(outside)).toEqual(["keep.txt"]);
    });

    test("a symlinked .kiro/steering is refused", () => {
        write(".claude/rules/r.md", "rule");
        const path = link(outside, ".kiro/steering");

        expect(() => sync()).toThrow(path);
        expect(readdirSync(outside)).toEqual(["keep.txt"]);
    });

    test("a symlinked .kiro is refused", () => {
        write(".claude/rules/r.md", "rule");
        const path = link(outside, ".kiro");

        expect(() => sync()).toThrow(path);
        expect(readdirSync(outside)).toEqual(["keep.txt"]);
    });

    test("a generated file that is a symlink is not written through", () => {
        const victim = join(outside, "victim.txt");
        writeFileSync(victim, "precious");
        write(".claude/rules/r.md", "rule");
        const path = link(victim, ".kiro/steering/claude-rule-r.md");

        expect(() => sync()).toThrow(path);
        expect(readFileSync(victim, "utf8")).toBe("precious");
    });

    test("a symlinked Kiro mcp.json is neither read nor written", () => {
        const victim = join(outside, "mcp.json");
        writeFileSync(victim, JSON.stringify({ mcpServers: { foreign: { command: "keep" } } }));
        write(".mcp.json", JSON.stringify({ mcpServers: { a: { command: "a" } } }));
        const path = link(victim, ".kiro/settings/mcp.json");

        expect(() => sync()).toThrow(path);
        expect(JSON.parse(readFileSync(victim, "utf8"))).toEqual({ mcpServers: { foreign: { command: "keep" } } });
    });

    test("a symlinked manifest is refused", () => {
        const victim = join(outside, "manifest.json");
        writeFileSync(victim, "{}");
        write(".claude/rules/r.md", "rule");
        const path = link(victim, ".kiro/.ac-claude-sync.json");

        expect(() => sync()).toThrow(path);
        expect(readFileSync(victim, "utf8")).toBe("{}");
    });

    test("a stale generated file behind a symlinked directory is not deleted", () => {
        mkdirSync(join(outside, "x"));
        const victim = join(outside, "x", "SKILL.md");
        writeFileSync(victim, "precious");
        link(outside, ".kiro/claude-skills");
        write(
            ".kiro/.ac-claude-sync.json",
            JSON.stringify({ version: 1, files: [".kiro/claude-skills/x/SKILL.md"], mcpServers: [] }),
        );

        expect(() => sync()).toThrow(join(root, ".kiro", "claude-skills"));
        expect(readFileSync(victim, "utf8")).toBe("precious");
    });

    test("a refused sync writes nothing at all, not even the files before the bad one", () => {
        write(".claude/rules/a.md", "a");
        write(".claude/skills/deploy/SKILL.md", "---\ndescription: d\n---\nbody\n");
        link(outside, ".kiro/claude-skills");

        expect(() => sync()).toThrow();
        expect(existsSync(join(root, ".kiro", "steering"))).toBe(false);
    });
});

describe("git exclude", () => {
    test("the block is written once across runs", () => {
        write(".claude/rules/r.md", "rule");

        sync();
        sync();
        write(".claude/rules/other.md", "other");
        sync();

        const text = excludeText();
        expect(text.split("# ac kiro-sync: Kiro mirrors of Claude Code files")).toHaveLength(2);
        expect(text).toContain("/.kiro/steering/claude-*.md\n/.kiro/claude-skills/\n/.kiro/.ac-claude-sync.json\n");
        expect(text).not.toContain("/.kiro/settings/mcp.json");
    });

    test("the mcp.json line is added later when the file becomes ours", () => {
        write(".claude/rules/r.md", "rule");
        sync();

        write(".mcp.json", JSON.stringify({ mcpServers: { a: { command: "a" } } }));
        sync();
        sync();

        const text = excludeText();
        expect(text.split("/.kiro/settings/mcp.json")).toHaveLength(2);
        expect(text.split("# ac kiro-sync")).toHaveLength(2);
    });

    test("the mcp.json line disappears when the file is no longer ours", () => {
        write(".claude/rules/r.md", "rule");
        write(".mcp.json", JSON.stringify({ mcpServers: { a: { command: "a" } } }));
        sync();
        expect(excludeText()).toContain("/.kiro/settings/mcp.json");

        rmSync(join(root, ".mcp.json"));
        sync();

        const text = excludeText();
        expect(text).not.toContain("/.kiro/settings/mcp.json");
        expect(text.split("# ac kiro-sync")).toHaveLength(2);
        expect(text).toContain("/.kiro/steering/claude-*.md");
    });

    test("an old block in the middle of the file is rewritten at the end, keeping other lines", () => {
        writeFileSync(
            join(root, ".git", "info", "exclude"),
            "*.log\n# ac kiro-sync: Kiro mirrors of Claude Code files\n/.kiro/steering/claude-*.md\n*.tmp\n",
        );
        write(".claude/rules/r.md", "rule");

        sync();
        const first = excludeText();
        sync();

        expect(first.startsWith("*.log\n*.tmp\n# ac kiro-sync")).toBe(true);
        expect(first.split("# ac kiro-sync")).toHaveLength(2);
        expect(excludeText()).toBe(first);
    });

    test("the block is appended after existing exclude content", () => {
        writeFileSync(join(root, ".git", "info", "exclude"), "*.log");
        write(".claude/rules/r.md", "rule");

        sync();

        expect(excludeText().startsWith("*.log\n# ac kiro-sync")).toBe(true);
    });

    test("generated files do not show in git status", () => {
        write(".claude/rules/r.md", "rule");
        sync();

        const status = execFileSync("git", ["-C", root, "status", "--porcelain", "--untracked-files=all"], {
            encoding: "utf8",
        });

        expect(status).toContain(".claude/rules/r.md");
        expect(status).not.toContain(".kiro");
    });
});
