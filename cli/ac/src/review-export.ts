import {
    copyFileSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmdirSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { basename, dirname, join, posix, relative, resolve, sep } from "node:path";
import { isRefusedPath, ITEM_STATUSES, kindForPath, ReviewError } from "./review-model.ts";
import type { Artifact, Hub, Item, ItemStatus } from "./review-model.ts";
import { isErrno } from "./review-store.ts";
import type { ReviewStore } from "./review-store.ts";
import { REVIEW_UI_ASSETS } from "./review-ui.ts";

/** The file whose presence marks a folder as an earlier export, so a re-export may empty it. */
export const EXPORT_MARKER = ".ac-review-export";

/** A reference the export left out: `from` is the referencing file (or `item <id>`), `ref` the reference as written. */
export interface SkippedReference {
    from: string;
    ref: string;
    reason: string;
}

/** What one export wrote: `files` counts the copied project files, `bytes` is everything written under `out`. */
export interface ExportReport {
    items: number;
    decisions: number;
    files: number;
    bytes: number;
    skipped: SkippedReference[];
}

/** The UI assets the export writes, as output path to REVIEW_UI_ASSETS key; the `/review` page stays out. */
const UI_FILES: ReadonlyArray<readonly [string, string]> = [
    [
        "index.html",
        "/",
    ],
    [
        "ui/common.js",
        "/ui/common.js",
    ],
    [
        "ui/app.css",
        "/ui/app.css",
    ],
];

const HTML_ATTRIBUTE = /(?<![\w-])(?:src|href|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;
const HTML_SRCSET = /(?<![\w-])srcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const HTML_STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
const HTML_STYLE_ATTRIBUTE = /(?<![\w-])style\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi;
const CSS_IMPORT = /@import\s+(?:"([^"]*)"|'([^']*)')/gi;
const MARKDOWN_IMAGE = /!\[[^\]]*\]\(\s*(?:<([^>]*)>|([^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
const MARKDOWN_IMG_TAG = /<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

interface Collection {
    readonly realRoot: string;
    readonly realOut: string;
    /** Project-relative `/` path to the real file it is copied from. */
    readonly files: Map<string, string>;
    readonly skipped: SkippedReference[];
}

/**
 * Writes a read-only static copy of the review hub to `out`: the hub page and its UI, a `data.js`
 * setting `window.REVIEW_STATIC`, and under `files/` every project file the kept items, the decisions
 * and their options reference. `statuses` defaults to every status except `archived`. A reference that
 * leaves the project, points into `.git`, `.ac` (outside `.ac/design`) or a `.env*` file, lands inside
 * `out`, or names no file is reported as skipped.
 * `out` is created when missing, reused when empty, emptied first when it holds an earlier export,
 * and otherwise refused with ReviewError unless `force` (which writes over, deletes nothing and leaves
 * the folder unmarked, so a later export into it needs `force` again).
 */
export function exportReview(
    store: ReviewStore,
    out: string,
    opts: { statuses?: ItemStatus[]; force?: boolean },
): ExportReport {
    // 1. Pin the real locations first, so every later containment check compares resolved paths.
    const hub = store.read();
    const realRoot = realpathSync(store.root);
    const realOut = realTarget(resolve(out));
    assertOutLocation(realRoot, realOut, out);

    // 2. Filter the hub and gather every referenced file before the output folder is touched.
    const shown = filterHub(hub, opts.statuses ?? ITEM_STATUSES.filter((status) => status !== "archived"));
    const collection: Collection = {
        realRoot,
        realOut,
        files: new Map(),
        skipped: [],
    };
    const texts: Record<string, string> = {};
    for (const item of shown.items) {
        collectItem(collection, item, texts);
    }
    for (const decision of shown.decisions) {
        collectArtifact(collection, `decision ${decision.id}`, decision, texts);
        for (const option of decision.options) {
            collectArtifact(collection, `decision ${decision.id} option ${option.label}`, option, texts);
        }
    }
    const exportedAt = store.timestamp();
    const data = JSON.stringify({ hub: shown, root: basename(realRoot), exportedAt, texts })
        .replace(/<\/script/gi, "<\\/script")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029");

    // 3. Only now decide what may happen to the folder; a refusal leaves it as it was.
    const { mark } = prepareOut(realOut, out, opts.force === true);

    // 4. Write the pages, the data, the copies, and the marker last so an interrupted run marks nothing.
    //    The marker lists every path written, so the next export removes exactly those and nothing a
    //    user added beside them (a CNAME, a .git for a Pages branch).
    let bytes = 0;
    const written: string[] = [];
    const write = (path: string, content: string): void => {
        mkdirSync(dirname(join(realOut, path)), { recursive: true });
        writeFileSync(join(realOut, path), content, "utf8");
        bytes += Buffer.byteLength(content);
        written.push(path);
    };
    for (const [path, key] of UI_FILES) {
        write(path, uiAsset(key));
    }
    write("data.js", `window.REVIEW_STATIC = ${data};\n`);
    write(".nojekyll", "");
    for (const [path, real] of collection.files) {
        const target = join(realOut, "files", ...path.split("/"));
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(real, target);
        bytes += statSync(target).size;
        written.push(`files/${path}`);
    }
    if (mark) {
        write(EXPORT_MARKER, [exportedAt, ...written].join("\n") + "\n");
    }
    return {
        items: shown.items.length,
        decisions: shown.decisions.length,
        files: collection.files.size,
        bytes,
        skipped: collection.skipped,
    };
}

/** Keeps the items in `statuses`, every decision, and the groups still holding an item or a decision. */
function filterHub(hub: Hub, statuses: readonly ItemStatus[]): Hub {
    const items = hub.items.filter((item) => statuses.includes(item.status));
    const used = new Set([...items, ...hub.decisions].map((entry) => entry.group));
    return {
        ...hub,
        groups: hub.groups.filter((group) => used.has(group.id)),
        items,
    };
}

function collectItem(collection: Collection, item: Item, texts: Record<string, string>): void {
    const from = `item ${item.id}`;
    collectArtifact(collection, from, item, texts);
    for (const version of item.versions ?? []) {
        const kind = kindForPath(version.src) ?? item.kind;
        collectArtifact(collection, `${from} version ${version.label}`, { kind, src: version.src }, texts);
    }
}

/** Copies an artifact's still and file, plus what an html or markdown file references in turn. */
function collectArtifact(
    collection: Collection,
    from: string,
    artifact: Artifact,
    texts: Record<string, string>,
): void {
    if (artifact.still !== undefined) {
        include(collection, from, artifact.still, artifact.still);
    }
    const { src, kind } = artifact;
    if (src === undefined || kind === undefined) {
        return;
    }
    const real = include(collection, from, src, src);
    if (real === undefined) {
        return;
    }
    switch (kind) {
        case "html":
            collectHtml(collection, src, readFileSync(real, "utf8"));
            return;
        case "markdown": {
            const content = readFileSync(real, "utf8");
            texts[src] = content;
            for (const ref of matches(content, MARKDOWN_IMAGE, MARKDOWN_IMG_TAG)) {
                includeReference(collection, src, ref);
            }
            return;
        }
        case "text":
            texts[src] = readFileSync(real, "utf8");
            return;
        case "image":
        case "video":
        case "audio":
        case "pdf":
            return;
    }
}

/** Copies an html file's relative references, and for each referenced stylesheet its own references. */
function collectHtml(collection: Collection, from: string, html: string): void {
    const refs = [
        ...matches(html, HTML_ATTRIBUTE),
        ...matches(html, HTML_SRCSET).flatMap(srcsetUrls),
        ...matches(html, HTML_STYLE_BLOCK, HTML_STYLE_ATTRIBUTE).flatMap(cssReferences),
    ];
    for (const ref of refs) {
        const resolved = includeReference(collection, from, ref);
        if (resolved !== undefined && resolved.path.toLowerCase().endsWith(".css")) {
            for (const cssRef of cssReferences(readFileSync(resolved.real, "utf8"))) {
                includeReference(collection, resolved.path, cssRef);
            }
        }
    }
}

function cssReferences(css: string): string[] {
    return matches(css, CSS_URL, CSS_IMPORT);
}

/** The URL of each `url [descriptor]` candidate in a srcset. */
function srcsetUrls(srcset: string): string[] {
    return srcset
        .split(",")
        .map((candidate) => candidate.trim().split(/\s+/)[0] ?? "")
        .filter((url) => url !== "");
}

/** The first non-empty capture group of every match of every pattern. */
function matches(text: string, ...patterns: RegExp[]): string[] {
    return patterns.flatMap((pattern) => [...text.matchAll(pattern)]
        .map((match) => match.slice(1).find((group) => group !== undefined) ?? "")
        .filter((value) => value.trim() !== ""));
}

/**
 * Resolves a reference written in `from` against its directory and includes the file. Absolute URLs,
 * scheme URLs and fragment-only references are not files of the project and are ignored silently.
 */
function includeReference(
    collection: Collection,
    from: string,
    ref: string,
): { path: string; real: string } | undefined {
    const trimmed = ref.trim();
    if (SCHEME.test(trimmed) || trimmed.startsWith("/") || trimmed.startsWith("#")) {
        return undefined;
    }
    const bare = trimmed.replace(/[?#].*$/s, "");
    if (bare === "") {
        return undefined;
    }
    let decoded: string;
    try {
        decoded = decodeURIComponent(bare);
    } catch (error) {
        if (error instanceof URIError) {
            collection.skipped.push({ from, ref, reason: "malformed percent-encoding" });
            return undefined;
        }
        throw error;
    }
    const path = posix.normalize(posix.join(posix.dirname(from), decoded)).replace(/\/+$/, "");
    const real = include(collection, from, ref, path);
    return real === undefined ? undefined : { path, real };
}

/**
 * Adds the project-relative `path` to the copy set and returns its real path, or records why it is
 * skipped: the logical path and the symlink-resolved one must both stay inside the root and off
 * `.git`, `.ac` and `.env*`, and the file must not sit inside the export itself.
 */
function include(collection: Collection, from: string, ref: string, path: string): string | undefined {
    const skip = (reason: string): undefined => {
        collection.skipped.push({ from, ref, reason });
        return undefined;
    };
    const known = collection.files.get(path);
    if (known !== undefined) {
        return known;
    }
    const segments = path.split("/");
    if (segments[0] === "..") {
        return skip("outside the project");
    }
    if (path === "" || path === ".") {
        return skip("not a file");
    }
    if (isRefusedPath(segments)) {
        return skip("refused path");
    }
    let real: string;
    try {
        real = realpathSync(join(collection.realRoot, ...segments));
    } catch (error) {
        if (isErrno(error, "ENOENT") || isErrno(error, "ENOTDIR")) {
            return skip("missing");
        }
        throw error;
    }
    if (!real.startsWith(collection.realRoot + sep)) {
        return skip("outside the project");
    }
    if (isRefusedPath(relative(collection.realRoot, real).split(sep))) {
        return skip("refused path");
    }
    if (real === collection.realOut || real.startsWith(collection.realOut + sep)) {
        return skip("inside the export");
    }
    if (!statSync(real).isFile()) {
        return skip("not a file");
    }
    collection.files.set(path, real);
    return real;
}


/** The real path of `path`, resolving its deepest existing ancestor when the path itself does not exist yet. */
function realTarget(path: string): string {
    const missing: string[] = [];
    let current = path;
    for (;;) {
        try {
            return join(realpathSync(current), ...missing);
        } catch (error) {
            if (!isErrno(error, "ENOENT")) {
                throw error;
            }
        }
        missing.unshift(basename(current));
        current = dirname(current);
    }
}

/** Refuses an `out` that is or contains the project root (a re-export would empty it) or sits in `.ac/review/`. */
function assertOutLocation(realRoot: string, realOut: string, out: string): void {
    if (realRoot === realOut || realRoot.startsWith(realOut + sep)) {
        throw new ReviewError(`${out} is the project root or contains it; export into a folder of its own`);
    }
    const reviewDir = join(realRoot, ".ac", "review");
    if (realOut === reviewDir || realOut.startsWith(reviewDir + sep)) {
        throw new ReviewError(`${out} is inside ${reviewDir}; export somewhere else`);
    }
}

/**
 * Creates, reuses, empties (an earlier export only) or refuses the output folder, and says whether the
 * export may mark it. A forced write into a folder holding other files is never marked, because the
 * marker is what lets the next export empty the folder.
 */
function prepareOut(realOut: string, out: string, force: boolean): { mark: boolean } {
    const stat = statSync(realOut, { throwIfNoEntry: false });
    if (stat === undefined) {
        mkdirSync(realOut, { recursive: true });
        return { mark: true };
    }
    if (!stat.isDirectory()) {
        throw new ReviewError(`${out} is not a folder`);
    }
    const entries = readdirSync(realOut);
    if (entries.length === 0) {
        return { mark: true };
    }
    if (entries.includes(EXPORT_MARKER)) {
        removeEarlierExport(realOut);
        return { mark: true };
    }
    if (!force) {
        throw new ReviewError(`${out} is not empty and holds no earlier export; pass --force to write into it`);
    }
    return { mark: false };
}

/**
 * Deletes the files the marker lists (its first line is the export time) and then the folders they
 * leave empty. A listed path that would resolve outside `realOut` is ignored: the marker is a file
 * anyone can edit.
 */
function removeEarlierExport(realOut: string): void {
    const listed = readFileSync(join(realOut, EXPORT_MARKER), "utf8")
        .split("\n")
        .slice(1)
        .filter((line) => line !== "");
    const inside = (path: string): boolean => path.startsWith(realOut + sep);
    for (const path of [...listed, EXPORT_MARKER]) {
        const target = resolve(realOut, path);
        if (inside(target) && statSync(target, { throwIfNoEntry: false })?.isFile() === true) {
            rmSync(target);
        }
    }
    for (const path of listed) {
        for (let folder = dirname(resolve(realOut, path)); inside(folder); folder = dirname(folder)) {
            // A sibling listed earlier may have emptied and removed this folder already.
            if (statSync(folder, { throwIfNoEntry: false }) === undefined) {
                continue;
            }
            if (readdirSync(folder).length > 0) {
                break;
            }
            rmdirSync(folder);
        }
    }
}

function uiAsset(key: string): string {
    const asset = REVIEW_UI_ASSETS.get(key);
    if (asset === undefined) {
        throw new Error(`review UI asset ${key} is not bundled`);
    }
    return asset.body;
}
