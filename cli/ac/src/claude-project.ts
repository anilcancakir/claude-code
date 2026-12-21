import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

/**
 * Pure, synchronous reader of a Claude Code project: `.claude/rules`, `@imports` in CLAUDE.md and
 * CLAUDE.local.md, and `.mcp.json` servers. Host-neutral on purpose: the Kiro steering sync and the
 * opencode plugin both consume it, so nothing here knows either host.
 *
 * Reads only, never writes, and uses `node:` builtins alone so it runs under Node 22.13+ and Bun.
 * A missing file or directory is a normal empty result; any other fs error propagates. Every byte
 * read from the project is untrusted: no path is built from it except an `@import`, and that one is
 * checked against the real (symlink-resolved) project root, or the home directory for the user's own
 * CLAUDE.local.md.
 */

export interface ClaudeRule {
    /** Path relative to `<root>/.claude/rules`, with `/` separators, e.g. `api/auth.md`. */
    readonly name: string;
    /** Absolute file path. */
    readonly file: string;
    /** Body with the frontmatter removed, trimmed. */
    readonly body: string;
    /** Glob patterns from `paths:`, or null when the rule is unscoped (always on). */
    readonly paths: readonly string[] | null;
}

export interface ClaudeMcpServer {
    readonly command?: string;
    readonly args?: readonly string[];
    readonly env?: Readonly<Record<string, string>>;
    readonly type?: string;
    readonly url?: string;
    readonly headers?: Readonly<Record<string, string>>;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/;
const INLINE_CODE = /(`+)[\s\S]*?\1/g;
// `@` must start the line or follow whitespace, so an e-mail address is never an import.
const IMPORT_TOKEN = /(?<!\S)@([^\s\0]+)/g;
const IMPORT_TRAILING_PUNCTUATION = /[.,;:!?)\]'"]+$/;
const MISSING_PATH_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR", "ENAMETOOLONG", "ELOOP"]);

function errnoCode(error: unknown): string | undefined {
    return (error as NodeJS.ErrnoException | null)?.code;
}

function isMissingPathError(error: unknown): boolean {
    const code = errnoCode(error);

    return code !== undefined && MISSING_PATH_CODES.has(code);
}

/** Content of `file`, or undefined when the file or one of its parent directories does not exist. */
export function readTextIfPresent(file: string): string | undefined {
    try {
        return readFileSync(file, "utf8");
    } catch (error) {
        if (isMissingPathError(error)) {
            return undefined;
        }
        throw error;
    }
}

/** `path` with every symlink resolved, or undefined when it does not exist. */
function realPathIfPresent(path: string): string | undefined {
    try {
        return realpathSync(path);
    } catch (error) {
        if (isMissingPathError(error)) {
            return undefined;
        }
        throw error;
    }
}

function isFile(path: string): boolean {
    try {
        return statSync(path).isFile();
    } catch (error) {
        if (isMissingPathError(error)) {
            return false;
        }
        throw error;
    }
}

/** Whether `path` is `base` itself or lies below it; both are absolute and already normalized. */
export function isInside(base: string, path: string): boolean {
    const relativePath = relative(base, path);

    return relativePath !== ".." && !relativePath.startsWith("../") && !isAbsolute(relativePath);
}

/** Splits on commas that sit outside braces, so `src/*.{ts,tsx}` stays one pattern. */
function splitOutsideBraces(text: string): string[] {
    const parts: string[] = [];
    let current = "";
    let depth = 0;
    for (const char of text) {
        if (char === "{") {
            depth++;
        }
        if (char === "}") {
            depth--;
        }
        if (char === "," && depth === 0) {
            parts.push(current);
            current = "";
        } else {
            current += char;
        }
    }
    parts.push(current);

    return parts;
}

function unquote(value: string): string {
    const text = value.trim();
    const quote = text[0];

    return (quote === '"' || quote === "'") && text.length > 1 && text.endsWith(quote) ? text.slice(1, -1) : text;
}

function pathsFrom(frontmatter: string): string[] | null {
    const lines = frontmatter.split(/\r?\n/);
    const index = lines.findIndex((line) => /^paths:/.test(line));
    if (index === -1) {
        return null;
    }

    const inline = (lines[index] as string).slice("paths:".length).trim();
    let raw: string[];
    if (inline === "") {
        raw = [];
        for (const line of lines.slice(index + 1)) {
            const item = /^\s*-\s*(.+)$/.exec(line);
            if (item === null) {
                break;
            }
            raw.push(item[1] as string);
        }
    } else {
        const list = inline.startsWith("[") && inline.endsWith("]") ? inline.slice(1, -1) : inline;
        raw = splitOutsideBraces(list);
    }

    const patterns = raw.map(unquote).filter((pattern) => pattern !== "");

    // Claude Code treats a match-all `paths` the same as no `paths`.
    return patterns.every((pattern) => pattern === "**") ? null : patterns;
}

/**
 * Splits a leading `---` frontmatter block from the rest of a markdown file. `body` is the text after
 * the closing fence, untrimmed; null when the file has no frontmatter.
 */
export function splitFrontmatter(source: string): { frontmatter: string; body: string } | null {
    const match = FRONTMATTER.exec(source);

    return match === null ? null : { frontmatter: match[1] as string, body: source.slice(match[0].length) };
}

function parseRuleSource(source: string): { body: string; paths: string[] | null } {
    const split = splitFrontmatter(source);
    if (split === null) {
        return { body: source.trim(), paths: null };
    }

    return { body: split.body.trim(), paths: pathsFrom(split.frontmatter) };
}

function listMarkdownFiles(directory: string, prefix: string): string[] {
    let entries;
    try {
        entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
        if (isMissingPathError(error)) {
            return [];
        }
        throw error;
    }

    return entries.flatMap((entry) => {
        const name = `${prefix}${entry.name}`;
        if (entry.isDirectory()) {
            return listMarkdownFiles(join(directory, entry.name), `${name}/`);
        }

        return entry.isFile() && entry.name.endsWith(".md") ? [name] : [];
    });
}

/** Index of the `]` closing the class opened at `start`, or -1 when it never closes. A first `]` is literal. */
function characterClassEnd(glob: string, start: number): number {
    const first = glob[start + 1] === "!" || glob[start + 1] === "^" ? start + 2 : start + 1;

    return glob.indexOf("]", first + 1);
}

/** `a-c` or `!ab` (the text between the brackets) as a regex class that never matches `/`. */
function characterClassToRegex(body: string): string {
    const negated = body.startsWith("!") || body.startsWith("^");
    const members = (negated ? body.slice(1) : body).replace(/[\\\]^]/g, "\\$&");

    return negated ? `[^${members}/]` : `[${members}]`;
}

function globToRegex(glob: string): string {
    let out = "";
    let braces = 0;
    for (let i = 0; i < glob.length; i++) {
        const char = glob[i] as string;
        if (char === "*" && glob[i + 1] === "*") {
            const slash = glob[i + 2] === "/";
            out += slash ? "(?:.*/)?" : ".*";
            i += slash ? 2 : 1;
        } else if (char === "*") {
            out += "[^/]*";
        } else if (char === "?") {
            out += "[^/]";
        } else if (char === "[" && characterClassEnd(glob, i) !== -1) {
            const end = characterClassEnd(glob, i);
            out += characterClassToRegex(glob.slice(i + 1, end));
            i = end;
        } else if (char === "{") {
            braces++;
            out += "(?:";
        } else if (char === "}" && braces > 0) {
            braces--;
            out += ")";
        } else if (char === "," && braces > 0) {
            out += "|";
        } else {
            out += char.replace(/[.+^$()|[\]\\{}]/g, "\\$&");
        }
    }

    return out;
}

/**
 * Reduces a `paths:` pattern to a root-relative glob with the gitignore anchoring applied: a leading
 * `/` anchors to the root, a pattern without another `/` matches at any depth, and a trailing `/` or
 * `/**` is dropped because every match already covers the directory's descendants. Null means the
 * pattern selects nothing.
 */
function normalizeGlob(pattern: string): string | null {
    let glob = pattern;
    if (glob.endsWith("/**")) {
        glob = glob.slice(0, -3);
        if (glob === "") {
            return "**";
        }
    } else if (glob.endsWith("/")) {
        glob = glob.slice(0, -1);
    }

    if (glob.startsWith("/")) {
        glob = glob.slice(1);
    } else if (!glob.includes("/") && glob !== "**") {
        glob = `**/${glob}`;
    }

    return glob === "" ? null : glob;
}

/** Nearest ancestor of `directory` (inclusive) holding `.git` (a directory or a worktree file), else `directory`. */
export function findProjectRoot(directory: string): string {
    let current = resolve(directory);
    while (!existsSync(join(current, ".git"))) {
        const parent = dirname(current);
        if (parent === current) {
            return directory;
        }
        current = parent;
    }

    return current;
}

/**
 * Loads every `*.md` under `<root>/.claude/rules`, recursing into subdirectories, sorted by `name`.
 * A rule whose body is empty after the frontmatter is dropped. Symlinks are not followed.
 */
export function loadClaudeRules(root: string): ClaudeRule[] {
    const rulesDirectory = join(root, ".claude", "rules");

    return listMarkdownFiles(rulesDirectory, "")
        .sort()
        .flatMap((name) => {
            const file = join(rulesDirectory, name);
            const source = readTextIfPresent(file);
            if (source === undefined) {
                return [];
            }
            const { body, paths } = parseRuleSource(source);

            return body === "" ? [] : [{ name, file, body, paths }];
        });
}

/**
 * Gitignore-style matching as Claude Code does for rule `paths`: a pattern without a slash matches
 * at any depth, a leading slash anchors it, and a match on a directory covers everything inside.
 * `relativePath` is root-relative with `/`. An unscoped rule never matches here; callers treat it
 * as always on.
 */
export function ruleMatches(rule: ClaudeRule, relativePath: string): boolean {
    if (rule.paths === null) {
        return false;
    }

    return rule.paths.some((pattern) => {
        const glob = normalizeGlob(pattern);

        return glob !== null && new RegExp(`^(?:${globToRegex(glob)})(?:/.*)?$`).test(relativePath);
    });
}

/**
 * The matching semantics of {@link ruleMatches} as minimatch patterns, for hosts that match with
 * minimatch `dot: true` against a root-relative path. Every pattern yields itself and `<glob>/**`,
 * because `ruleMatches` lets a match on any path cover everything below it; only the match-all `**`
 * stays alone.
 */
export function toMinimatchPatterns(paths: readonly string[]): string[] {
    const patterns = new Set<string>();
    for (const pattern of paths) {
        const glob = normalizeGlob(pattern);
        if (glob === null) {
            continue;
        }
        patterns.add(glob);
        if (glob !== "**") {
            patterns.add(`${glob}/**`);
        }
    }

    return [...patterns];
}

function importCandidates(source: string): string[] {
    const candidates: string[] = [];
    let fence: string | null = null;
    for (const line of source.split(/\r?\n/)) {
        if (fence !== null) {
            const close = FENCE_CLOSE.exec(line)?.[1];
            if (close !== undefined && close[0] === fence[0] && close.length >= fence.length) {
                fence = null;
            }
            continue;
        }

        const open = FENCE_OPEN.exec(line)?.[1];
        if (open !== undefined) {
            fence = open;
            continue;
        }

        for (const match of line.replace(INLINE_CODE, " ").matchAll(IMPORT_TOKEN)) {
            const candidate = (match[1] as string).replace(/#.*$/, "").replace(IMPORT_TRAILING_PUNCTUATION, "");
            if (candidate !== "") {
                candidates.push(candidate);
            }
        }
    }

    return candidates;
}

/**
 * Absolute paths of the existing files that `@path` tokens in `<root>/CLAUDE.md` and
 * `<root>/CLAUDE.local.md` point at, in document order and deduplicated. One level only: an import's
 * own imports are not followed. Tokens inside fenced or inline code are skipped. Existence is the
 * filter, so an e-mail address or `@scope/package` drops out on its own.
 *
 * Trust differs by file. CLAUDE.md is committed, so a clone can carry anything in it: its imports
 * resolve against `root` and the symlink-resolved target must lie inside the real project root, and
 * `@~/` imports are dropped (`@~/.aws/credentials` must not be one commit away). CLAUDE.local.md is
 * the user's own: `@~/` expands to `home`, and the resolved target may lie inside the real root or
 * the real home. The returned path is the lexical one, not the symlink target.
 *
 * `home` exists so a test can pin the expansion target; Bun's `os.homedir()` ignores a `HOME`
 * override.
 */
export function claudeImports(root: string, home: string = homedir()): string[] {
    const realRoot = realPathIfPresent(root);
    if (realRoot === undefined) {
        return [];
    }
    const realHome = realPathIfPresent(home);
    const imports = new Set<string>();
    for (const [name, userAuthored] of [["CLAUDE.md", false], ["CLAUDE.local.md", true]] as const) {
        const source = readTextIfPresent(join(root, name));
        if (source === undefined) {
            continue;
        }
        for (const candidate of importCandidates(source)) {
            const homeRelative = candidate.startsWith("~/");
            if (homeRelative && !userAuthored) {
                continue;
            }
            const target = homeRelative ? resolve(home, candidate.slice(2)) : resolve(root, candidate);
            const real = realPathIfPresent(target);
            if (real === undefined) {
                continue;
            }
            const insideHome = userAuthored && realHome !== undefined && isInside(realHome, real);
            if ((isInside(realRoot, real) || insideHome) && isFile(real)) {
                imports.add(target);
            }
        }
    }

    return [...imports];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
    return typeof value === "string" && value !== "" ? value : undefined;
}

function stringRecord(value: unknown): Record<string, string> | undefined {
    if (!isPlainObject(value)) {
        return undefined;
    }

    return Object.fromEntries(
        Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
}

function parseServer(value: unknown): ClaudeMcpServer | null {
    if (!isPlainObject(value)) {
        return null;
    }
    const command = nonEmptyString(value["command"]);
    const url = nonEmptyString(value["url"]);
    if (command === undefined && url === undefined) {
        return null;
    }

    return {
        command,
        args: Array.isArray(value["args"])
            ? value["args"].filter((arg): arg is string => typeof arg === "string")
            : undefined,
        env: stringRecord(value["env"]),
        type: nonEmptyString(value["type"]),
        url,
        headers: stringRecord(value["headers"]),
    };
}

/** A configuration file that exists but does not parse; the message names the file. */
export class InvalidJsonError extends Error {}

function readJsonIfPresent(file: string): unknown {
    const source = readTextIfPresent(file);
    if (source === undefined) {
        return undefined;
    }
    try {
        return JSON.parse(source);
    } catch (error) {
        throw new InvalidJsonError(`Invalid JSON in ${file}: ${(error as Error).message}`);
    }
}

function parseServers(value: unknown): Record<string, ClaudeMcpServer> {
    if (!isPlainObject(value)) {
        return {};
    }

    // fromEntries defines own properties, so a server named `__proto__` cannot rewrite the prototype.
    return Object.fromEntries(
        Object.entries(value).flatMap(([name, entry]) => {
            const server = parseServer(entry);

            return server === null ? [] : [[name, server] as const];
        }),
    );
}

/**
 * The `mcpServers` of `<root>/.mcp.json`, with fields of the wrong type dropped and any entry that
 * has neither `command` nor `url` removed. A missing file is `{}`.
 *
 * @throws Error naming the file when its content is not valid JSON.
 */
export function readClaudeMcpServers(root: string): Record<string, ClaudeMcpServer> {
    const parsed = readJsonIfPresent(join(root, ".mcp.json"));

    return isPlainObject(parsed) ? parseServers(parsed["mcpServers"]) : {};
}

/**
 * The local-scope servers `claude mcp add` stores for one project in `<configDir>/.claude.json`, under
 * `projects[<projectKey>].mcpServers`, parsed like `.mcp.json`. They are private to the user, so they
 * often carry a token in the URL. A missing file or project entry is `{}`.
 *
 * @param projectKey The canonical git root Claude Code keys the entry on (the main repository for a worktree).
 * @param configDir `CLAUDE_CONFIG_DIR` when set, otherwise the home directory.
 * @throws InvalidJsonError naming the file when its content is not valid JSON.
 */
export function readClaudeLocalMcpServers(projectKey: string, configDir: string): Record<string, ClaudeMcpServer> {
    const parsed = readJsonIfPresent(join(configDir, ".claude.json"));
    if (!isPlainObject(parsed) || !isPlainObject(parsed["projects"])) {
        return {};
    }
    const project = Object.hasOwn(parsed["projects"], projectKey) ? parsed["projects"][projectKey] : undefined;

    return isPlainObject(project) ? parseServers(project["mcpServers"]) : {};
}
