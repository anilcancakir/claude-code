import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
    cpSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { isInside, readTextIfPresent, splitFrontmatter } from "./claude-project.ts";

/**
 * The mechanical half of `/ac:memory`: everything about one project's auto-memory directory that needs no
 * judgement. `scan` flags, `backup` copies, `fix-index` repairs index lines and `mark` records the audit.
 * No function here edits or deletes a topic note.
 */

const DAY_MS = 86_400_000;
const INDEX_FILE = "MEMORY.md";
const UNSORTED_FILE = "_index-unsorted.md";
const UNSORTED_HEADER = "---\nname: index-unsorted\ndescription: \"Notes not yet filed under a theme\"\nmetadata:\n"
    + "  type: reference\n---\n\n";
const UNSORTED_POINTER = `- [Unsorted](${UNSORTED_FILE}) - Notes not yet filed under a theme`;
const STATE_FILE = "memory-audit.json";

// Past either limit, orphans move to the unsorted sub-index so the index stays cheap to load.
const INDEX_MAX_LINES = 72;
const INDEX_MAX_BYTES = 9216;

/**
 * Cosine similarity from which two notes count as near-duplicate candidates. Tuned on the kodizm.com memory
 * directory (177 notes): a verified duplicate, two notes on one production timezone trap, scores 0.32, and 0.3
 * yields 4 pairs there against 13 at 0.25. The watchools directory (106 notes) tops out at 0.27.
 */
const DUP_THRESHOLD = 0.3;

const DESCRIPTION_CHARS = 100;
const GONE_SHOWN = 2;
const STALE_DONE_DAYS = 30;
const COLD_DAYS = 60;
const OPENED_WINDOW_DAYS = 30;
const WORK_EXPIRY_DAYS = 14;
const LONG_LINES = 40;
const LONG_BYTES = 3072;

const PREFERENCE_TYPES: ReadonlySet<string> = new Set(["user", "feedback"]);
const FINISHED_WORD = /\b(?:shipped|merged|fixed|landed|completed|superseded|resolved|abandoned)\b/i;
const OPEN_WORD = new RegExp(
    "\\b(?:todos?|pending|in\\s+progress|next\\s+steps?|deferred|follow-ups?|not\\s+yet|unverified|"
        + "open\\s+items?)\\b",
    "i",
);
// The `<...>` form is markdown's way to link a name that holds a parenthesis.
const MARKDOWN_LINK = /\]\((?:<([^>\n]+?\.md)>|([^)\n]+?\.md)(?:#[^)\n]*)?)\)/g;
const BACKTICKED = /`([^`\n]+)`/g;
const LINE_SUFFIX = /:\d+(?:-\d+)?$/;
const NOT_A_PATH = /[\s*?[\]{}<$]|:\/\/|^package:/;
const FILE_EXTENSION = /\.[A-Za-z][A-Za-z0-9]*$/;
const OPENED_NOTE = /\/memory\/([^/\s"'`;|&()<>]+\.md)/g;
const WORD = /[\p{L}\p{N}]+/gu;

export interface ScanOptions {
    readonly memoryDir: string;
    /** Project directory that the relative paths named in notes are checked against. */
    readonly projectDir: string;
    /** Print notes that are unchanged since the last mark too. */
    readonly all: boolean;
    readonly now: Date;
}

export interface FlaggedNote {
    readonly file: string;
    readonly type: string;
    readonly ageDays: number;
    readonly opened: number;
    /** Every signal, `gone:` paths uncapped; only the printed line caps them. */
    readonly signals: readonly string[];
    readonly description: string;
}

export interface WorkNote {
    readonly file: string;
    readonly ageDays: number;
    readonly description: string;
}

export interface ScanReport {
    readonly memoryDir: string;
    readonly projectDir: string;
    readonly notes: number;
    readonly changed: number;
    readonly orphans: number;
    /** ISO time of the last mark, or undefined when the project was never audited. */
    readonly auditedAt: string | undefined;
    /** `<index> -> <target>` for each index link whose target does not exist. */
    readonly deadPointers: readonly string[];
    /** Most signal kinds first, then oldest. */
    readonly flagged: readonly FlaggedNote[];
    readonly expiredWork: readonly WorkNote[];
}

export interface IndexChange {
    readonly index: string;
    readonly line: string;
}

export interface IndexRepair {
    readonly removed: readonly IndexChange[];
    readonly added: readonly IndexChange[];
}

interface Note {
    readonly file: string;
    readonly name: string;
    readonly description: string;
    readonly type: string;
    readonly body: string;
    readonly content: string;
    readonly sha: string;
    readonly modifiedMs: number;
}

interface AuditState {
    readonly audited_at: string;
    readonly notes: Readonly<Record<string, { readonly sha: string; readonly signals: readonly string[] }>>;
}

interface Audit {
    readonly notes: readonly Note[];
    readonly indexes: ReadonlyMap<string, string>;
    /** Every current signal of each note, keyed by file name; a note without any has an empty list. */
    readonly signals: ReadonlyMap<string, readonly string[]>;
    readonly opened: ReadonlyMap<string, number>;
}

/**
 * Claude Code's directory name for a project: the main worktree root (or `dir` itself outside git) with
 * every character that is not an ASCII letter or digit replaced by `-`.
 */
export function projectKey(dir: string): string {
    const absolute = resolve(dir);
    return projectRoot(absolute).replace(/[^A-Za-z0-9]/g, "-");
}

function projectRoot(dir: string): string {
    const commonDir = git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"])?.trim();
    if (commonDir === undefined) {
        return dir;
    }
    if (commonDir.endsWith("/.git")) {
        return commonDir.slice(0, -"/.git".length);
    }

    // A submodule's git directory lives inside its parent's, so only its own top level names it.
    return git(dir, ["rev-parse", "--show-toplevel"])?.trim() ?? dir;
}

/**
 * Part `part` (from 1) of `parts` near-equal shares of the flagged notes, so several readers can each take
 * one. A note stays with its flagged near-duplicates, because judging a pair takes both.
 */
export function partOf(flagged: readonly FlaggedNote[], part: number, parts: number): FlaggedNote[] {
    const byFile = new Map(flagged.map((note) => [note.file, note]));
    const size = Math.ceil(flagged.length / parts);
    const shares: FlaggedNote[][] = [[]];
    const placed = new Set<string>();
    for (const first of flagged) {
        if (shares.at(-1)!.length >= size) {
            shares.push([]);
        }
        const queue = [first];
        for (let note = queue.shift(); note !== undefined; note = queue.shift()) {
            if (placed.has(note.file)) {
                continue;
            }
            placed.add(note.file);
            shares.at(-1)!.push(note);
            const partners = note.signals.filter((signal) => signal.startsWith("dup:")).map((signal) => signal.slice(4));
            queue.push(...partners.flatMap((file) => byFile.get(file) ?? []));
        }
    }

    return shares[part - 1] ?? [];
}

/** Flags the notes that need a model's judgement. Writes nothing. */
export function scanMemory(options: ScanOptions): ScanReport {
    const memoryDir = resolve(options.memoryDir);
    const projectDir = resolve(options.projectDir);
    const audit = collectAudit(memoryDir, projectDir, options.now);
    const state = readState(memoryDir);
    const changed = new Set(
        audit.notes.filter((note) => state?.notes[note.file]?.sha !== note.sha).map((note) => note.file),
    );

    // 1. A settled note returns only for a signal not on record, or a near-duplicate partner that changed.
    const isSettled = (note: Note, signals: readonly string[]): boolean => {
        const recorded = state?.notes[note.file]?.signals ?? [];

        return !changed.has(note.file) && signals.every((signal) =>
            signal === "orphan"
            || (recorded.includes(signal) && !(signal.startsWith("dup:") && changed.has(signal.slice(4)))));
    };

    const flagged = audit.notes.flatMap((note): FlaggedNote[] => {
        const signals = audit.signals.get(note.file) ?? [];
        if (signals.length === 0 || (!options.all && isSettled(note, signals))) {
            return [];
        }

        return [{
            file: note.file,
            type: note.type,
            ageDays: ageInDays(note.modifiedMs, options.now),
            opened: audit.opened.get(note.file) ?? 0,
            signals,
            description: note.description,
        }];
    });

    // 2. Kinds, not entries: a note naming ten dead paths is not worse than one with three problems.
    const kinds = (note: FlaggedNote): number => new Set(note.signals.map((signal) => signal.split(":")[0])).size;
    flagged.sort((a, b) => kinds(b) - kinds(a) || b.ageDays - a.ageDays || a.file.localeCompare(b.file));

    return {
        memoryDir,
        projectDir,
        notes: audit.notes.length,
        changed: changed.size,
        orphans: [...audit.signals.values()].filter((signals) => signals.includes("orphan")).length,
        auditedAt: state?.audited_at,
        deadPointers: deadPointers(memoryDir, audit.indexes),
        flagged,
        expiredWork: expiredWorkNotes(join(dirname(memoryDir), "work"), options.now),
    };
}

/** Plain text for a model to read: a header, one line per flagged note up to `limit`, then expired work. */
export function formatScan(report: ScanReport, limit: number): string {
    return [
        `notes ${report.notes}, changed ${report.changed}, flagged ${report.flagged.length}, `
            + `orphans ${report.orphans}, last audit ${report.auditedAt?.slice(0, 10) ?? "never"}`,
        ...scanBody(report, limit),
    ].join("\n");
}

/**
 * One reader's share of the flagged notes as text. It states the share's own size only: given the
 * project's totals, a reader took the notes outside its share for missing ones.
 */
export function formatPart(report: ScanReport, part: number, parts: number): string {
    const flagged = partOf(report.flagged, part, parts);

    return [
        `share ${part} of ${parts}: ${flagged.length} notes, all listed here`,
        ...scanBody({ ...report, flagged, deadPointers: [], expiredWork: [] }, flagged.length),
    ].join("\n");
}

function scanBody(report: ScanReport, limit: number): string[] {
    const lines = [
        `memory ${report.memoryDir}`,
        `project ${report.projectDir}`,
    ];
    if (report.deadPointers.length > 0) {
        lines.push(`dead pointers: ${report.deadPointers.join(", ")}`);
    }
    for (const note of report.flagged.slice(0, limit)) {
        lines.push(
            `${note.file} | ${note.type} | ${note.ageDays}d | opened ${note.opened} | ${formatSignals(note.signals)} | `
                + cut(note.description),
        );
    }
    if (report.flagged.length > limit) {
        lines.push(`+${report.flagged.length - limit} more (raise --limit)`);
    }
    if (report.expiredWork.length > 0) {
        lines.push("work:");
        for (const work of report.expiredWork) {
            lines.push(`${work.file} | ${work.ageDays}d | ${cut(work.description)}`);
        }
    }

    return lines;
}

/**
 * Records the hash and current signals of every topic note as audited, apart from the `except` files,
 * which nobody judged and the next scan therefore shows again.
 *
 * @returns the number of notes recorded.
 * @throws Error when an `except` file is not a note, because a typo would settle the note it meant.
 */
export function markAudited(options: Omit<ScanOptions, "all"> & { readonly except?: readonly string[] }): number {
    const memoryDir = resolve(options.memoryDir);
    const except = new Set(options.except);
    const audit = collectAudit(memoryDir, resolve(options.projectDir), options.now);
    const files = new Set(audit.notes.map((note) => note.file));
    const unknown = [...except].filter((file) => !files.has(file));
    if (unknown.length > 0) {
        throw new Error(`no such note: ${unknown.join(", ")}`);
    }

    const judged = audit.notes.filter((note) => !except.has(note.file));
    const state: AuditState = {
        audited_at: options.now.toISOString(),
        notes: Object.fromEntries(
            judged.map((note) => [note.file, { sha: note.sha, signals: audit.signals.get(note.file) ?? [] }]),
        ),
    };
    writeFileSync(join(dirname(memoryDir), STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);

    return judged.length;
}

/**
 * Removes index lines whose only link is dead, then links every orphan: from MEMORY.md while it stays
 * within its limits, else from `_index-unsorted.md`. Writes only files whose content changed.
 */
export function fixIndex(memoryDir: string): IndexRepair {
    const before = readIndexes(memoryDir);
    const after = new Map<string, string>();
    const removed: IndexChange[] = [];
    const added: IndexChange[] = [];

    // 1. Drop the dead lines.
    for (const [index, content] of before) {
        const kept = content.split("\n").filter((line) => {
            const targets = linkTargets(line);
            // A line that also links a web page or any other target still points somewhere.
            const linksElsewhere = line
                .replace(MARKDOWN_LINK, (link) => link.includes("://") ? link : "")
                .includes("](");
            const dead = targets.length > 0
                && !linksElsewhere
                && targets.every((target) => !targetExists(memoryDir, target));
            if (dead) {
                removed.push({ index, line });
            }

            return !dead;
        });
        after.set(index, kept.join("\n"));
    }

    // 2. Link the orphans, all to one place.
    const orphans = findOrphans(readNotes(memoryDir), after);
    if (orphans.length > 0) {
        const lines = orphans.map((note) => {
            const description = note.description === "" ? "" : ` - ${cut(note.description)}`;

            const target = /[()]/.test(note.file) ? `<${note.file}>` : note.file;

            return `- [${note.name}](${target})${description}`;
        });
        const main = after.get(INDEX_FILE) ?? "";
        const candidate = appendLines(main, lines);
        if (fitsIndexLimits(candidate)) {
            after.set(INDEX_FILE, candidate);
            added.push(...lines.map((line) => ({ index: INDEX_FILE, line })));
        } else {
            after.set(UNSORTED_FILE, appendLines(after.get(UNSORTED_FILE) ?? UNSORTED_HEADER, lines));
            added.push(...lines.map((line) => ({ index: UNSORTED_FILE, line })));
            if (!linkTargets(main).includes(UNSORTED_FILE)) {
                after.set(INDEX_FILE, appendLines(main, [UNSORTED_POINTER]));
                added.push({ index: INDEX_FILE, line: UNSORTED_POINTER });
            }
        }
    }

    for (const [index, content] of after) {
        if (content !== before.get(index)) {
            writeFileSync(join(memoryDir, index), content);
        }
    }

    return { removed, added };
}

/**
 * Copies the memory directory, and `work/` when present, into a new directory under `memory-backups/`.
 * An existing backup is never reused: a taken stamp gets a numeric suffix.
 *
 * @returns the created directory.
 */
export function backupMemory(memoryDir: string, now: Date): string {
    const source = resolve(memoryDir);
    const backups = join(dirname(source), "memory-backups");
    mkdirSync(backups, { recursive: true });
    const created = createUnique(backups, now.toISOString().replace(/[-:.]/g, ""));
    // A work note's age is its mtime, so a copy without timestamps would restore expired notes as live.
    // Dereferenced, because a copied symlink would still point at the notes the audit is about to change.
    const options = { recursive: true, preserveTimestamps: true, dereference: true };
    cpSync(source, join(created, "memory"), options);
    const work = join(dirname(source), "work");
    if (existsSync(work)) {
        cpSync(work, join(created, "work"), options);
    }

    return created;
}

function createUnique(parent: string, stamp: string): string {
    for (let attempt = 1; ; attempt++) {
        const path = join(parent, attempt === 1 ? stamp : `${stamp}-${attempt}`);
        try {
            mkdirSync(path);

            return path;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
                throw error;
            }
        }
    }
}

/** Stdout of a git command run in `dir`, or undefined when `dir` is not inside a git repository. */
function git(dir: string, args: readonly string[]): string | undefined {
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
        return undefined;
    }
    const result = spawnSync("git", ["-C", dir, ...args], {
        encoding: "utf8",
        // The "not a git repository" test below reads git's message, so it must not be translated.
        env: { ...process.env, LC_ALL: "C" },
        maxBuffer: 256 * 1024 * 1024,
    });
    if (result.error !== undefined) {
        throw result.error;
    }
    if (result.status === 0) {
        return result.stdout;
    }
    if (result.stderr.includes("not a git repository")) {
        return undefined;
    }

    throw new Error(`git ${args[0]} failed in ${dir}: ${result.stderr.trim()}`);
}

function collectAudit(memoryDir: string, projectDir: string, now: Date): Audit {
    const notes = readNotes(memoryDir);
    const indexes = readIndexes(memoryDir);
    const opened = countOpened(dirname(memoryDir), now);
    const orphans = new Set(findOrphans(notes, indexes).map((note) => note.file));
    const duplicates = findDuplicates(notes);
    const exists = pathChecker(projectDir);

    const signals = new Map(notes.map((note): [string, string[]] => {
        const preference = PREFERENCE_TYPES.has(note.type);
        const age = ageInDays(note.modifiedMs, now);
        const found: string[] = [];
        if (orphans.has(note.file)) {
            found.push("orphan");
        }
        found.push(...(duplicates.get(note.file) ?? []).map((other) => `dup:${other}`));
        if (!preference) {
            found.push(...namedPaths(note.body).filter((path) => !exists(path)).map((path) => `gone:${path}`));
        }
        const open = note.type === "project" && OPEN_WORD.test(note.body);
        if (note.type === "project" && age > STALE_DONE_DAYS && !open && FINISHED_WORD.test(note.body)) {
            found.push("done");
        }
        if (open) {
            found.push("open");
        }
        if (!preference && age > COLD_DAYS && !opened.has(note.file)) {
            found.push("cold");
        }
        // A long note costs tokens only when a session opens it; trimming an unread one never pays back.
        if (opened.has(note.file) && isLong(note.content)) {
            found.push("long");
        }

        return [note.file, found];
    }));

    return { notes, indexes, signals, opened };
}

function ageInDays(modifiedMs: number, now: Date): number {
    return Math.floor((now.getTime() - modifiedMs) / DAY_MS);
}

function isLong(content: string): boolean {
    return content.replace(/\n$/, "").split("\n").length > LONG_LINES || Buffer.byteLength(content) > LONG_BYTES;
}

/** Names of the `*.md` files directly in `dir`, sorted; a missing directory holds none. */
function markdownFiles(dir: string): string[] {
    if (!existsSync(dir)) {
        return [];
    }

    return readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
        .map((entry) => entry.name)
        .sort();
}

function isIndexFile(file: string): boolean {
    return file === INDEX_FILE || file.startsWith("_index-");
}

function readIndexes(memoryDir: string): Map<string, string> {
    return new Map(
        markdownFiles(memoryDir)
            .filter(isIndexFile)
            .map((file) => [file, readFileSync(join(memoryDir, file), "utf8")]),
    );
}

function readNotes(memoryDir: string): Note[] {
    return markdownFiles(memoryDir)
        .filter((file) => !isIndexFile(file))
        .map((file) => readNote(join(memoryDir, file)));
}

function readNote(path: string): Note {
    const file = basename(path);
    const content = readFileSync(path, "utf8");
    const split = splitFrontmatter(content);
    const fields = frontmatterFields(split?.frontmatter ?? "");
    const modified = Date.parse(fields.get("modified") ?? "");

    return {
        file,
        name: fields.get("name") || file.slice(0, -".md".length),
        description: fields.get("description") ?? "",
        type: fields.get("type") || "unknown",
        body: split?.body ?? content,
        content,
        sha: createHash("sha256").update(content).digest("hex"),
        modifiedMs: Number.isNaN(modified) ? statSync(path).mtimeMs : modified,
    };
}

/** `name`, `description`, `type` and `modified`, read at the top level or else under `metadata:`. */
function frontmatterFields(frontmatter: string): Map<string, string> {
    const top = new Map<string, string>();
    const nested = new Map<string, string>();
    let inMetadata = false;
    for (const line of frontmatter.split(/\r?\n/)) {
        if (/^\S/.test(line)) {
            inMetadata = /^metadata:\s*$/.test(line);
        }
        const match = /^(\s*)(name|description|type|modified):\s*(.*)$/.exec(line);
        if (match === null) {
            continue;
        }
        const [, indent = "", key = "", value = ""] = match;
        if (indent === "") {
            top.set(key, unquote(value));
        } else if (inMetadata) {
            nested.set(key, unquote(value));
        }
    }

    return new Map([...nested, ...top]);
}

function unquote(value: string): string {
    const text = value.trim();
    if (text.length > 1 && text.startsWith("\"") && text.endsWith("\"")) {
        return text.slice(1, -1).replace(/\\(["\\])/g, "$1");
    }
    if (text.length > 1 && text.startsWith("'") && text.endsWith("'")) {
        return text.slice(1, -1).replace(/''/g, "'");
    }

    return text;
}

/** The distinct local `.md` files linked from `text`; web links are not memory pointers. */
function linkTargets(text: string): string[] {
    const targets = [...text.matchAll(MARKDOWN_LINK)]
        .map((match) => ((match[1] ?? match[2]) as string).replace(/^\.\//, ""))
        .filter((target) => !target.includes("://"));

    return [...new Set(targets)];
}

function expandHome(path: string): string {
    return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

function targetExists(memoryDir: string, target: string): boolean {
    return existsSync(resolve(memoryDir, expandHome(target)));
}

/** The notes no chain of links from an index reaches; a note may itself list others, as a frozen topic's hub does. */
function findOrphans(notes: readonly Note[], indexes: ReadonlyMap<string, string>): Note[] {
    const unreached = new Map(notes.map((note) => [note.file, note]));
    const queue = [...indexes.values()].flatMap(linkTargets);
    for (let target = queue.shift(); target !== undefined; target = queue.shift()) {
        const note = unreached.get(target);
        if (note !== undefined) {
            unreached.delete(target);
            queue.push(...linkTargets(note.body));
        }
    }

    return [...unreached.values()];
}

function deadPointers(memoryDir: string, indexes: ReadonlyMap<string, string>): string[] {
    return [...indexes].flatMap(([index, content]) =>
        linkTargets(content)
            .filter((target) => !targetExists(memoryDir, target))
            .map((target) => `${index} -> ${target}`));
}

/** The distinct backticked tokens in `body` that read as a file path, any `:line` suffix removed. */
function namedPaths(body: string): string[] {
    const paths = [...body.matchAll(BACKTICKED)]
        .map((match) => (match[1] as string).replace(LINE_SUFFIX, ""))
        .filter((token) => token.includes("/") && !NOT_A_PATH.test(token))
        .filter((token) => FILE_EXTENSION.test(token.slice(token.lastIndexOf("/") + 1)));

    return [...new Set(paths)];
}

/**
 * False only for a path known to be dead. A relative one is dead when this repository deleted it and holds
 * no such file now: on four real projects 6 of 120 paths missing from the repository were such files, and
 * the rest named another repository, a device or a dependency. A path may be the tail of a tracked one,
 * since notes often name a file from inside its package. An absolute one outside the home and project
 * directories may be on a server, so it counts as existing.
 */
function pathChecker(projectDir: string): (path: string) => boolean {
    const tracked = pathTails(git(projectDir, ["ls-files", "-z", "--full-name", "--", ":/"]));
    // --all, because a plain log fails in a repository without commits.
    const deleted = pathTails(git(
        projectDir,
        ["log", "--all", "--diff-filter=D", "--no-renames", "--name-only", "--format=", "-z"],
    ));

    return (path) => {
        const expanded = expandHome(path);
        if (isAbsolute(expanded)) {
            const local = isInside(homedir(), expanded) || isInside(projectDir, expanded);

            return !local || existsSync(expanded);
        }

        const relativePath = path.replace(/^\.\//, "");

        return !deleted.has(relativePath) || tracked.has(relativePath) || existsSync(join(projectDir, path));
    };
}

/** Every NUL-separated path in git's output, whole and as each of its tails; none outside a repository. */
function pathTails(output: string | undefined): Set<string> {
    const tails = new Set<string>();
    for (const file of (output ?? "").split("\0").filter((entry) => entry !== "")) {
        const parts = file.split("/");
        for (let start = 0; start < parts.length; start++) {
            tails.add(parts.slice(start).join("/"));
        }
    }

    return tails;
}

/**
 * For each note that is the older side of a near-duplicate pair, the newer sides. Similarity is the cosine
 * of TF-IDF vectors (log-scaled term counts, IDF over this project's notes).
 */
function findDuplicates(notes: readonly Note[]): Map<string, string[]> {
    const counts = notes.map((note) => {
        const terms = new Map<string, number>();
        for (const [word] of `${note.name} ${note.description} ${note.body}`.toLowerCase().matchAll(WORD)) {
            terms.set(word, (terms.get(word) ?? 0) + 1);
        }

        return terms;
    });
    const documentFrequency = new Map<string, number>();
    for (const terms of counts) {
        for (const term of terms.keys()) {
            documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
        }
    }
    const vectors = counts.map((terms) => {
        const weights = new Map<string, number>();
        for (const [term, count] of terms) {
            const idf = Math.log(notes.length / (documentFrequency.get(term) ?? 1));
            weights.set(term, (1 + Math.log(count)) * idf);
        }
        const length = Math.hypot(...weights.values());

        return { weights, length };
    });

    const duplicates = new Map<string, string[]>();
    for (let first = 0; first < notes.length; first++) {
        for (let second = first + 1; second < notes.length; second++) {
            if (cosine(vectors[first]!, vectors[second]!) < DUP_THRESHOLD) {
                continue;
            }
            const a = notes[first]!;
            const b = notes[second]!;
            const [older, newer] = a.modifiedMs <= b.modifiedMs ? [a, b] : [b, a];
            duplicates.set(older.file, [...(duplicates.get(older.file) ?? []), newer.file]);
        }
    }

    return duplicates;
}

interface Vector {
    readonly weights: ReadonlyMap<string, number>;
    readonly length: number;
}

function cosine(a: Vector, b: Vector): number {
    if (a.length === 0 || b.length === 0) {
        return 0;
    }
    const [small, large] = a.weights.size <= b.weights.size ? [a, b] : [b, a];
    let dot = 0;
    for (const [term, weight] of small.weights) {
        dot += weight * (large.weights.get(term) ?? 0);
    }

    return dot / (a.length * b.length);
}

/**
 * How many tool calls of the last 30 days named each note, over this project's transcripts and those of
 * its Claude worktrees. A resumed session repeats earlier calls under the same id, so ids count once.
 */
function countOpened(dataDir: string, now: Date): Map<string, number> {
    const since = now.getTime() - OPENED_WINDOW_DAYS * DAY_MS;
    const opened = new Map<string, number>();
    const seen = new Set<string>();
    const worktreePrefix = `${basename(dataDir)}--claude-worktrees-`;
    const siblings = existsSync(dirname(dataDir)) ? readdirSync(dirname(dataDir)) : [];
    const roots = [
        dataDir,
        ...siblings.filter((name) => name.startsWith(worktreePrefix)).map((name) => join(dirname(dataDir), name)),
    ];

    for (const root of roots) {
        if (!existsSync(root)) {
            continue;
        }
        for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
            const path = join(entry.parentPath, entry.name);
            if (!entry.isFile() || !entry.name.endsWith(".jsonl")) {
                continue;
            }
            // A running session can remove a transcript between the listing and here.
            if ((statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) < since) {
                continue;
            }
            countTranscript(path, seen, opened);
        }
    }

    return opened;
}

/** Decodes and parses only the lines that hold `/memory/`: transcripts run to gigabytes. */
function countTranscript(path: string, seen: Set<string>, opened: Map<string, number>): void {
    const data = readFileSync(path);
    let at = data.indexOf("/memory/");
    while (at !== -1) {
        const start = data.lastIndexOf("\n", at) + 1;
        const newline = data.indexOf("\n", at);
        const end = newline === -1 ? data.length : newline;
        const line = data.toString("utf8", start, end);
        if (line.includes("\"tool_use\"")) {
            for (const call of toolCalls(line)) {
                countCall(call, seen, opened);
            }
        }
        at = data.indexOf("/memory/", end);
    }
}

/** The content blocks of one transcript line; a malformed line, such as a half-written last one, has none. */
function toolCalls(line: string): unknown[] {
    let parsed: unknown;
    try {
        parsed = JSON.parse(line);
    } catch (error) {
        if (!(error instanceof SyntaxError)) {
            throw error;
        }

        return [];
    }
    const content = isRecord(parsed) && isRecord(parsed["message"]) ? parsed["message"]["content"] : undefined;

    return Array.isArray(content) ? content : [];
}

function countCall(block: unknown, seen: Set<string>, opened: Map<string, number>): void {
    if (!isRecord(block) || block["type"] !== "tool_use" || !isRecord(block["input"])) {
        return;
    }
    const target = block["name"] === "Read"
        ? block["input"]["file_path"]
        : block["name"] === "Bash" ? block["input"]["command"] : undefined;
    const id = block["id"];
    if (typeof target !== "string" || typeof id !== "string" || seen.has(id)) {
        return;
    }
    seen.add(id);
    for (const file of new Set([...target.matchAll(OPENED_NOTE)].map((match) => match[1] as string))) {
        opened.set(file, (opened.get(file) ?? 0) + 1);
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The last mark, or undefined when there is none or the file does not have the current shape. */
function readState(memoryDir: string): AuditState | undefined {
    const text = readTextIfPresent(join(dirname(memoryDir), STATE_FILE));
    if (text === undefined) {
        return undefined;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        if (!(error instanceof SyntaxError)) {
            throw error;
        }

        return undefined;
    }

    return isAuditState(parsed) ? parsed : undefined;
}

function isAuditState(value: unknown): value is AuditState {
    return isRecord(value)
        && typeof value["audited_at"] === "string"
        && isRecord(value["notes"])
        && Object.values(value["notes"]).every((note) =>
            isRecord(note) && typeof note["sha"] === "string" && Array.isArray(note["signals"]));
}

function expiredWorkNotes(workDir: string, now: Date): WorkNote[] {
    return markdownFiles(workDir).flatMap((file): WorkNote[] => {
        const path = join(workDir, file);
        const { mtimeMs } = statSync(path);
        if (now.getTime() - mtimeMs <= WORK_EXPIRY_DAYS * DAY_MS) {
            return [];
        }

        return [{ file, ageDays: ageInDays(mtimeMs, now), description: readNote(path).description }];
    });
}

function formatSignals(signals: readonly string[]): string {
    const gone = signals.filter((signal) => signal.startsWith("gone:"));
    const hidden = new Set(gone.slice(GONE_SHOWN));
    const shown = signals.filter((signal) => !hidden.has(signal));
    if (hidden.size > 0) {
        shown.splice(shown.indexOf(gone[GONE_SHOWN - 1]!) + 1, 0, `+${hidden.size}`);
    }

    return shown.join(" ");
}

function cut(description: string): string {
    return Array.from(description).slice(0, DESCRIPTION_CHARS).join("");
}

function appendLines(content: string, lines: readonly string[]): string {
    const base = content === "" || content.endsWith("\n") ? content : `${content}\n`;

    return `${base}${lines.join("\n")}\n`;
}

function fitsIndexLimits(content: string): boolean {
    return content.replace(/\n$/, "").split("\n").length <= INDEX_MAX_LINES
        && Buffer.byteLength(content) <= INDEX_MAX_BYTES;
}
