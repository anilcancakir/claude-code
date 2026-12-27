import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buffer } from "node:stream/consumers";
import { TextDecoder } from "node:util";
import { InvalidArgumentError } from "commander";
import type { Command } from "commander";
import { parseHTML } from "linkedom";
import { fetchPublicHop } from "./local-fetch.ts";
import type { LocalFetchDeps } from "./local-fetch.ts";

const MAX_REDIRECTS = 5;
/** Claude Code replaces a Bash result over 30,000 characters with a 2 KB preview. */
const MAX_OUTPUT = 28_000;
/** A reason or a source name is cut here. */
const MAX_ERROR_LINE = 500;
/** Failures past this many characters are only counted, so they cannot use up the output. */
const MAX_ERRORS = Math.floor(MAX_OUTPUT / 3);
/** How far into a document a `<meta>` charset declaration or an XML root element is looked for. */
const PRESCAN_BYTES = 64 * 1024;
const PDF_TIMEOUT_MS = 30_000;
/** Characters of PDF text kept; a book of a thousand pages is about 3 million. */
const PDF_MAX_TEXT = 32 * 1024 * 1024;
/** A space added between two elements: printed as one, but `--find` can also match across it as if absent. */
const GAP = "\u0001";

const SKIPPED = new Set(["script", "style", "noscript", "template", "title", "desc"]);
const BLOCKS = new Set([
    "address", "article", "aside", "blockquote", "body", "br", "caption", "center", "dd", "details", "dialog", "dir",
    "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
    "head", "header", "hgroup", "hr", "html", "legend", "li", "main", "menu", "nav", "ol", "optgroup", "option", "p",
    "pre", "section", "summary", "table", "tbody", "tfoot", "thead", "tr", "ul",
]);

/** Inline elements that a stylesheet often lays out apart, so two of them side by side are not one word. */
const APART = new Set(["a", "button", "label", "small", "span", "strong", "time"]);
/** Highlighters cut code into spans, so inside these the text is kept as it stands. */
const CODE = new Set(["code", "kbd", "pre", "samp"]);

/** Textual media types outside `text/*`, `+json` and `+xml`; any other type is binary. */
const TEXTUAL_APPLICATION = new Set([
    "application/ecmascript",
    "application/javascript",
    "application/json",
    "application/toml",
    "application/x-javascript",
    "application/x-ndjson",
    "application/x-yaml",
    "application/xml",
    "application/yaml",
]);

/** The letters `toLowerCase` and `toUpperCase` cannot pair for Turkish and English at once. */
const TURKISH_I: Readonly<Record<string, string>> = {
    "i": "iIİ",
    "I": "Iiı",
    "İ": "İi",
    "ı": "ıI",
};

const TEXT_HELP = `
  ac-text page.html https://example.com/docs.pdf --find price "per month"
  curl -s https://example.com | ac-text -`;

export interface TextOptions {
    /** Phrases to search for; empty prints the whole text of each source. */
    readonly find: readonly string[];
    /** Characters printed on each side of a hit. */
    readonly context: number;
    /** Hits printed per phrase and source. */
    readonly max: number;
    /** Characters printed per source when `find` is empty. */
    readonly chars: number;
}

export interface TextDeps extends LocalFetchDeps {
    readonly readStdin?: () => Promise<Uint8Array>;
    /** The text of a PDF; `pdftotext` when absent. */
    readonly pdfToText?: (bytes: Uint8Array) => Promise<string>;
}

export interface TextIo {
    /** One stdout chunk, without a trailing newline. */
    write(line: string): void;
    /** One stderr line, without a trailing newline. */
    writeError(line: string): void;
}

/** The raw bytes of one source; `contentType` is null for a file, stdin and a response that names none. */
interface Loaded {
    readonly bytes: Uint8Array;
    readonly contentType: string | null;
}

/** The part of linkedom's nodes this walk reads; this project's tsconfig has no DOM lib. */
interface DomNode {
    readonly nodeType: number;
    readonly localName?: string;
    readonly nodeValue: string | null;
    readonly textContent: string | null;
    readonly childNodes: ArrayLike<DomNode>;
}

/** Registers `ac text`; bad arguments exit 2 with the usage, otherwise the exit code follows `runText`. */
export function registerTextCommands(program: Command): void {
    program
        .command("text")
        .description("Print the visible text of HTML or PDF files, URLs or stdin (-).")
        .argument("<source...>")
        .usage("<file|url|->... [options]")
        .option("--find <words>", "only print hits of these words; more phrases may follow", addPhrase)
        .option("--context <n>", "characters around each hit", parseCount, 200)
        .option("--max <n>", "hits per phrase", parsePositive, 5)
        .option("--chars <n>", "characters per source without --find", parsePositive, 6_000)
        .showHelpAfterError()
        // Commander exits 1 on a usage error, which here means a source failed.
        .exitOverride((error): never => process.exit(error.exitCode === 0 ? 0 : 2))
        .addHelpText("after", TEXT_HELP)
        .action(async (sources: string[], options: Omit<TextOptions, "find"> & { find?: string[] }): Promise<void> => {
            const io = {
                write: (line: string): void => {
                    process.stdout.write(`${line}\n`);
                },
                writeError: (line: string): void => {
                    process.stderr.write(`${line}\n`);
                },
            };
            const named = splitPhrases(sources, options.find ?? [], process.argv, process.cwd());
            process.exitCode = await runText(named.sources, { ...options, find: named.find }, process.cwd(), io);
        });
}

/**
 * Moves the phrases of `--find 'a' 'b'` out of the sources, where the option parser leaves all but the first. A
 * word counts as a phrase only after a --find in `argv`, when it is no URL, no path by its shape and no existing
 * file, and when another source is left; so a mistyped file name still fails as one.
 */
function splitPhrases(
    named: readonly string[],
    find: readonly string[],
    argv: readonly string[],
    cwd: string,
): { sources: readonly string[]; find: readonly string[] } {
    const afterFind = new Set(argv.slice(argv.findIndex((word) => /^--find(?:=|$)/.test(word)) + 1));
    const isSource = (word: string): boolean =>
        word === "-"
        || /^(?:[a-z][a-z0-9+.-]*:\/\/|\.{0,2}\/|~)/i.test(word)
        || /\.(?:html?|xhtml|svg|xml|txt|md|json|pdf)$/i.test(word)
        || !afterFind.has(word)
        || statSync(resolve(cwd, word), { throwIfNoEntry: false })?.isFile() === true;
    const sources = named.filter(isSource);
    if (find.length === 0 || sources.length === 0) {
        return { sources: named, find };
    }

    return { sources, find: [...find, ...named.filter((word) => !isSource(word) && collapse(word) !== "")] };
}

/**
 * Prints the visible text, or the `find` hits, of every source in the order given; URLs are fetched side by
 * side, redirects included, and file paths resolve against `cwd`. stdout and stderr together stay under
 * 28,000 characters.
 *
 * @returns 0, or 1 when at least one source failed; the others are still printed.
 */
export async function runText(
    sources: readonly string[],
    options: TextOptions,
    cwd: string,
    io: TextIo,
    deps: TextDeps = {},
): Promise<number> {
    // 1. Load and render everything side by side; stdin can only be read once, however often it is named.
    let stdin: Promise<Uint8Array> | undefined;
    const readStdin = (): Promise<Uint8Array> => stdin ??= (deps.readStdin ?? readProcessStdin)();
    const settled = await Promise.allSettled(sources.map(async (source): Promise<string> => {
        const text = await toText(await load(source, cwd, readStdin, deps), deps.pdfToText ?? pdfToText);
        const shown = options.find.length > 0 ? findIn(text, options) : capSource(text, options.chars);

        return shown.replaceAll(GAP, " ") || "(no visible text)";
    }));

    // 2. Report failures and collect the rest.
    const blocks: string[] = [];
    let errorLength = 0;
    let unlisted = 0;
    const report = (line: string): void => {
        io.writeError(line);
        errorLength += line.length + 1;
    };
    settled.forEach((result, index) => {
        const source = sources[index] ?? "";
        if (result.status === "fulfilled") {
            blocks.push(sources.length > 1 ? `== ${source}\n${result.value}` : result.value);

            return;
        }
        const line = safeSlice(`ac text: ${source}: ${reasonOf(result.reason)}`, 0, MAX_ERROR_LINE);
        if (unlisted === 0 && errorLength + line.length < MAX_ERRORS) {
            report(line);
        } else {
            unlisted++;
        }
    });
    if (unlisted > 0) {
        report(`ac text: ${unlisted} more ${unlisted === 1 ? "source" : "sources"} failed`);
    }

    // 3. Print what fits beside the failures.
    if (blocks.length > 0) {
        io.write(capOutput(blocks.join("\n"), MAX_OUTPUT - errorLength));
    }

    return settled.some((result) => result.status === "rejected") ? 1 : 0;
}

async function load(
    source: string,
    cwd: string,
    readStdin: () => Promise<Uint8Array>,
    deps: LocalFetchDeps,
): Promise<Loaded> {
    if (source === "-") {
        const bytes = await readStdin();
        if (bytes.length === 0) {
            throw new Error("nothing on stdin");
        }

        return { bytes, contentType: null };
    }
    // Any scheme goes to the fetch checks, which refuse all but http(s).
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
        return await loadUrl(source, deps);
    }

    return { bytes: await readFile(resolve(cwd, source)), contentType: null };
}

/** Follows up to five redirects, every hop through the same checks as the first. */
async function loadUrl(url: string, deps: LocalFetchDeps): Promise<Loaded> {
    let target = url;
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
        const hop = await fetchPublicHop(target, deps);
        if (!hop.redirect) {
            return { bytes: hop.body, contentType: hop.contentType };
        }
        if (hop.location === null) {
            throw new Error(`status ${hop.status} without a Location`);
        }
        target = new URL(hop.location, target).href;
    }

    throw new Error(`more than ${MAX_REDIRECTS} redirects`);
}

async function readProcessStdin(): Promise<Uint8Array> {
    // A terminal would never close the stream, so it counts as empty input.
    return process.stdin.isTTY ? new Uint8Array() : await buffer(process.stdin);
}

/** The visible text of an HTML or PDF source, or the source itself when it is something else. */
async function toText(
    { bytes, contentType }: Loaded,
    readPdf: (bytes: Uint8Array) => Promise<string>,
): Promise<string> {
    const media = contentType?.split(";")[0]?.trim().toLowerCase() || null;
    // By its first bytes too: servers also send a PDF as application/octet-stream.
    if (media === "application/pdf" || Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-") {
        const pdfText = (await readPdf(bytes)).replaceAll("\f", "\n").trimEnd();
        if (pdfText.trim() === "") {
            throw new Error("the PDF has no text layer (scanned pages?)");
        }

        return pdfText;
    }
    if (media !== null && !isTextual(media)) {
        throw new Error(`binary content type ${media}`);
    }
    const text = decode(bytes, contentType);
    if (media === null && text.includes("\0")) {
        throw new Error("binary data, not text");
    }

    // An opening, closing, comment or doctype tag; `a < b` and `<name@host>` are not one.
    const hasTag = /<(?:!doctype|!--|\/?[a-z][a-z0-9-]*(?=[\s/>]))/i.test(text);
    const isHtml = media === null
        ? hasTag && !isJson(text) && !isOtherXml(text)
        : hasTag && (media === "text/html" || media === "application/xhtml+xml" || media === "image/svg+xml");

    return isHtml ? visibleText(text) : text.trimEnd();
}

function pdfToText(bytes: Uint8Array): Promise<string> {
    return new Promise((settle, fail) => {
        const child = execFile(
            "pdftotext",
            ["-enc", "UTF-8", "-", "-"],
            { timeout: PDF_TIMEOUT_MS, maxBuffer: PDF_MAX_TEXT },
            (error, stdout, stderr) => {
                if (error === null) {
                    settle(stdout);
                } else if (error.code === "ENOENT") {
                    fail(new Error("a PDF needs pdftotext (poppler), which is not on the PATH"));
                } else {
                    fail(new Error(`pdftotext failed: ${stderr.trim() || error.message}`));
                }
            },
        );
        // It stops reading a broken PDF early; the exit status above is what reports that.
        child.stdin?.on("error", () => undefined);
        child.stdin?.end(bytes);
    });
}

/** An XML or RSS document that is neither XHTML nor SVG, told by its root element. */
function isOtherXml(text: string): boolean {
    if (!/^\s*<(?:\?xml|rss)/i.test(text)) {
        return false;
    }
    const prolog = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?[^>]*>/gi;
    const root = /<([a-z][\w:.-]*)/i.exec(text.slice(0, PRESCAN_BYTES).replace(prolog, ""))?.[1]?.toLowerCase();

    return root !== "html" && root !== "svg";
}

function isTextual(media: string): boolean {
    return media.startsWith("text/")
        || media.endsWith("+json")
        || media.endsWith("+xml")
        || TEXTUAL_APPLICATION.has(media);
}

function isJson(text: string): boolean {
    if (!/^\s*[[{]/.test(text)) {
        return false;
    }
    try {
        JSON.parse(text);
    } catch (error) {
        if (!(error instanceof SyntaxError)) {
            throw error;
        }

        return false;
    }

    return true;
}

/** Decodes by the content type's charset, else the `<meta>` one, else UTF-8. */
function decode(bytes: Uint8Array, contentType: string | null): string {
    const head = Buffer.from(bytes.subarray(0, PRESCAN_BYTES)).toString("latin1");
    const fromHeader = /charset\s*=\s*["']?([^\s;"']+)/i.exec(contentType ?? "")?.[1];
    const fromMeta = /<meta\s[^>]*?charset\s*=\s*["']?\s*([^\s;"'/>]+)/i.exec(head)?.[1];
    // A meta tag readable as single bytes cannot be telling the truth about UTF-16.
    const decoder = decoderFor(fromHeader)
        ?? decoderFor(fromMeta?.toLowerCase().startsWith("utf-16") === true ? undefined : fromMeta)
        ?? new TextDecoder();

    return decoder.decode(bytes);
}

function decoderFor(label: string | undefined): TextDecoder | null {
    if (label === undefined) {
        return null;
    }
    try {
        return new TextDecoder(label);
    } catch (error) {
        if (!(error instanceof RangeError)) {
            throw error;
        }

        return null;
    }
}

/**
 * One line per text block of the whole document, the title first; a table row is one line with its cells joined
 * by ` | `, a `pre` keeps its lines, an `svg` gives only its `<text>` elements, and neighbouring spans, links
 * and buttons get a `GAP` between letters or digits. Walks with its own stack, so deep nesting cannot overflow
 * the call stack.
 */
function visibleText(html: string): string {
    const lines: string[] = [];
    let parts: string[] = [];
    let title = "";
    // Cells seen so far in each open row; inside a row a block break is only a space.
    const rows: number[] = [];
    let codeDepth = 0;
    let preDepth = 0;
    let svgDepth = 0;
    let svgTextDepth = 0;
    let gapPending = false;

    const flush = (): void => {
        const text = parts.join("");
        const line = preDepth > 0
            // Indentation stays; only the blank lines around the block go.
            ? text.replaceAll("\r\n", "\n").replace(/^(?:[^\S\n]*\n)+/, "").trimEnd()
            : collapse(text);
        // A row of empty cells leaves only its separators.
        if (line.replaceAll("|", "").trim() !== "") {
            lines.push(line);
        }
        parts = [];
    };
    const lineBreak = (): void => {
        if (preDepth > 0) {
            if (parts.at(-1)?.endsWith("\n") === false) {
                parts.push("\n");
            }
        } else if (rows.length > 0) {
            parts.push(" ");
        } else {
            flush();
        }
    };
    const emit = (text: string): void => {
        if (text === "") {
            return;
        }
        if (gapPending && /[\p{L}\p{M}\p{N}]$/u.test(parts.at(-1) ?? "") && /^[\p{L}\p{N}]/u.test(text)) {
            parts.push(GAP);
        }
        gapPending = false;
        parts.push(text);
    };

    const enter = (name: string): void => {
        if (CODE.has(name)) {
            codeDepth++;
        }
        if (name === "svg") {
            svgDepth++;
        }
        if (name === "text" && svgDepth > 0) {
            lineBreak();
            svgTextDepth++;
        }
        // A pre starts on its own lines even inside a table row, where nothing else breaks.
        if (name === "pre") {
            if (preDepth === 0) {
                flush();
            }
            preDepth++;
        }
        if (preDepth > 0 && name === "br") {
            parts.push("\n");

            return;
        }
        if (name === "td" || name === "th") {
            const cells = rows.at(-1);
            if (cells !== undefined) {
                parts.push(cells > 0 ? " | " : " ");
                rows[rows.length - 1] = cells + 1;

                return;
            }
        }
        if (name === "td" || name === "th" || BLOCKS.has(name)) {
            lineBreak();
        }
        if (name === "tr") {
            rows.push(0);
        }
    };
    const leave = (name: string): void => {
        if (CODE.has(name)) {
            codeDepth--;
        }
        if (name === "svg") {
            svgDepth--;
        }
        if (name === "text" && svgDepth > 0) {
            svgTextDepth--;
            lineBreak();
        }
        if (name === "pre") {
            if (preDepth === 1) {
                flush();
            }
            preDepth--;
        }
        if (name === "tr") {
            rows.pop();
        }
        if (name === "td" || name === "th" || BLOCKS.has(name)) {
            lineBreak();
        }
    };

    const document = parseHTML(html).document as unknown as DomNode;
    const nameOf = (node: DomNode | undefined): string => node?.localName?.toLowerCase() ?? "";
    // A comment, or an element that prints nothing where it stands, does not keep two neighbours apart.
    const isUnseen = (node: DomNode | undefined): boolean =>
        node?.nodeType === 8 || nameOf(node) === "svg" || SKIPPED.has(nameOf(node));
    const pending: (DomNode | { readonly end: string } | "gap")[] = [];
    // Not `nextSibling`: linkedom ends the document's chain at the doctype.
    const queueChildren = (parent: DomNode): void => {
        const children = parent.childNodes;
        for (let index = children.length - 1; index >= 0; index--) {
            pending.push(children[index] as DomNode);
            if (codeDepth === 0 && APART.has(nameOf(children[index]))) {
                let before = index - 1;
                while (isUnseen(children[before])) {
                    before--;
                }
                if (APART.has(nameOf(children[before]))) {
                    pending.push("gap");
                }
            }
        }
    };

    queueChildren(document);
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
        if (node === "gap") {
            gapPending = true;
        } else if ("end" in node) {
            leave(node.end);
        } else if (node.nodeType === 3) {
            if (svgDepth === 0 || svgTextDepth > 0) {
                emit(node.nodeValue ?? "");
            }
        } else if (node.nodeType === 1) {
            const name = nameOf(node);
            if (name === "textarea") {
                emit(decodeEntities(node.textContent ?? ""));
            } else if (!SKIPPED.has(name)) {
                enter(name);
                pending.push({ end: name });
                queueChildren(node);
            } else if (name === "title" && title === "" && svgDepth === 0) {
                title = collapse(node.textContent ?? "");
            }
        }
    }
    flush();

    return (title === "" ? lines : [title, ...lines]).join("\n");
}

/** linkedom leaves a textarea's entities as written, but decodes a title's. */
function decodeEntities(raw: string): string {
    const { document } = parseHTML(`<title>${raw.replaceAll("<", "&lt;")}</title>`);

    return (document as unknown as DomNode).childNodes[0]?.textContent ?? raw;
}

function collapse(text: string): string {
    return text.replace(/\s+/g, " ").trim();
}

function capSource(text: string, chars: number): string {
    if (text.length <= chars) {
        return text;
    }
    const shown = safeSlice(text, 0, chars);

    return `${shown}\n[cut: ${formatCount(text.length - shown.length)} characters left; --find <words> shows the `
        + "part you need, --chars <n> shows more]";
}

/** The windows around the hits of every phrase, merged, then what was left out. */
function findIn(text: string, options: TextOptions): string {
    const phrases = options.find.map((words) => ({
        words,
        hits: [...text.matchAll(phrasePattern(words))].map((match) => ({
            start: match.index,
            end: match.index + match[0].length,
        })),
    }));

    const windows: { start: number; end: number }[] = [];
    const wanted = phrases
        .flatMap(({ hits }) => hits.slice(0, options.max))
        .map(({ start, end }) => ({ start: start - options.context, end: end + options.context }))
        .sort((left, right) => left.start - right.start);
    for (const { start, end } of wanted) {
        const previous = windows.at(-1);
        if (previous !== undefined && start <= previous.end) {
            previous.end = Math.max(previous.end, end);
        } else {
            windows.push({ start, end });
        }
    }

    const output = windows.length > 0
        ? [windows.map(({ start, end }) => windowText(text, start, end)).join("\n--\n")]
        : [];
    for (const { words, hits } of phrases) {
        const hidden = hits
            .slice(options.max)
            .filter((hit) => !windows.some((window) => hit.start >= window.start && hit.end <= window.end))
            .length;
        if (hits.length === 0) {
            output.push(`no match: ${words}`);
        } else if (hidden > 0) {
            output.push(`[${hidden} more ${hidden === 1 ? "hit" : "hits"} for "${words}"; --max raises the limit]`);
        }
    }

    return output.join("\n");
}

/** A window of the text as it stands; indentation it starts inside is taken whole. */
function windowText(text: string, start: number, end: number): string {
    let from = Math.max(0, start);
    while (text[from - 1] === " " || text[from - 1] === "\t") {
        from--;
    }
    const slice = safeSlice(text, from, end);
    const lines = slice.replace(/^\s*\n/, "");
    const atLineStart = lines !== slice || from === 0 || text[from - 1] === "\n";

    return (atLineStart ? lines : lines.trimStart()).trimEnd();
}

/**
 * A literal, case-insensitive pattern run on the text itself: a space matches any whitespace run, across lines
 * too, and a `GAP` may stand between any two characters.
 */
function phrasePattern(words: string): RegExp {
    const source = Array.from(collapse(words), (char) => {
        if (char === " ") {
            return `[\\s${GAP}]+`;
        }
        const variants = TURKISH_I[char]
            // `ß` uppercases to two letters, which a character class cannot hold.
            ?? [...new Set([char, char.toLowerCase(), char.toUpperCase()])]
                .filter((variant) => [...variant].length === 1)
                .join("");

        return variants.length > 1 ? `[${variants}]` : char.replace(/[$()*+./?[\\\]^{|}]/, "\\$&");
    });

    return new RegExp(source.join(`${GAP}?`), "gu");
}

function capOutput(text: string, budget: number): string {
    // The trailing newline of the write counts too.
    if (text.length + 1 <= budget) {
        return text;
    }
    const notice = (left: number): string => `\n[output cut at ${formatCount(MAX_OUTPUT)} characters: `
        + `${formatCount(left)} characters left out; pass fewer sources, --find or a lower --chars]`;
    const shown = safeSlice(text, 0, Math.max(0, budget - notice(text.length).length - 1));

    return `${shown}${notice(text.length - shown.length)}`;
}

/** `slice` with both ends clamped and moved off the middle of a surrogate pair. */
function safeSlice(text: string, start: number, end: number): string {
    const splitsPair = (at: number): boolean => at > 0 && (text.codePointAt(at - 1) ?? 0) > 0xffff;
    const from = Math.max(0, start);
    const to = Math.min(text.length, end);

    return text.slice(splitsPair(from) ? from - 1 : from, splitsPair(to) ? to - 1 : to);
}

function formatCount(count: number): string {
    return count.toLocaleString("en-GB");
}

function reasonOf(error: unknown): string {
    if (!(error instanceof Error)) {
        return String(error);
    }
    if (error.name === "AbortError") {
        return "timed out";
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
        return "no such file";
    }
    if (code === "EISDIR") {
        return "is a directory";
    }
    // fetch() hides what went wrong in the cause.
    const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";

    return collapse(`${error.message}${cause}`);
}

function addPhrase(words: string, previous: string[] = []): string[] {
    if (collapse(words) === "") {
        throw new InvalidArgumentError("must not be empty");
    }

    return [...previous, words];
}

function parseCount(value: string): number {
    if (!/^\d+$/.test(value)) {
        throw new InvalidArgumentError("must be a whole number");
    }

    return Number(value);
}

function parsePositive(value: string): number {
    const count = parseCount(value);
    if (count === 0) {
        throw new InvalidArgumentError("must be at least 1");
    }

    return count;
}
