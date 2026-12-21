import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { claudeImports, findProjectRoot, loadClaudeRules, readClaudeMcpServers, ruleMatches } from "./claude-project.ts";
import type { ClaudeMcpServer, ClaudeRule } from "./claude-project.ts";

/**
 * opencode server plugin (opencode 2.5.1) that carries a Claude Code project's files over: `@imports`
 * of CLAUDE.md and unscoped `.claude/rules` ride along as a system part on every request, path-scoped
 * rules are appended once per session to the result of the first read, edit, write or patch of a
 * matching file, and `.mcp.json` servers are registered unless the opencode config already names them.
 * CLAUDE.md itself, CLAUDE.local.md and `.claude/skills` are opencode's own business and not touched.
 *
 * The context types below declare only what this plugin uses: the shapes mirror
 * `packages/plugin/src/promise` of the opencode source, which is not a dependency.
 *
 * Rules and imports are re-read on every hook call so an edit takes effect without a restart. An fs
 * error other than a missing file propagates out of the hook, as it does from `claude-project.ts`.
 */

const PLUGIN_ID = "ac.claude-compat";
const WATCHED_TOOLS: ReadonlySet<string> = new Set(["read", "edit", "write", "patch"]);
const PATCH_HEADER = /^\*\*\* (?:Add File|Update File|Move to|Delete File):\s*(.+?)\s*$/;
const ENV_REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;
const INVALID_JSON_PREFIX = "Invalid JSON in ";

type McpServerConfig =
    | {
          readonly type: "local";
          readonly command: string[];
          readonly environment?: Record<string, string>;
          readonly codemode: false;
      }
    | {
          readonly type: "remote";
          readonly url: string;
          readonly headers?: Record<string, string>;
          readonly codemode: false;
      };

interface McpEditor {
    get(name: string): unknown;
    set(name: string, config: McpServerConfig): void;
}

interface ToolContent {
    readonly type: string;
    readonly text?: string;
}

interface ToolResult {
    readonly output?: unknown;
    readonly content?: string | ReadonlyArray<ToolContent>;
    readonly metadata?: unknown;
}

type ToolAfterEvent = {
    readonly tool: string;
    readonly sessionID: string;
    readonly input: unknown;
} & (
    | {
          readonly status: "completed";
          result: ToolResult;
      }
    | {
          readonly status: "error";
      }
);

interface ContextEvent {
    readonly system: Array<{ type: "text"; text: string }>;
}

interface CompactionEvent {
    readonly sessionID: string;
}

export interface PluginContext {
    readonly location: { readonly directory: string };
    readonly mcp: {
        transform(callback: (editor: McpEditor) => void): Promise<unknown>;
    };
    readonly session: {
        hook(name: "context", callback: (event: ContextEvent) => void): Promise<unknown>;
        hook(name: "compaction", callback: (event: CompactionEvent) => void): Promise<unknown>;
    };
    readonly tool: {
        hook(name: "execute.after", callback: (event: ToolAfterEvent) => Promise<void> | void): Promise<unknown>;
    };
}

function renderInstructions(label: string, content: string): string {
    return `Instructions from: ${label}\n${content}`;
}

/** Same render as opencode's own instruction discovery, so the model sees one familiar shape. */
function systemText(root: string): string {
    const sections: string[] = [];
    for (const file of claudeImports(root)) {
        const content = readFileSync(file, "utf8").trim();
        if (content !== "") {
            sections.push(renderInstructions(file, content));
        }
    }
    for (const rule of loadClaudeRules(root)) {
        if (rule.paths === null) {
            sections.push(renderInstructions(rule.file, rule.body));
        }
    }

    return sections.join("\n\n");
}

function expandVariables(text: string, serverName: string): string {
    return text.replace(ENV_REFERENCE, (_match, variable: string, fallback: string | undefined) => {
        const value = process.env[variable];
        if (value !== undefined) {
            return value;
        }
        if (fallback === undefined) {
            console.error(`${PLUGIN_ID}: MCP server "${serverName}" references unset variable ${variable}, using ""`);
        }

        return fallback ?? "";
    });
}

function expandRecord(
    record: Readonly<Record<string, string>> | undefined,
    serverName: string,
): Record<string, string> | undefined {
    if (record === undefined) {
        return undefined;
    }

    return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, expandVariables(value, serverName)]));
}

function convertServer(name: string, server: ClaudeMcpServer): McpServerConfig | null {
    const isStdio = server.command !== undefined && server.type !== "http" && server.type !== "sse";
    if (isStdio) {
        const environment = expandRecord(server.env, name);

        return {
            type: "local",
            command: [server.command as string, ...(server.args ?? [])].map((part) => expandVariables(part, name)),
            ...(environment === undefined ? {} : { environment }),
            codemode: false,
        };
    }
    if (server.url === undefined) {
        return null;
    }
    const headers = expandRecord(server.headers, name);

    return {
        type: "remote",
        url: expandVariables(server.url, name),
        ...(headers === undefined ? {} : { headers }),
        codemode: false,
    };
}

/** An invalid `.mcp.json` skips the MCP import with one line; any other failure still propagates. */
function readMcpServers(root: string): Record<string, ClaudeMcpServer> {
    try {
        return readClaudeMcpServers(root);
    } catch (error) {
        if (error instanceof Error && error.message.startsWith(INVALID_JSON_PREFIX)) {
            console.error(`${PLUGIN_ID}: skipping the .mcp.json import. ${error.message}`);

            return {};
        }
        throw error;
    }
}

function patchPaths(patchText: string): string[] {
    return patchText.split("\n").flatMap((line) => {
        const path = PATCH_HEADER.exec(line)?.[1];

        return path === undefined ? [] : [path];
    });
}

function touchedPaths(tool: string, input: unknown): string[] {
    if (typeof input !== "object" || input === null) {
        return [];
    }
    const fields = input as Record<string, unknown>;
    if (tool === "patch") {
        return typeof fields["patchText"] === "string" ? patchPaths(fields["patchText"]) : [];
    }

    return typeof fields["path"] === "string" ? [fields["path"]] : [];
}

/** Root-relative paths with `/` separators, deduplicated; anything outside the root is dropped. */
function rootRelativePaths(paths: readonly string[], directory: string, root: string): string[] {
    const relatives = paths.flatMap((path) => {
        const relativePath = relative(root, resolve(directory, path));
        const outside = relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath);

        return relativePath === "" || outside ? [] : [relativePath.split(sep).join("/")];
    });

    return [...new Set(relatives)];
}

/**
 * Appends a text block to a tool result. A string `content` becomes one text part; with no content at
 * all the stringified `output` is carried over first, because setting `content` stops opencode falling
 * back to it.
 */
function withBlock(result: ToolResult, block: string): ToolResult {
    let parts: ToolContent[];
    if (typeof result.content === "string") {
        parts = result.content === "" ? [] : [{ type: "text", text: result.content }];
    } else {
        parts = [...(result.content ?? [])];
    }
    if (parts.length === 0 && result.output !== undefined) {
        const text = typeof result.output === "string" ? result.output : JSON.stringify(result.output);
        parts.push({ type: "text", text: text ?? String(result.output) });
    }

    return { ...result, content: [...parts, { type: "text", text: block }] };
}

function ruleBlock(rules: readonly ClaudeRule[], paths: readonly string[]): string {
    const sections = rules.map((rule) => renderInstructions(`.claude/rules/${rule.name}`, rule.body));

    return `Project rules that apply to ${paths.join(", ")}:\n\n${sections.join("\n\n")}`;
}

function injectionKey(sessionID: string, ruleName: string): string {
    return `${sessionID}\0${ruleName}`;
}

export default {
    id: PLUGIN_ID,
    async setup(ctx: PluginContext): Promise<void> {
        const directory = ctx.location.directory;
        const root = findProjectRoot(directory);
        const injected = new Set<string>();

        // 1. Convert once at setup so an unset variable is reported once, not on every MCP reload.
        const servers = Object.entries(readMcpServers(root)).flatMap(([name, server]) => {
            const config = convertServer(name, server);

            return config === null ? [] : [[name, config] as const];
        });
        if (servers.length > 0) {
            await ctx.mcp.transform((editor) => {
                for (const [name, config] of servers) {
                    if (editor.get(name) === undefined) {
                        editor.set(name, config);
                    }
                }
            });
        }

        // 2. Imports and unscoped rules are always on, for every agent.
        await ctx.session.hook("context", (event) => {
            const text = systemText(root);
            if (text !== "") {
                event.system.push({ type: "text", text });
            }
        });

        // 3. Scoped rules arrive with the first matching file touch of a session.
        await ctx.tool.hook("execute.after", (event) => {
            if (event.status !== "completed" || !WATCHED_TOOLS.has(event.tool)) {
                return;
            }
            const paths = rootRelativePaths(touchedPaths(event.tool, event.input), directory, root);
            if (paths.length === 0) {
                return;
            }
            const rules = loadClaudeRules(root).filter(
                (rule) =>
                    rule.paths !== null &&
                    !injected.has(injectionKey(event.sessionID, rule.name)) &&
                    paths.some((path) => ruleMatches(rule, path)),
            );
            if (rules.length === 0) {
                return;
            }
            for (const rule of rules) {
                injected.add(injectionKey(event.sessionID, rule.name));
            }
            event.result = withBlock(event.result, ruleBlock(rules, paths));
        });

        // 4. A compaction drops the earlier tool results, so the session's rules have to return.
        await ctx.session.hook("compaction", (event) => {
            const prefix = `${event.sessionID}\0`;
            for (const key of injected) {
                if (key.startsWith(prefix)) {
                    injected.delete(key);
                }
            }
        });
    },
};
