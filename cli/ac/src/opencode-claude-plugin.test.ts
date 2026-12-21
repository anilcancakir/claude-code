import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import plugin from "./opencode-claude-plugin.ts";
import type { PluginContext } from "./opencode-claude-plugin.ts";

type Hook = (event: never) => unknown;
type Editor = Parameters<Parameters<PluginContext["mcp"]["transform"]>[0]>[0];
type ToolResult = { output?: unknown; content?: string | readonly { type: string; text?: string }[] };

interface FakeCtx {
    readonly ctx: PluginContext;
    readonly editorStore: Map<string, unknown>;
    runTransform(): void;
    fireContext(): { type: "text"; text: string }[];
    fireCompaction(sessionID: string): void;
    afterTool(
        tool: string,
        input: unknown,
        options?: { sessionID?: string; status?: "completed" | "error"; result?: ToolResult },
    ): ToolResult;
    readonly hookNames: string[];
}

let root: string;

function write(relativePath: string, content: string): void {
    const file = join(root, relativePath);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
}

function fakeCtx(directory: string): FakeCtx {
    const hooks = new Map<string, Hook>();
    const transforms: Array<(editor: Editor) => void> = [];
    const editorStore = new Map<string, unknown>();
    const hookNames: string[] = [];
    const editor: Editor = {
        get: (name) => editorStore.get(name),
        set: (name, config) => {
            editorStore.set(name, config);
        },
    };
    const ctx = {
        location: { directory },
        mcp: {
            transform: async (callback: (editor: Editor) => void) => {
                transforms.push(callback);
            },
        },
        session: {
            hook: async (name: string, callback: Hook) => {
                hooks.set(name, callback);
                hookNames.push(name);
            },
        },
        tool: {
            hook: async (name: string, callback: Hook) => {
                hooks.set(name, callback);
                hookNames.push(name);
            },
        },
    } as unknown as PluginContext;

    return {
        ctx,
        editorStore,
        hookNames,
        runTransform: () => {
            for (const transform of transforms) {
                transform(editor);
            }
        },
        fireContext: () => {
            const event = { system: [] as { type: "text"; text: string }[] };
            (hooks.get("context") as Hook)(event as never);

            return event.system;
        },
        fireCompaction: (sessionID) => {
            (hooks.get("compaction") as Hook)({ sessionID } as never);
        },
        afterTool: (tool, input, options = {}) => {
            const event = {
                tool,
                input,
                sessionID: options.sessionID ?? "ses_1",
                status: options.status ?? "completed",
                result: options.result ?? { content: [{ type: "text", text: "file body" }] },
            };
            (hooks.get("execute.after") as Hook)(event as never);

            return event.result;
        },
    };
}

async function setUp(directory: string = root): Promise<FakeCtx> {
    const fake = fakeCtx(directory);
    await plugin.setup(fake.ctx);

    return fake;
}

function textOf(result: ToolResult): string[] {
    return typeof result.content === "string"
        ? [result.content]
        : (result.content ?? []).map((part) => part.text ?? "");
}

beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "ac-oc-claude-")));
    mkdirSync(join(root, ".git"));
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

describe("plugin definition", () => {
    test("has the id and a setup function the opencode loader requires", () => {
        expect(plugin.id).toBe("ac.claude-compat");
        expect(typeof plugin.setup).toBe("function");
    });
});

describe("MCP import", () => {
    let errors: ReturnType<typeof spyOn>;

    beforeEach(() => {
        errors = spyOn(console, "error").mockImplementation(() => {});
        process.env["AC_OC_TEST_TOKEN"] = "secret";
        delete process.env["AC_OC_TEST_UNSET"];
    });

    afterEach(() => {
        errors.mockRestore();
        delete process.env["AC_OC_TEST_TOKEN"];
    });

    test("converts a stdio server and expands variables, defaults included", async () => {
        write(
            ".mcp.json",
            JSON.stringify({
                mcpServers: {
                    local: {
                        command: "npx",
                        args: ["-y", "pkg@${AC_OC_TEST_TOKEN}", "--mode=${AC_OC_TEST_UNSET:-fast}"],
                        env: { API_KEY: "${AC_OC_TEST_TOKEN}", PLAIN: "x" },
                    },
                },
            }),
        );
        const fake = await setUp();
        fake.runTransform();

        expect(fake.editorStore.get("local")).toEqual({
            type: "local",
            command: ["npx", "-y", "pkg@secret", "--mode=fast"],
            environment: { API_KEY: "secret", PLAIN: "x" },
            codemode: false,
        });
        expect(errors).not.toHaveBeenCalled();
    });

    test("converts a url server with headers", async () => {
        write(
            ".mcp.json",
            JSON.stringify({
                mcpServers: {
                    remote: {
                        type: "http",
                        url: "https://example.test/${AC_OC_TEST_TOKEN}/mcp",
                        headers: { Authorization: "Bearer ${AC_OC_TEST_TOKEN}" },
                    },
                    bare: { url: "https://example.test/sse" },
                },
            }),
        );
        const fake = await setUp();
        fake.runTransform();

        expect(fake.editorStore.get("remote")).toEqual({
            type: "remote",
            url: "https://example.test/secret/mcp",
            headers: { Authorization: "Bearer secret" },
            codemode: false,
        });
        expect(fake.editorStore.get("bare")).toEqual({
            type: "remote",
            url: "https://example.test/sse",
            codemode: false,
        });
    });

    test("an unset variable without a default becomes empty and is reported once, naming server and variable", async () => {
        write(".mcp.json", JSON.stringify({ mcpServers: { s: { command: "run", args: ["${AC_OC_TEST_UNSET}"] } } }));
        const fake = await setUp();
        fake.runTransform();
        fake.runTransform();

        expect((fake.editorStore.get("s") as { command: string[] }).command).toEqual(["run", ""]);
        expect(errors).toHaveBeenCalledTimes(1);
        expect(String(errors.mock.calls[0]?.[0])).toContain('"s"');
        expect(String(errors.mock.calls[0]?.[0])).toContain("AC_OC_TEST_UNSET");
    });

    test("a server the editor already has is not overwritten", async () => {
        write(".mcp.json", JSON.stringify({ mcpServers: { kept: { command: "new" }, added: { command: "added" } } }));
        const fake = await setUp();
        const existing = { type: "local", command: ["old"] };
        fake.editorStore.set("kept", existing);
        fake.runTransform();

        expect(fake.editorStore.get("kept")).toBe(existing);
        expect(fake.editorStore.has("added")).toBe(true);
    });

    test("invalid JSON skips the import with one error line naming the file and does not throw", async () => {
        write(".mcp.json", "{ not json");
        const fake = await setUp();
        fake.runTransform();

        expect(fake.editorStore.size).toBe(0);
        expect(errors).toHaveBeenCalledTimes(1);
        expect(String(errors.mock.calls[0]?.[0])).toContain(join(root, ".mcp.json"));
        expect(fake.hookNames).toContain("context");
    });

    test("no .mcp.json registers no transform", async () => {
        const fake = await setUp();
        fake.runTransform();

        expect(fake.editorStore.size).toBe(0);
    });
});

describe("context hook", () => {
    test("pushes one part with imports first, then unscoped rules, in opencode's render", async () => {
        write("CLAUDE.md", "# Project\n@docs/style.md\n");
        write("docs/style.md", "style body\n");
        write(".claude/rules/always.md", "always body\n");
        write(".claude/rules/scoped.md", '---\npaths:\n  - "src/**"\n---\nscoped body\n');
        const fake = await setUp();
        const parts = fake.fireContext();

        expect(parts).toHaveLength(1);
        expect(parts[0]?.text).toBe(
            [
                `Instructions from: ${join(root, "docs/style.md")}\nstyle body`,
                `Instructions from: ${join(root, ".claude/rules/always.md")}\nalways body`,
            ].join("\n\n"),
        );
    });

    test("pushes nothing when there are no imports and no unscoped rules", async () => {
        write("CLAUDE.md", "# Project\n");
        write(".claude/rules/scoped.md", '---\npaths:\n  - "src/**"\n---\nscoped body\n');
        const fake = await setUp();

        expect(fake.fireContext()).toEqual([]);
    });

    test("re-reads the rules on every call", async () => {
        const fake = await setUp();
        expect(fake.fireContext()).toEqual([]);

        write(".claude/rules/late.md", "late body\n");

        expect(fake.fireContext()[0]?.text).toContain("late body");
    });
});

describe("path-scoped rules", () => {
    beforeEach(() => {
        write(".claude/rules/ts.md", '---\npaths:\n  - "src/**/*.ts"\n---\nts body\n');
        write(".claude/rules/docs.md", '---\npaths:\n  - "docs/**"\n---\ndocs body\n');
        write(".claude/rules/always.md", "always body\n");
    });

    test("appends a matching rule to the tool result once per session", async () => {
        const fake = await setUp();
        const first = fake.afterTool("read", { path: join(root, "src/a/b.ts") });

        expect(textOf(first)).toEqual([
            "file body",
            "Project rules that apply to src/a/b.ts:\n\nInstructions from: .claude/rules/ts.md\nts body",
        ]);

        const second = fake.afterTool("read", { path: "src/c.ts" });
        expect(textOf(second)).toEqual(["file body"]);

        const otherSession = fake.afterTool("read", { path: "src/c.ts" }, { sessionID: "ses_2" });
        expect(textOf(otherSession)).toHaveLength(2);
    });

    test("a relative path resolves against the plugin directory", async () => {
        mkdirSync(join(root, "sub"), { recursive: true });
        const fake = await setUp(join(root, "sub"));

        expect(textOf(fake.afterTool("edit", { path: "../docs/readme.md" }))[1]).toContain("docs body");
    });

    test("joins several matching rules into one block", async () => {
        const fake = await setUp();
        const result = fake.afterTool("patch", {
            patchText: "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: docs/new.md\n+hi\n*** End Patch",
        });
        const block = textOf(result)[1] as string;

        expect(block.startsWith("Project rules that apply to src/a.ts, docs/new.md:\n\n")).toBe(true);
        expect(block).toContain("Instructions from: .claude/rules/docs.md\ndocs body");
        expect(block).toContain("Instructions from: .claude/rules/ts.md\nts body");
        expect(block).not.toContain("always body");
    });

    test("reads Move to and Delete File headers of a patch", async () => {
        const fake = await setUp();
        const moved = fake.afterTool("patch", {
            patchText: "*** Begin Patch\n*** Update File: old.txt\n*** Move to: docs/moved.md\n*** End Patch",
        });
        const deleted = fake.afterTool("patch", {
            patchText: "*** Begin Patch\n*** Delete File: src/gone.ts\n*** End Patch",
        });

        expect(textOf(moved)[1]).toContain("docs body");
        expect(textOf(deleted)[1]).toContain("ts body");
    });

    test("ignores a call whose status is error", async () => {
        const fake = await setUp();
        const result = fake.afterTool("read", { path: "src/a.ts" }, { status: "error" });

        expect(textOf(result)).toEqual(["file body"]);
        expect(textOf(fake.afterTool("read", { path: "src/a.ts" }))).toHaveLength(2);
    });

    test("ignores a path outside the root and a tool that is not a file tool", async () => {
        const fake = await setUp();

        expect(textOf(fake.afterTool("read", { path: "../elsewhere/src/a.ts" }))).toEqual(["file body"]);
        expect(textOf(fake.afterTool("read", { path: "/etc/src/a.ts" }))).toEqual(["file body"]);
        expect(textOf(fake.afterTool("shell", { path: "src/a.ts" }))).toEqual(["file body"]);
    });

    test("carries a string content and an output-only result over into the content parts", async () => {
        const fake = await setUp();
        const fromString = fake.afterTool("write", { path: "src/a.ts" }, { result: { content: "written" } });
        const fromOutput = fake.afterTool("write", { path: "docs/a.md" }, { result: { output: { ok: true } } });

        expect(textOf(fromString)[0]).toBe("written");
        expect(textOf(fromOutput)[0]).toBe('{"ok":true}');
        expect(textOf(fromOutput)[1]).toContain("docs body");
    });

    test("a compaction returns the session's rules and leaves other sessions alone", async () => {
        const fake = await setUp();
        fake.afterTool("read", { path: "src/a.ts" });
        fake.afterTool("read", { path: "src/a.ts" }, { sessionID: "ses_2" });

        fake.fireCompaction("ses_1");

        expect(textOf(fake.afterTool("read", { path: "src/a.ts" }))).toHaveLength(2);
        expect(textOf(fake.afterTool("read", { path: "src/a.ts" }, { sessionID: "ses_2" }))).toEqual(["file body"]);
    });
});
