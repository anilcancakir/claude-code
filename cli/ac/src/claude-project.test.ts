import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
    claudeImports,
    findProjectRoot,
    loadClaudeRules,
    readClaudeMcpServers,
    ruleMatches,
    toMinimatchPatterns,
} from "./claude-project.ts";
import type { ClaudeRule } from "./claude-project.ts";

let root: string;

function write(relativePath: string, content: string): string {
    const file = join(root, relativePath);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);

    return file;
}

function rule(paths: readonly string[] | null): ClaudeRule {
    return { name: "x.md", file: "/x.md", body: "x", paths };
}

function parsePaths(frontmatter: string): readonly string[] | null {
    write(".claude/rules/parsed.md", `---\n${frontmatter}\n---\nbody\n`);

    return (loadClaudeRules(root).find((loaded) => loaded.name === "parsed.md") as ClaudeRule).paths;
}

beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "ac-claude-project-")));
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

describe("loadClaudeRules", () => {
    test("a missing rules directory is an empty list", () => {
        expect(loadClaudeRules(root)).toEqual([]);
    });

    test("a file without frontmatter is an unscoped rule with a trimmed body", () => {
        const file = write(".claude/rules/golden.md", "\n# Title\nbody\n\n");

        expect(loadClaudeRules(root)).toEqual([{ name: "golden.md", file, body: "# Title\nbody", paths: null }]);
    });

    test("a block list of paths is scoped and the frontmatter is stripped", () => {
        write(".claude/rules/a.md", '---\npaths:\n  - "a/**/*.md"\n  - b/**\n---\n\n# T\n');
        const [loaded] = loadClaudeRules(root);

        expect(loaded?.paths).toEqual(["a/**/*.md", "b/**"]);
        expect(loaded?.body).toBe("# T");
    });

    test("an inline comma string splits outside braces", () => {
        expect(parsePaths("paths: src/*.{ts,tsx}, docs/**")).toEqual(["src/*.{ts,tsx}", "docs/**"]);
    });

    test("an inline flow list is accepted and quotes are stripped", () => {
        expect(parsePaths("paths: ['a.md', \"b.md\"]")).toEqual(["a.md", "b.md"]);
    });

    test("a match-all paths value is unscoped", () => {
        expect(parsePaths('paths:\n  - "**"')).toBeNull();
        expect(parsePaths('paths: "**"')).toBeNull();
    });

    test("frontmatter without paths is unscoped", () => {
        expect(parsePaths("description: hi")).toBeNull();
    });

    test("subdirectories are read recursively and rules are sorted by name", () => {
        write(".claude/rules/b.md", "b rule");
        write(".claude/rules/api/auth.md", "auth rule");
        write(".claude/rules/api/v1/users.md", "users rule");
        write(".claude/rules/a.md", "a rule");
        write(".claude/rules/notes.txt", "not a rule");

        expect(loadClaudeRules(root).map((loaded) => loaded.name)).toEqual([
            "a.md",
            "api/auth.md",
            "api/v1/users.md",
            "b.md",
        ]);
    });

    test("a rule with an empty body is skipped", () => {
        write(".claude/rules/empty.md", "---\npaths:\n  - a/**\n---\n\n  \n");
        write(".claude/rules/kept.md", "kept");

        expect(loadClaudeRules(root).map((loaded) => loaded.name)).toEqual(["kept.md"]);
    });
});

describe("ruleMatches", () => {
    test("an unscoped rule never matches", () => {
        expect(ruleMatches(rule(null), "a.ts")).toBe(false);
    });

    test("a directory pattern matches everything inside it", () => {
        expect(ruleMatches(rule(["cli/ac/**"]), "cli/ac/src/index.ts")).toBe(true);
        expect(ruleMatches(rule(["cli/ac/**"]), "cli/other.ts")).toBe(false);
    });

    test("double star spans zero or more directories", () => {
        expect(ruleMatches(rule(["cli/**/*.ts"]), "cli/a.ts")).toBe(true);
        expect(ruleMatches(rule(["cli/**/*.ts"]), "cli/ac/src/a.ts")).toBe(true);
        expect(ruleMatches(rule(["cli/**/*.ts"]), "cli/ac/src/a.md")).toBe(false);
    });

    test("a pattern without a slash matches at any depth", () => {
        expect(ruleMatches(rule(["*.md"]), "docs/deep/readme.md")).toBe(true);
        expect(ruleMatches(rule(["*.md"]), "readme.md")).toBe(true);
    });

    test("a leading slash anchors the pattern to the root", () => {
        expect(ruleMatches(rule(["/src"]), "src/a.ts")).toBe(true);
        expect(ruleMatches(rule(["/src"]), "lib/src/a.ts")).toBe(false);
        expect(ruleMatches(rule(["/README.md"]), "docs/README.md")).toBe(false);
    });

    test("a trailing slash matches the directory's descendants at any depth", () => {
        expect(ruleMatches(rule(["docs/"]), "docs/a.md")).toBe(true);
        expect(ruleMatches(rule(["docs/"]), "pkg/docs/a/b.md")).toBe(true);
        expect(ruleMatches(rule(["docs/"]), "other/a.md")).toBe(false);
    });

    test("a character class matches one listed character", () => {
        expect(ruleMatches(rule(["src/[ab].ts"]), "src/a.ts")).toBe(true);
        expect(ruleMatches(rule(["src/[ab].ts"]), "src/c.ts")).toBe(false);
        expect(ruleMatches(rule(["src/[!a].ts"]), "src/b.ts")).toBe(true);
        expect(ruleMatches(rule(["src/[!a].ts"]), "src/a.ts")).toBe(false);
    });

    test("braces alternate", () => {
        expect(ruleMatches(rule(["src/*.{ts,tsx}"]), "src/a.tsx")).toBe(true);
        expect(ruleMatches(rule(["src/*.{ts,tsx}"]), "src/a.js")).toBe(false);
    });

    test("any one of several patterns is enough", () => {
        expect(ruleMatches(rule(["a/**", "b/**"]), "b/x.ts")).toBe(true);
    });
});

describe("toMinimatchPatterns", () => {
    test("a slashless pattern gains a match-anywhere prefix and a descendants variant", () => {
        expect(toMinimatchPatterns(["*.php"])).toEqual(["**/*.php", "**/*.php/**"]);
    });

    test("a leading slash is dropped", () => {
        expect(toMinimatchPatterns(["/src/x.ts"])).toEqual(["src/x.ts", "src/x.ts/**"]);
    });

    test("a directory whose name has a dot also gets its descendants", () => {
        expect(toMinimatchPatterns(["docs/v1.2", "foo.d"])).toEqual([
            "docs/v1.2",
            "docs/v1.2/**",
            "**/foo.d",
            "**/foo.d/**",
        ]);
    });

    test("a match-all pattern stays a single pattern", () => {
        expect(toMinimatchPatterns(["**"])).toEqual(["**"]);
    });

    test("a directory pattern yields the directory and its descendants", () => {
        expect(toMinimatchPatterns(["cli/ac/**"])).toEqual(["cli/ac", "cli/ac/**"]);
        expect(toMinimatchPatterns(["docs/"])).toEqual(["**/docs", "**/docs/**"]);
        expect(toMinimatchPatterns(["/src"])).toEqual(["src", "src/**"]);
    });

    test("braces are kept as-is", () => {
        expect(toMinimatchPatterns(["src/*.{ts,tsx}"])).toEqual(["src/*.{ts,tsx}", "src/*.{ts,tsx}/**"]);
    });

    test("duplicates collapse", () => {
        expect(toMinimatchPatterns(["docs/", "docs/**"])).toEqual(["**/docs", "**/docs/**"]);
    });

    test("every pattern agrees with ruleMatches", () => {
        const patterns = [
            "*.php",
            "*.md",
            "/src/x.ts",
            "/src",
            "/README.md",
            "docs/",
            "cli/ac/**",
            "cli/**/*.ts",
            "src/*.{ts,tsx}",
            "plugins/ac/**/*.md",
            "**/*.test.ts",
            "src/**",
            "app/Http",
            "docs/v1.2",
            "foo.d",
            "src/[ab].ts",
            "src/[!a].ts",
            "**",
        ];
        const paths = [
            "a.php",
            "app/Models/User.php",
            "readme.md",
            "docs/deep/readme.md",
            "docs/a.md",
            "pkg/docs/a/b.md",
            "src/x.ts",
            "src/x.ts.bak",
            "src/a.tsx",
            "src/a.js",
            "src/sub/a.ts",
            "lib/src/x.ts",
            "README.md",
            "cli/a.ts",
            "cli/ac/src/index.ts",
            "cli/other.md",
            "plugins/ac/agents/x.md",
            "plugins/other/x.md",
            "a/b/c.test.ts",
            "app/Http/Controllers/A.php",
            "app/Other/A.php",
            "docs/v1.2/guide.md",
            "docs/v1.3/guide.md",
            "lib/foo.d/x.c",
            "src/b.ts",
            "src/c.ts",
            "src/ab.ts",
        ];

        for (const pattern of patterns) {
            const globs = toMinimatchPatterns([pattern]).map((glob) => new Bun.Glob(glob));
            for (const path of paths) {
                expect({ pattern, path, matched: globs.some((glob) => glob.match(path)) }).toEqual({
                    pattern,
                    path,
                    matched: ruleMatches(rule([pattern]), path),
                });
            }
        }
    });
});

describe("claudeImports", () => {
    let home: string;

    beforeEach(() => {
        home = realpathSync(mkdtempSync(join(tmpdir(), "ac-claude-home-")));
    });

    afterEach(() => {
        rmSync(home, { recursive: true, force: true });
    });

    test("no CLAUDE.md is no imports", () => {
        expect(claudeImports(root, home)).toEqual([]);
    });

    test("relative, dot-relative and home imports resolve to existing files", () => {
        const docs = write("docs/x.md", "x");
        const dotted = write("a.md", "a");
        const global = join(home, ".claude", "y.md");
        mkdirSync(dirname(global), { recursive: true });
        writeFileSync(global, "y");
        write("CLAUDE.md", "See @docs/x.md and @./a.md\n");
        write("CLAUDE.local.md", "@~/.claude/y.md\n");

        expect(claudeImports(root, home)).toEqual([docs, dotted, global]);
    });

    test("a home import is honoured from CLAUDE.local.md only", () => {
        mkdirSync(join(home, ".aws"));
        writeFileSync(join(home, ".aws", "credentials"), "secret");
        write("CLAUDE.md", "@~/.aws/credentials\n");

        expect(claudeImports(root, home)).toEqual([]);
    });

    test("an in-root symlink to a file outside the root is not imported from either file", () => {
        const outside = realpathSync(mkdtempSync(join(tmpdir(), "ac-claude-outside-")));
        try {
            writeFileSync(join(outside, "secret.md"), "secret");
            symlinkSync(join(outside, "secret.md"), join(root, "link.md"));
            write("CLAUDE.md", "@link.md\n");
            write("CLAUDE.local.md", "@link.md\n");

            expect(claudeImports(root, home)).toEqual([]);
        } finally {
            rmSync(outside, { recursive: true, force: true });
        }
    });

    test("a symlink inside the home directory that leaves it is not imported", () => {
        const outside = realpathSync(mkdtempSync(join(tmpdir(), "ac-claude-outside-")));
        try {
            writeFileSync(join(outside, "secret.md"), "secret");
            symlinkSync(join(outside, "secret.md"), join(home, "link.md"));
            write("CLAUDE.local.md", "@~/link.md\n");

            expect(claudeImports(root, home)).toEqual([]);
        } finally {
            rmSync(outside, { recursive: true, force: true });
        }
    });

    test("an in-root symlink to another in-root file is imported", () => {
        const target = write("docs/real.md", "r");
        symlinkSync(target, join(root, "alias.md"));
        write("CLAUDE.md", "@alias.md\n");

        expect(claudeImports(root, home)).toEqual([join(root, "alias.md")]);
    });

    test("a missing file and an e-mail address drop out", () => {
        write("CLAUDE.md", "mail me@example.com, import @nope.md, use @scope/package\n");

        expect(claudeImports(root, home)).toEqual([]);
    });

    test("fenced code and inline code are skipped", () => {
        const real = write("real.md", "r");
        write("hidden.md", "h");
        write("inline.md", "i");
        write(
            "CLAUDE.md",
            [
                "```md",
                "@hidden.md",
                "```",
                "~~~",
                "@hidden.md",
                "~~~",
                "Use `@inline.md` literally, but import @real.md.",
                "",
            ].join("\n"),
        );

        expect(claudeImports(root, home)).toEqual([real]);
    });

    test("an inner shorter fence does not close a longer one", () => {
        write("hidden.md", "h");
        write("CLAUDE.md", "````\n```\n@hidden.md\n```\n````\n");

        expect(claudeImports(root, home)).toEqual([]);
    });

    test("CLAUDE.local.md follows CLAUDE.md, imports are deduplicated and not followed", () => {
        const a = write("a.md", "@b.md");
        write("b.md", "b");
        const c = write("c.md", "c");
        write("CLAUDE.md", "@a.md @a.md\n");
        write("CLAUDE.local.md", "@c.md\n@a.md\n");

        expect(claudeImports(root, home)).toEqual([a, c]);
    });

    test("a trailing sentence punctuation and a fragment are ignored", () => {
        const doc = write("doc.md", "d");
        write("CLAUDE.md", "Read @doc.md. Then @doc.md#section\n");

        expect(claudeImports(root, home)).toEqual([doc]);
    });

    test("a path escaping the root is not imported", () => {
        writeFileSync(join(dirname(root), "outside.md"), "o");
        try {
            write("CLAUDE.md", "@../outside.md @/etc/hosts\n");

            expect(claudeImports(root, home)).toEqual([]);
        } finally {
            rmSync(join(dirname(root), "outside.md"), { force: true });
        }
    });

    test("a home import cannot climb out of the home directory", () => {
        writeFileSync(join(dirname(home), "outside-home.md"), "o");
        try {
            write("CLAUDE.local.md", "@~/../outside-home.md\n");

            expect(claudeImports(root, home)).toEqual([]);
        } finally {
            rmSync(join(dirname(home), "outside-home.md"), { force: true });
        }
    });

    test("a directory is not an import", () => {
        mkdirSync(join(root, "docs"));
        write("CLAUDE.md", "@docs\n");

        expect(claudeImports(root, home)).toEqual([]);
    });
});

describe("readClaudeMcpServers", () => {
    test("a missing file is no servers", () => {
        expect(readClaudeMcpServers(root)).toEqual({});
    });

    test("stdio and http servers are read with their fields", () => {
        write(
            ".mcp.json",
            JSON.stringify({
                mcpServers: {
                    local: { command: "node", args: ["server.js", 3], env: { TOKEN: "t", BAD: 1 } },
                    remote: { type: "http", url: "https://example.com/mcp", headers: { Authorization: "Bearer x" } },
                },
            }),
        );

        expect(readClaudeMcpServers(root)).toEqual({
            local: { command: "node", args: ["server.js"], env: { TOKEN: "t" } },
            remote: { type: "http", url: "https://example.com/mcp", headers: { Authorization: "Bearer x" } },
        });
    });

    test("entries with neither command nor url are dropped", () => {
        write(".mcp.json", JSON.stringify({ mcpServers: { empty: {}, text: "x", ok: { command: "x" } } }));

        expect(Object.keys(readClaudeMcpServers(root))).toEqual(["ok"]);
    });

    test("a file without mcpServers is no servers", () => {
        write(".mcp.json", "[]");

        expect(readClaudeMcpServers(root)).toEqual({});
    });

    test("invalid JSON throws an error naming the file", () => {
        write(".mcp.json", "{ nope");

        expect(() => readClaudeMcpServers(root)).toThrow(join(root, ".mcp.json"));
    });

    test("a server named __proto__ stays an own entry", () => {
        write(".mcp.json", '{"mcpServers":{"__proto__":{"command":"x"}}}');
        const servers = readClaudeMcpServers(root);

        expect(Object.keys(servers)).toEqual(["__proto__"]);
        expect(Object.getPrototypeOf(servers)).toBe(Object.prototype);
    });
});

describe("findProjectRoot", () => {
    test("the nearest ancestor holding .git wins, starting from the directory itself", () => {
        mkdirSync(join(root, ".git"));
        mkdirSync(join(root, "a", "b"), { recursive: true });

        expect(findProjectRoot(join(root, "a", "b"))).toBe(root);
        expect(findProjectRoot(root)).toBe(root);
    });

    test("a .git file marks a worktree root", () => {
        write("wt/.git", "gitdir: /elsewhere");
        mkdirSync(join(root, "wt", "src"));

        expect(findProjectRoot(join(root, "wt", "src"))).toBe(join(root, "wt"));
    });

    test("without any .git the directory itself is returned", () => {
        const directory = join(root, "plain");
        mkdirSync(directory);

        expect(findProjectRoot(directory)).toBe(directory);
    });
});
