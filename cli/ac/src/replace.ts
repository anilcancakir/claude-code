import { accessSync, constants, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Command } from "commander";

const HEADER_PREFIX = "=== ";
const FENCE_PREFIX = "```";
const SEARCH = "<<<<<<< SEARCH";
const DIVIDER = "=======";
const REPLACE = ">>>>>>> REPLACE";
const REPLACE_ALL = ">>>>>>> REPLACE ALL";
/** File lines, or line numbers, a miss prints at most, so a long SEARCH cannot flood the caller. */
const HINT_LINES = 5;
/** Characters of file text a miss prints at most; a longer excerpt is left out, since a cut line cannot be copied. */
const HINT_CHARS = 2_000;
/** Characters printed of the text kept on each side of a replaced part of a line. */
const KEPT_CHARS = 60;
const BOM = "﻿";

const REPLACE_HELP = `Aider-style blocks on stdin, through a quoted heredoc so the shell expands nothing:

  ac-replace <<'EOF'
  lib/a.dart
  <<<<<<< SEARCH
    one();
  =======
    two();
  >>>>>>> REPLACE
  EOF

A file path line (relative to the working directory, optionally written "=== <path>") applies to the
blocks after it; code fence lines between blocks are ignored. SEARCH is text copied exactly from the
file, indentation included, and must match exactly once: whole lines, or else a part of a line, whose
rest is then kept and printed. End a block with ">>>>>>> REPLACE ALL" to replace every occurrence,
whole lines only. An empty REPLACE deletes the text. Blocks run in order, so a later block sees the
earlier ones' result. SEARCH cannot hold a line that is only "=======".

Every block is checked before anything is written: one miss writes no file at all. A refused call with
several blocks keeps its input in a temp file: correct that and run "ac-replace < <file>".
Exit 0 applied, 1 a block did not match (nothing written), 2 bad input.`;

/** One SEARCH/REPLACE block, its texts held as lines without line terminators. */
interface Block {
    readonly path: string;
    /** The input line of its SEARCH marker, counted from 1. */
    readonly line: number;
    readonly search: readonly string[];
    readonly replace: readonly string[];
    readonly all: boolean;
}

/** A file held as lines, so matching is line-aligned and every line keeps its own terminator. */
interface FileBuffer {
    readonly absolute: string;
    readonly bom: string;
    lines: string[];
    /** `"\n"`, `"\r\n"`, or `""` for a last line without one; parallel to `lines`. */
    ends: string[];
}

interface Edit {
    readonly block: Block;
    /** Shared by every block naming the same file, however the path was spelled. */
    readonly file: FileBuffer;
}

type Outcome = { ok: true; report: string } | { ok: false; reason: string };

/** One place where SEARCH is part of a line: its first line index and the text around it that stays. */
interface PartialMatch {
    readonly start: number;
    readonly before: string;
    readonly after: string;
}

export interface ReplaceIo {
    /** One stdout line, without a trailing newline. */
    write(line: string): void;
    /** One stderr line, without a trailing newline. */
    writeError(line: string): void;
}

class InputError extends Error {}

/** Registers `ac replace`, which reads its blocks from stdin; the exit code follows `runReplace`. */
export function registerReplaceCommands(program: Command): void {
    program
        .command("replace")
        .description(
            "Apply exact SEARCH/REPLACE blocks from stdin to files; each SEARCH must match exactly once, "
                + "and a single miss writes nothing.",
        )
        .addHelpText("after", `\n${REPLACE_HELP}`)
        .action(async (): Promise<void> => {
            const io = {
                write: (line: string): void => {
                    process.stdout.write(`${line}\n`);
                },
                writeError: (line: string): void => {
                    process.stderr.write(`${line}\n`);
                },
            };
            const input = process.stdin.isTTY ? "" : await readStdin();
            process.exitCode = runReplace(input, process.cwd(), io);
            if (process.exitCode !== 0) {
                keepRefused(input, process.cwd(), io);
            }
        });
}

/**
 * Saves a refused input of several blocks, so the caller corrects one block instead of writing all of them
 * again. The directory name is the one `ac tmp sweep` deletes after a day. The printed command names `cwd`,
 * because block paths resolve against it and the caller's next shell may start in another checkout.
 */
function keepRefused(input: string, cwd: string, io: ReplaceIo): void {
    if (input.split("\n").filter((line) => line === SEARCH).length < 2) {
        return;
    }
    let kept: string;
    try {
        kept = join(mkdtempSync(join(tmpdir(), "ac-probe.")), "refused.txt");
        writeFileSync(kept, input);
    } catch (error) {
        // The refusal and its exit code are the answer; an unusable temp directory only costs the copy.
        io.writeError(`ac replace: input not kept: ${error instanceof Error ? error.message : String(error)}`);

        return;
    }
    io.writeError(
        `ac replace: input kept in ${kept}; correct it there and run: `
            + `cd ${shellQuote(cwd)} && ac-replace < ${shellQuote(kept)}`,
    );
}

function shellQuote(text: string): string {
    return `'${text.replaceAll("'", "'\\''")}'`;
}

/**
 * Applies every block in `input` to the files it names, resolved against `cwd`. Each block runs against
 * the in-memory result of the blocks before it, and files are written only once every block matched, so
 * a failed call leaves the tree as it was.
 *
 * @returns 0 applied, 1 at least one block did not match, 2 unparseable input or an unusable file; on 1
 *     and 2 nothing is written.
 */
export function runReplace(input: string, cwd: string, io: ReplaceIo): number {
    // 1. Parse and load everything first, so a typo late in the input cannot leave earlier files edited.
    let edits: Edit[];
    try {
        edits = loadFiles(parseBlocks(input), cwd);
    } catch (error) {
        if (!(error instanceof InputError)) {
            throw error;
        }
        io.writeError(`ac replace: ${error.message}`);

        return 2;
    }

    // 2. Apply in memory, collecting every miss so one call reports them all.
    const reports: string[] = [];
    const misses: string[] = [];
    const ordinals = new Map<FileBuffer, number>();
    const changed = new Set<FileBuffer>();
    for (const { block, file } of edits) {
        const ordinal = (ordinals.get(file) ?? 0) + 1;
        ordinals.set(file, ordinal);
        if (changesNothing(block)) {
            reports.push(`${block.path} block ${ordinal} skipped: SEARCH and REPLACE are identical`);
            continue;
        }
        const outcome = applyBlock(file, block);
        if (outcome.ok) {
            changed.add(file);
            reports.push(`${block.path}:${outcome.report}`);
        } else {
            misses.push(`${block.path} block ${ordinal}: ${outcome.reason}`);
        }
    }

    if (misses.length > 0) {
        for (const miss of misses) {
            io.writeError(`ac replace: ${miss}`);
        }
        io.writeError("ac replace: nothing written");

        return 1;
    }

    // 3. Every block matched: write each file once.
    for (const file of changed) {
        writeFileSync(file.absolute, file.bom + file.lines.map((line, index) => line + file.ends[index]).join(""));
    }
    for (const report of reports) {
        io.write(report);
    }

    return 0;
}

function parseBlocks(input: string): Block[] {
    const lines = input.split("\n");
    if (lines.at(-1) === "") {
        lines.pop();
    }

    const blocks: Block[] = [];
    let path: string | undefined;
    // A path line not yet followed by a block: a second one, or the end of input, means a malformed call.
    let pending: { path: string; line: number } | undefined;
    let index = 0;
    while (index < lines.length) {
        const line = lines[index] ?? "";
        if (line.trim() === "" || line.startsWith(FENCE_PREFIX)) {
            index++;
            continue;
        }
        if (line !== SEARCH) {
            if (pending !== undefined) {
                throw new InputError(`line ${pending.line}: ${pending.path} has no SEARCH block after it`);
            }
            path = (line.startsWith(HEADER_PREFIX) ? line.slice(HEADER_PREFIX.length) : line).trim();
            pending = { path, line: index + 1 };
            index++;
            continue;
        }
        if (path === undefined) {
            throw new InputError(`line ${index + 1}: a block needs its file path on a line before it`);
        }

        pending = undefined;
        const block = parseBlock(lines, index, path);
        blocks.push(block.block);
        index = block.next;
    }
    if (pending !== undefined) {
        throw new InputError(`line ${pending.line}: ${pending.path} has no SEARCH block after it`);
    }
    const [first] = blocks;
    if (first === undefined) {
        throw new InputError("no blocks on stdin; run `ac-replace --help` for the format");
    }
    if (blocks.every(changesNothing)) {
        throw new InputError(`line ${first.line}: SEARCH and REPLACE are identical`);
    }

    return blocks;
}

function changesNothing({ search, replace }: Block): boolean {
    return search.join("\n") === replace.join("\n");
}

/** Reads the block whose SEARCH marker is at `start`; `next` is the input line after its closing marker. */
function parseBlock(lines: readonly string[], start: number, path: string): { block: Block; next: number } {
    const at = `line ${start + 1}`;
    const search = collectUntil(lines, start + 1, (line) => line === DIVIDER, at);
    const replace = collectUntil(lines, search.next, (line) => line === REPLACE || line === REPLACE_ALL, at);

    // A lost marker makes one block swallow the next; name it rather than report a confusing miss.
    if (search.lines.some((line) => line === REPLACE || line === REPLACE_ALL)) {
        throw new InputError(`${at}: block has no ${DIVIDER} line before its ${REPLACE}`);
    }
    if (replace.lines.includes(SEARCH)) {
        throw new InputError(`${at}: block is not closed with ${REPLACE} before the next ${SEARCH}`);
    }
    if (search.lines.length === 0) {
        throw new InputError(`${at}: SEARCH is empty; to create a file use the Write tool`);
    }
    if (search.lines.every((line) => line.trim() === "")) {
        throw new InputError(`${at}: SEARCH holds only blank lines; add a neighbouring line to anchor it`);
    }

    return {
        block: {
            path,
            line: start + 1,
            search: search.lines,
            replace: replace.lines,
            all: lines[replace.next - 1] === REPLACE_ALL,
        },
        next: replace.next,
    };
}

/** Collects lines from `start` up to the first one `isEnd` accepts; `next` is the line after that one. */
function collectUntil(
    lines: readonly string[],
    start: number,
    isEnd: (line: string) => boolean,
    at: string,
): { lines: string[]; next: number } {
    const collected: string[] = [];
    for (let index = start; index < lines.length; index++) {
        const line = lines[index] ?? "";
        if (isEnd(line)) {
            return { lines: collected, next: index + 1 };
        }
        collected.push(line);
    }

    throw new InputError(`${at}: block is not closed with ${REPLACE}`);
}

/** Pairs each block with its file's buffer, reading each file once and refusing one it could not write back. */
function loadFiles(blocks: readonly Block[], cwd: string): Edit[] {
    const files = new Map<string, FileBuffer>();
    // ignoreBOM keeps a byte order mark in the text, so toBuffer can see it and write it back.
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

    return blocks.map((block) => {
        const absolute = resolve(cwd, block.path);
        const loaded = files.get(absolute);
        if (loaded !== undefined) {
            return { block, file: loaded };
        }
        if (!statSync(absolute, { throwIfNoEntry: false })?.isFile()) {
            throw new InputError(`${block.path}: no such file; to create one use the Write tool`);
        }
        if (!isWritable(absolute)) {
            throw new InputError(`${block.path}: not writable`);
        }
        let content: string;
        try {
            content = decoder.decode(readFileSync(absolute));
        } catch (error) {
            if (!(error instanceof TypeError)) {
                throw error;
            }
            // Rewriting a lossy decode would replace every invalid byte in the file, not just the hunk.
            throw new InputError(`${block.path}: not valid UTF-8; edit it with the Edit tool`);
        }
        const file = toBuffer(absolute, content);
        files.set(absolute, file);

        return { block, file };
    });
}

function isWritable(path: string): boolean {
    try {
        accessSync(path, constants.W_OK);
    } catch {
        return false;
    }

    return true;
}

function toBuffer(absolute: string, content: string): FileBuffer {
    const bom = content.startsWith(BOM) ? BOM : "";
    const parts = content.slice(bom.length).split(/(\r?\n)/);
    const lines: string[] = [];
    const ends: string[] = [];
    for (let index = 0; index < parts.length; index += 2) {
        const line = parts[index] ?? "";
        const end = parts[index + 1] ?? "";
        // The text after a final newline is not a line of its own.
        if (end === "" && line === "" && index > 0) {
            break;
        }
        lines.push(line);
        ends.push(end);
    }

    return { absolute, bom, lines, ends };
}

function applyBlock(file: FileBuffer, block: Block): Outcome {
    const starts = matchesAt(file.lines, block.search);

    if (starts.length === 0) {
        const partial = onlyPartialMatch(file, block);
        if (partial === undefined) {
            return { ok: false, reason: `SEARCH not found${missHint(file, block)}` };
        }
        const doubt = doubtAbout(file, block, partial);
        if (doubt !== undefined) {
            return {
                ok: false,
                reason: `SEARCH not found; it matches inside ${lineList([partial.start])}, but ${doubt}`
                    + copyAdvice(file, [partial.start], block.search.length),
            };
        }

        return { ok: true, report: applyPartial(file, block, partial) };
    }
    if (starts.length > 1 && !block.all) {
        return {
            ok: false,
            reason: `SEARCH matches ${starts.length} times (lines ${starts.map((start) => start + 1).join(", ")}); `
                + `add lines to make it unique or end the block with ${REPLACE_ALL}`,
        };
    }

    // Replace from the last match backwards so earlier indexes stay valid; ALL takes non-overlapping matches.
    const chosen = block.all ? nonOverlapping(starts, block.search.length) : starts;
    for (const start of [...chosen].reverse()) {
        splice(file, start, block.search.length, block.replace);
    }

    const where = chosen.map((start) => start + 1).join(",");
    if (block.all) {
        return { ok: true, report: `${where} replaced ${chosen.length} occurrences` };
    }
    if (block.replace.length === 0) {
        return { ok: true, report: `${where} deleted ${plural(block.search.length, "line")}` };
    }

    return {
        ok: true,
        report: `${where} replaced ${plural(block.search.length, "line")} with ${block.replace.length}`,
    };
}

/**
 * The one line or run of lines where SEARCH is part of a line. `undefined` when there is none or more than one, and
 * when SEARCH starts or ends on a blank line or lacks the indent that the further lines of REPLACE need.
 */
function onlyPartialMatch(file: FileBuffer, { search, replace, all }: Block): PartialMatch | undefined {
    const [start, ...others] = partialMatchesAt(file.lines, search);
    const first = search[0] ?? "";
    const last = search.at(-1) ?? "";
    if (all || start === undefined || others.length > 0 || first.trim() === "" || last.trim() === "") {
        return undefined;
    }

    const firstLine = file.lines[start] ?? "";
    const lastLine = file.lines[start + search.length - 1] ?? "";
    const from = search.length === 1 ? firstLine.indexOf(first) : firstLine.length - first.length;
    const before = firstLine.slice(0, from);
    const after = lastLine.slice(search.length === 1 ? from + first.length : last.length);
    const lacksIndent = before !== "" && before.trim() === "" && search.length === 1 && replace.length > 1;

    return lacksIndent ? undefined : { start, before, after };
}

/** Why applying the partial match would likely write something the caller did not mean, or `undefined`. */
function doubtAbout(file: FileBuffer, block: Block, { start, before, after }: PartialMatch): string | undefined {
    const { search, replace } = block;
    const first = search[0] ?? "";
    if (search.length === 1 && after.includes(first)) {
        return "it stands there more than once";
    }
    if (cutsWord(before, first) || cutsWord(search.at(-1) ?? "", after)) {
        return "it cuts a word or number there";
    }

    // 1. `foo()` to `await foo()` still finds its SEARCH after it was applied, so a call sent twice would double it.
    const searchText = search.join("\n");
    const replaceText = replace.join("\n");
    const at = replaceText.indexOf(searchText);
    if (
        at !== -1
        && [...file.lines.slice(0, start), before].join("\n").endsWith(replaceText.slice(0, at))
        && [after, ...file.lines.slice(start + search.length)].join("\n")
            .startsWith(replaceText.slice(at + searchText.length))
    ) {
        return "REPLACE already stands there";
    }

    // 2. A REPLACE written as the whole line. Brackets alone do not tell: `f(x)` may well stand before a `)`.
    const isTelling = (text: string): boolean => /[\p{L}\p{N}_;]/u.test(text);
    const firstNew = replace[0] ?? "";
    const doublesIndent = before !== "" && before.trim() === "" && indentOf(firstNew) > indentOf(first);
    const doublesHead = isTelling(before) && firstNew.startsWith(before);
    const doublesTail = isTelling(after) && (replace.at(-1) ?? "").endsWith(after);

    return doublesIndent || doublesHead || doublesTail ? "REPLACE repeats text that would stay around it" : undefined;
}

/** Whether a word, an accented letter or a decimal number runs across the seam of the two texts. */
function cutsWord(left: string, right: string): boolean {
    return (/[\p{L}\p{M}\p{N}_]$/u.test(left) && /^[\p{L}\p{M}\p{N}_]/u.test(right))
        || (/\d$/.test(left) && /^\.\d/.test(right))
        || (/\d\.$/.test(left) && /^\d/.test(right));
}

function indentOf(line: string): number {
    return line.length - line.trimStart().length;
}

/** Swaps the text of a partial match and reports what stays around it, so a leftover is seen at once. */
function applyPartial(file: FileBuffer, block: Block, { start, before, after }: PartialMatch): string {
    const lines = [...block.replace];
    // Nothing but the indent would be left of a deleted line, so it goes with the text.
    if (lines.length > 0 || `${before}${after}`.trim() !== "") {
        lines[0] = `${before}${lines[0] ?? ""}`;
        lines[lines.length - 1] += after;
    }
    splice(file, start, block.search.length, lines);

    const head = before.length > KEPT_CHARS ? `…${before.slice(-KEPT_CHARS)}` : before;
    const tail = after.length > KEPT_CHARS ? `${after.slice(0, KEPT_CHARS)}…` : after;
    const kept = [
        ...(head === "" ? [] : [`"${head}" before it`]),
        ...(tail === "" ? [] : [`"${tail}" after it`]),
    ].join(", ");

    return `${start + 1} replaced part of ${plural(block.search.length, "line")} with ${block.replace.length}; `
        + `kept ${kept}`;
}

/** Line indexes where `search` matches whole lines, overlapping matches included. */
function matchesAt(lines: readonly string[], search: readonly string[]): number[] {
    const starts: number[] = [];
    for (let index = 0; index + search.length <= lines.length; index++) {
        if (search.every((line, offset) => lines[index + offset] === line)) {
            starts.push(index);
        }
    }

    return starts;
}

function nonOverlapping(starts: readonly number[], length: number): number[] {
    const kept: number[] = [];
    for (const start of starts) {
        const previous = kept.at(-1);
        if (previous === undefined || start >= previous + length) {
            kept.push(start);
        }
    }

    return kept;
}

/**
 * Swaps `count` lines at `start` for `replacement`. New lines take the ending of the first replaced line,
 * except the last, which keeps the last replaced line's ending (possibly none, at the end of the file).
 */
function splice(file: FileBuffer, start: number, count: number, replacement: readonly string[]): void {
    const lastEnd = file.ends[start + count - 1] ?? "";
    if (replacement.length === 0) {
        file.lines.splice(start, count);
        file.ends.splice(start, count);
        // Deleting the last lines moves the end of the file up: the new last line takes their ending.
        if (start === file.lines.length && start > 0) {
            file.ends[start - 1] = lastEnd;
        }

        return;
    }

    const end = file.ends[start] || "\n";
    const ends = replacement.map((_line, index) => (index === replacement.length - 1 ? lastEnd : end));
    file.lines.splice(start, count, ...replacement);
    file.ends.splice(start, count, ...ends);
}

/** Explains a miss by the two usual causes: a wrong indent, or a SEARCH holding part of a line. */
function missHint(file: FileBuffer, block: Block): string {
    const trimmed = matchesAt(
        file.lines.map((line) => line.trim()),
        block.search.map((line) => line.trim()),
    );
    if (trimmed.length > 0) {
        return `; ${lineList(trimmed)} ${trimmed.length === 1 ? "matches" : "match"} once whitespace at the line `
            + `ends is ignored${copyAdvice(file, trimmed, block.search.length)}`;
    }

    const partial = partialMatchesAt(file.lines, block.search);
    if (partial.length > 0) {
        const rule = block.all ? `, and SEARCH takes whole lines with ${REPLACE_ALL}` : "";

        return `; it matches inside ${lineList(partial)}${rule}${copyAdvice(file, partial, block.search.length)}`;
    }

    return "";
}

/** Line indexes where `search` starts as plain text, at most once per line. */
function partialMatchesAt(lines: readonly string[], search: readonly string[]): number[] {
    const [first = "", ...rest] = search;
    if (rest.length === 0) {
        return lines.flatMap((line, index) => (line.includes(first) ? [index] : []));
    }
    const last = rest.pop() ?? "";

    return lines.flatMap((line, index) => {
        const matches = line.endsWith(first)
            && rest.every((middle, offset) => lines[index + 1 + offset] === middle)
            && lines[index + 1 + rest.length]?.startsWith(last) === true;

        return matches ? [index] : [];
    });
}

/** `line 4`, or `lines 4, 9 and 3 more` past the hint limit. */
function lineList(starts: readonly number[]): string {
    const shown = starts.slice(0, HINT_LINES).map((start) => start + 1).join(", ");
    const hidden = starts.length - HINT_LINES;

    return `${starts.length === 1 ? "line" : "lines"} ${shown}${hidden > 0 ? ` and ${hidden} more` : ""}`;
}

/**
 * What to copy into SEARCH: the file's own lines when one place matches. Several places get no text, because
 * lines ready to paste would steer the caller to the first one, which may not be the one it means.
 */
function copyAdvice(file: FileBuffer, starts: readonly number[], count: number): string {
    if (starts.length > 1) {
        return "; copy the one you mean in full, with a neighbouring line that makes it unique";
    }

    const start = starts[0] ?? 0;
    const lines = file.lines.slice(start, start + Math.min(count, HINT_LINES));
    const text = lines.join("\n");
    if (text.length > HINT_CHARS) {
        return "; it is too long to print, so copy it from the file";
    }
    const hidden = count - lines.length;

    return `; the file has:\n${text}${hidden > 0 ? `\n(${plural(hidden, "more line")})` : ""}`;
}

function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

async function readStdin(): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
        chunks.push(chunk as Buffer);
    }

    return Buffer.concat(chunks).toString("utf8");
}
