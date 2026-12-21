import { execFileSync, spawnSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    realpathSync,
    rmdirSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import {
    claudeImports,
    findProjectRoot,
    InvalidJsonError,
    isInside,
    loadClaudeRules,
    readClaudeLocalMcpServers,
    readClaudeMcpServers,
    readTextIfPresent,
    splitFrontmatter,
    toMinimatchPatterns,
} from "./claude-project.ts";
import type { ClaudeMcpServer } from "./claude-project.ts";

/**
 * Mirrors the Claude Code configuration of a project into the places Kiro CLI reads, because Kiro
 * cannot read Claude Code's own files: `.claude/rules`, nested CLAUDE.md files and `@imports` become
 * steering files, a Claude skill whose frontmatter lacks `name:` becomes a named copy under
 * `.kiro/claude-skills/`, and the `.mcp.json` servers plus the project's local-scope servers from
 * `~/.claude.json` merge into `.kiro/settings/mcp.json` (git-excluded when we create it; the local-scope
 * servers, which often carry a token, only go into a file git ignores, and make it mode 0600).
 *
 * Idempotent: a file is written only when its content differs, and the manifest at
 * `.kiro/.ac-claude-sync.json` records every generated file and MCP server so a later run removes
 * what no longer has a source. Nothing else under `.kiro/` is touched, and a project with no Claude
 * Code configuration gets no `.kiro` directory at all. Read and write failures propagate; a missing
 * file is the only error treated as normal. A symlink anywhere on the way to a `.kiro` target aborts
 * the sync with an error before anything changes, and running in the home directory is a no-op.
 */

export interface KiroSyncOptions {
    /** Home directory `@~/` imports expand to; defaults to the OS home. */
    readonly home?: string;
    /** Where `.claude.json` lives; defaults to `CLAUDE_CONFIG_DIR`, then `home`, as in Claude Code. */
    readonly claudeConfigDir?: string;
}

export interface KiroSyncResult {
    readonly root: string;
    /** Generated files and the MCP file written because their content changed. */
    readonly written: number;
    /** Previously generated files, and the MCP file when we created it, that were deleted. */
    readonly removed: number;
}

interface Manifest {
    readonly files: readonly string[];
    readonly mcpServers: readonly string[];
    readonly mcpFileCreated: boolean;
}

interface McpPlan {
    readonly action: "none" | "write" | "delete";
    readonly text: string;
    readonly owned: readonly string[];
    readonly created: boolean;
}

const MANIFEST_FILE = ".kiro/.ac-claude-sync.json";
const MCP_FILE = ".kiro/settings/mcp.json";
const STEERING_DIR = ".kiro/steering";
const SKILLS_DIR = ".kiro/claude-skills";
// The manifest is file input: only paths of the shape this module generates may be deleted from it.
const OWNED_FILE = /^\.kiro\/(?:steering\/claude-[^/]+\.md|claude-skills\/(?!\.\.?\/)[^/]+\/SKILL\.md)$/;
const EXCLUDE_HEADER = "# ac kiro-sync: Kiro mirrors of Claude Code files";
const EXCLUDE_LINES = ["/.kiro/steering/claude-*.md", "/.kiro/claude-skills/", "/.kiro/.ac-claude-sync.json"];
const EXCLUDE_MCP_LINE = "/.kiro/settings/mcp.json";
const EXCLUDE_MANAGED: ReadonlySet<string> = new Set([...EXCLUDE_LINES, EXCLUDE_MCP_LINE]);
const NESTED_CLAUDE_MD_SUFFIX = "/CLAUDE.md";
// The agents already load `<root>/.claude/CLAUDE.md` as a resource.
const PROJECT_CLAUDE_DIR = ".claude";

function slugOf(text: string): string {
    return text.replaceAll("/", "--").replace(/[^A-Za-z0-9._-]/g, "-");
}

function isGitRepo(root: string): boolean {
    return existsSync(join(root, ".git"));
}

function git(root: string, args: readonly string[]): string {
    return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function parseJson(file: string, text: string): unknown {
    try {
        return JSON.parse(text);
    } catch (error) {
        throw new Error(`Invalid JSON in ${file}: ${(error as Error).message}`);
    }
}

function asRecord(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}

function stringsOf(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/**
 * Refuses a `.kiro` path that would be read, written or deleted through a symlink. A repository can
 * commit `.kiro/claude-skills -> ../../victim`, and a sync that followed it would overwrite files
 * outside the project. Every existing component from `<root>/.kiro` down to the target is lstat'ed,
 * and the deepest existing directory must resolve inside the real root.
 *
 * @param relativePath Root-relative with `/`, starting at `.kiro`; the target need not exist yet.
 * @throws Error naming the offending path.
 */
function assertPlainKiroPath(root: string, relativePath: string): void {
    let current = root;
    let deepestDirectory = root;
    for (const segment of relativePath.split("/")) {
        current = join(current, segment);
        const stat = lstatSync(current, { throwIfNoEntry: false });
        if (stat === undefined) {
            break;
        }
        if (stat.isSymbolicLink()) {
            throw new Error(`kiro-sync: refusing to follow the symlink ${current}`);
        }
        if (stat.isDirectory()) {
            deepestDirectory = current;
        }
    }
    if (!isInside(realpathSync(root), realpathSync(deepestDirectory))) {
        throw new Error(`kiro-sync: ${join(root, relativePath)} resolves outside the project`);
    }
}

function readKiroText(root: string, relativePath: string): string | undefined {
    assertPlainKiroPath(root, relativePath);

    return readTextIfPresent(join(root, relativePath));
}

function writeKiroFile(root: string, relativePath: string, content: string): boolean {
    assertPlainKiroPath(root, relativePath);

    return writeUnlessSame(join(root, relativePath), content);
}

function removeKiroFile(root: string, relativePath: string): void {
    assertPlainKiroPath(root, relativePath);
    rmSync(join(root, relativePath));
}

function removeKiroDirectoryIfEmpty(root: string, relativePath: string): void {
    assertPlainKiroPath(root, relativePath);
    const directory = join(root, relativePath);
    if (existsSync(directory) && readdirSync(directory).length === 0) {
        rmdirSync(directory);
    }
}

function readManifest(root: string): Manifest {
    const file = join(root, MANIFEST_FILE);
    const raw = readKiroText(root, MANIFEST_FILE);
    const record = raw === undefined ? {} : asRecord(parseJson(file, raw));

    return {
        files: stringsOf(record["files"]).filter((path) => OWNED_FILE.test(path)),
        mcpServers: stringsOf(record["mcpServers"]),
        mcpFileCreated: record["mcpFileCreated"] === true,
    };
}

function writeUnlessSame(file: string, content: string): boolean {
    if (readTextIfPresent(file) === content) {
        return false;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);

    return true;
}

function steeringFrontmatter(patterns: readonly string[] | null): string {
    return patterns === null
        ? "---\ninclusion: always\n---\n"
        : `---\ninclusion: fileMatch\nfileMatchPattern: ${JSON.stringify(patterns)}\n---\n`;
}

/** Adds a steering file, appending `-2`, `-3`, ... when its slug is already taken. */
function addSteering(desired: Map<string, string>, prefix: string, slug: string, content: string): void {
    let path = `${STEERING_DIR}/${prefix}${slug}.md`;
    for (let attempt = 2; desired.has(path); attempt++) {
        path = `${STEERING_DIR}/${prefix}${slug}-${attempt}.md`;
    }
    desired.set(path, content);
}

function addRuleSteering(root: string, desired: Map<string, string>): void {
    for (const rule of loadClaudeRules(root)) {
        const patterns = rule.paths === null ? null : toMinimatchPatterns(rule.paths);
        // A scoped rule whose patterns select nothing could never fire.
        if (patterns !== null && patterns.length === 0) {
            continue;
        }
        const content = `${steeringFrontmatter(patterns)}Project rule from .claude/rules/${rule.name}:\n\n${rule.body}\n`;
        addSteering(desired, "claude-rule-", slugOf(rule.name.replace(/\.md$/, "")), content);
    }
}

/** Directories below the root that hold a tracked or untracked-but-not-ignored CLAUDE.md. */
function nestedClaudeMdDirs(root: string): string[] {
    if (!isGitRepo(root)) {
        return [];
    }
    const listing = git(root, ["ls-files", "-z", "-co", "--exclude-standard", "--", ":(glob)**/CLAUDE.md"]);
    const dirs = listing
        .split("\0")
        .filter((path) => path.endsWith(NESTED_CLAUDE_MD_SUFFIX))
        .map((path) => path.slice(0, -NESTED_CLAUDE_MD_SUFFIX.length))
        .filter((dir) => dir !== PROJECT_CLAUDE_DIR);

    return [...new Set(dirs)].sort();
}

function escapeGlob(text: string): string {
    return text.replace(/[\\*?[\]{}()!+@]/g, "\\$&");
}

function addNestedClaudeMd(root: string, desired: Map<string, string>): void {
    for (const dir of nestedClaudeMdDirs(root)) {
        const content = readTextIfPresent(join(root, dir, "CLAUDE.md"))?.trim();
        // A path git still lists after its file was deleted has no content to mirror.
        if (content === undefined || content === "") {
            continue;
        }
        addSteering(
            desired,
            "claude-md-",
            slugOf(dir),
            `${steeringFrontmatter([`${escapeGlob(dir)}/**`])}Instructions from ${dir}/CLAUDE.md:\n\n${content}\n`,
        );
    }
}

function shownImportPath(root: string, home: string, path: string): string {
    return isInside(root, path) ? relative(root, path) : `~/${relative(home, path)}`;
}

function addImports(root: string, home: string, desired: Map<string, string>): void {
    for (const path of claudeImports(root, home)) {
        const content = readTextIfPresent(path)?.trim();
        if (content === undefined || content === "") {
            continue;
        }
        const stem = basename(path, extname(path));
        const shown = shownImportPath(root, home, path);
        addSteering(
            desired,
            "claude-import-",
            slugOf(stem),
            `${steeringFrontmatter(null)}Imported by the project CLAUDE.md: ${shown}\n\n${content}\n`,
        );
    }
}

/**
 * Kiro skips a SKILL.md without `name:`, and Claude Code does not require one, so a skill with a
 * `description` and no `name` is copied under the directory's name. Named skills already work in
 * place and skills without a description are not skills Kiro could list.
 */
function addSkillCopies(root: string, desired: Map<string, string>): void {
    const skillsRoot = join(root, ".claude", "skills");
    if (!existsSync(skillsRoot)) {
        return;
    }
    const dirs = readdirSync(skillsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();

    for (const dir of dirs) {
        const source = readTextIfPresent(join(skillsRoot, dir, "SKILL.md"));
        const split = source === undefined ? null : splitFrontmatter(source);
        if (split === null || /^name\s*:/m.test(split.frontmatter) || !/^description\s*:/m.test(split.frontmatter)) {
            continue;
        }
        const pointer = `This skill's files live in .claude/skills/${dir}/; read the files it references from there.`;
        desired.set(
            `${SKILLS_DIR}/${dir}/SKILL.md`,
            `---\nname: ${JSON.stringify(dir)}\n${split.frontmatter}\n---\n${pointer}\n\n${split.body.trim()}\n`,
        );
    }
}

function toKiroServer(server: ClaudeMcpServer): Record<string, unknown> {
    if (server.command !== undefined) {
        return { command: server.command, args: server.args, env: server.env };
    }

    return { url: server.url, headers: server.headers };
}

/**
 * Merges the Claude Code servers into `.kiro/settings/mcp.json`. A server we added earlier is
 * replaced; a server of the same name that we did not add is kept and ours skipped with a warning.
 */
function planMcp(root: string, manifest: Manifest, servers: Record<string, ClaudeMcpServer>): McpPlan {
    const file = join(root, MCP_FILE);
    const raw = readKiroText(root, MCP_FILE);
    const existed = raw !== undefined;
    const document = existed ? asRecord(parseJson(file, raw)) : {};
    const current = asRecord(document["mcpServers"]);
    const ownedBefore = new Set(manifest.mcpServers);

    const merged = new Map(Object.entries(current).filter(([name]) => !ownedBefore.has(name)));
    const owned: string[] = [];
    for (const [name, server] of Object.entries(servers)) {
        if (merged.has(name)) {
            process.stderr.write(
                `kiro-sync: keeping MCP server "${name}" from ${MCP_FILE}; the Claude Code server of that name is skipped\n`,
            );
            continue;
        }
        merged.set(name, toKiroServer(server));
        owned.push(name);
    }

    if (merged.size === 0) {
        if (!existed) {
            return { action: "none", text: "", owned, created: false };
        }
        if (manifest.mcpFileCreated) {
            return { action: "delete", text: "", owned, created: false };
        }
    }

    const mergedServers = Object.fromEntries(merged);
    const changed = !existed || JSON.stringify(mergedServers) !== JSON.stringify(current);
    const text = `${JSON.stringify({ ...document, mcpServers: mergedServers }, null, 2)}\n`;

    return {
        action: changed ? "write" : "none",
        text,
        owned,
        created: existed ? manifest.mcpFileCreated : true,
    };
}

function removeEmptySkillDirs(root: string, removedFiles: readonly string[]): void {
    for (const path of removedFiles.filter((file) => file.startsWith(`${SKILLS_DIR}/`))) {
        removeKiroDirectoryIfEmpty(root, dirname(path));
    }
    removeKiroDirectoryIfEmpty(root, SKILLS_DIR);
}

/**
 * Keeps the generated files out of `git status` without touching the tracked `.gitignore`. The block
 * is rebuilt on every run: the previous one (the header and the managed lines right after it) is cut
 * out and the current one appended, so a line for a file we no longer own disappears.
 */
function ensureExcludeBlock(root: string, mcpFileCreated: boolean): void {
    const file = resolve(root, git(root, ["rev-parse", "--git-path", "info/exclude"]).trim());
    const text = readTextIfPresent(file) ?? "";
    const lines = text.split("\n");

    const headerIndex = lines.indexOf(EXCLUDE_HEADER);
    if (headerIndex !== -1) {
        let end = headerIndex + 1;
        while (end < lines.length && EXCLUDE_MANAGED.has(lines[end] as string)) {
            end++;
        }
        lines.splice(headerIndex, end - headerIndex);
    }

    const kept = lines.join("\n");
    const block = [EXCLUDE_HEADER, ...EXCLUDE_LINES, ...(mcpFileCreated ? [EXCLUDE_MCP_LINE] : [])];
    writeUnlessSame(file, `${kept === "" || kept.endsWith("\n") ? kept : `${kept}\n`}${block.join("\n")}\n`);
}

/**
 * The path Claude Code keys a project's local settings on: the main repository's root, so every
 * worktree of it shares one entry, or the project root outside git.
 */
function claudeProjectKey(root: string): string {
    if (!isGitRepo(root)) {
        return realpathSync(root);
    }
    const commonDir = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();

    return basename(commonDir) === ".git" ? dirname(commonDir) : root;
}

/** Whether git would leave `.kiro/settings/mcp.json` out of a commit: not a repository, not there yet, or ignored. */
function mcpFileIsPrivate(root: string): boolean {
    if (!isGitRepo(root) || readKiroText(root, MCP_FILE) === undefined) {
        return true;
    }
    // A tracked file is never reported as ignored, which is what makes it unsafe here.
    const check = spawnSync("git", ["-C", root, "check-ignore", "-q", MCP_FILE], { encoding: "utf8" });
    if (check.status === 0 || check.status === 1) {
        return check.status === 0;
    }
    throw new Error(`kiro-sync: git check-ignore failed in ${root}: ${check.stderr.trim()}`);
}

/**
 * The project's local-scope servers, which often carry a token in the URL. A Kiro mcp.json git would
 * commit gets none of them, and a torn or invalid `.claude.json` skips them with a warning rather than
 * stopping the Kiro launch the sync runs ahead of.
 */
function localMcpServers(root: string, configDir: string): Record<string, ClaudeMcpServer> {
    let servers: Record<string, ClaudeMcpServer>;
    try {
        servers = readClaudeLocalMcpServers(claudeProjectKey(root), configDir);
    } catch (error) {
        if (!(error instanceof InvalidJsonError)) {
            throw error;
        }
        process.stderr.write(`kiro-sync: skipping the local-scope MCP servers. ${error.message}\n`);

        return {};
    }
    const names = Object.keys(servers);
    if (names.length === 0 || mcpFileIsPrivate(root)) {
        return servers;
    }
    process.stderr.write(
        `kiro-sync: ${MCP_FILE} is not git-ignored, so the local-scope MCP servers `
            + `${names.map((name) => `"${name}"`).join(", ")} stay out of it; ignore the file to carry them\n`,
    );

    return {};
}

function isSamePath(first: string, second: string): boolean {
    return resolve(first) === resolve(second)
        || (existsSync(first) && existsSync(second) && realpathSync(first) === realpathSync(second));
}

/**
 * Brings `<project root>/.kiro` in line with the Claude Code configuration of the project that
 * contains `directory`.
 *
 * @throws Error naming the file when `.mcp.json`, `~/.claude.json`, `.kiro/settings/mcp.json` or the manifest
 *   is not valid JSON.
 */
export function syncKiro(directory: string, options: KiroSyncOptions = {}): KiroSyncResult {
    const root = findProjectRoot(directory);
    const home = options.home ?? homedir();
    const claudeConfigDir = options.claudeConfigDir ?? process.env["CLAUDE_CONFIG_DIR"] ?? home;
    // Kiro keeps its global configuration in `~/.kiro`; a project-level sync there would write into it.
    if (isSamePath(root, home)) {
        return { root, written: 0, removed: 0 };
    }
    const manifest = readManifest(root);

    // 1. Collect every file the Claude Code configuration should produce.
    const desired = new Map<string, string>();
    addRuleSteering(root, desired);
    addNestedClaudeMd(root, desired);
    addImports(root, home, desired);
    addSkillCopies(root, desired);
    // Local scope wins a name clash with `.mcp.json`, as it does in Claude Code.
    const localServers = localMcpServers(root, claudeConfigDir);
    const mcp = planMcp(root, manifest, { ...readClaudeMcpServers(root), ...localServers });

    // 2. Refuse before the first change when any target sits behind a symlink.
    const obsolete = manifest.files.filter((path) => !desired.has(path));
    for (const path of [...desired.keys(), ...obsolete]) {
        assertPlainKiroPath(root, path);
    }

    // 3. Drop what an earlier run generated and nothing produces now.
    const stale = obsolete.filter((path) => existsSync(join(root, path)));
    for (const path of stale) {
        removeKiroFile(root, path);
    }
    removeEmptySkillDirs(root, stale);
    let removed = stale.length;

    // 4. Write only the files whose content changed.
    let written = 0;
    for (const [path, content] of desired) {
        if (writeKiroFile(root, path, content)) {
            written++;
        }
    }
    if (mcp.action === "write") {
        writeKiroFile(root, MCP_FILE, mcp.text);
        written++;
    } else if (mcp.action === "delete") {
        removeKiroFile(root, MCP_FILE);
        removed++;
    }
    if (Object.keys(localServers).length > 0 && existsSync(join(root, MCP_FILE))) {
        chmodSync(join(root, MCP_FILE), 0o600);
    }

    // 5. Record ownership, or forget it when nothing is left.
    if (desired.size === 0 && mcp.owned.length === 0 && !mcp.created) {
        if (existsSync(join(root, MANIFEST_FILE))) {
            removeKiroFile(root, MANIFEST_FILE);
        }

        return { root, written, removed };
    }
    const manifestText = `${JSON.stringify(
        { version: 1, files: [...desired.keys()].sort(), mcpServers: [...mcp.owned], mcpFileCreated: mcp.created },
        null,
        2,
    )}\n`;
    writeKiroFile(root, MANIFEST_FILE, manifestText);
    if (isGitRepo(root)) {
        ensureExcludeBlock(root, mcp.created);
    }

    return { root, written, removed };
}
