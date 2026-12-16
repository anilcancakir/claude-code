import { readFileSync, statSync } from "node:fs";
import { inflateSync } from "node:zlib";

/** Larger files are not scanned: the bound is a convenience, not worth holding the file in memory. */
const MAX_SCANNED_BYTES = 64 * 1024 * 1024;

const counted = new Map<string, { stamp: string; pages: number | undefined }>();

/**
 * The page count of the PDF at `file`, read again whenever the file changes, so a PDF redrawn in place
 * is never judged by its earlier length. Undefined when the count cannot be read.
 */
export function pdfPages(file: string): number | undefined {
    const stats = statSync(file);
    const stamp = `${stats.mtimeMs}:${stats.size}`;
    const known = counted.get(file);
    if (known?.stamp === stamp) {
        return known.pages;
    }
    const pages = stats.size > MAX_SCANNED_BYTES ? undefined : pdfPageCount(readFileSync(file));
    counted.set(file, { stamp, pages });
    return pages;
}

/**
 * Reads how many pages a PDF has from its `/Type /Page` objects, in the file and in its
 * Flate-compressed object streams; a page an incremental update deleted is still counted, so the count
 * may run high. Undefined when no page is found, an object stream cannot be read, or the page tree's `/Count` says
 * more than the objects found (an escaped name or an indirect `/Type` hides a page from the scan).
 */
export function pdfPageCount(bytes: Buffer): number | undefined {
    const text = bytes.toString("latin1");
    const objectStreams = [...text.matchAll(/<<((?:(?!<<|>>)[^])*)>>\s*stream\r?\n/g)]
        .filter((match) => /\/Type\s*\/ObjStm\b/.test(match[1] ?? ""));
    // 1. An object stream whose dictionary did not parse as flat would hide its pages from the count.
    if (objectStreams.length !== (text.match(/\/Type\s*\/ObjStm\b/g) ?? []).length) {
        return undefined;
    }

    // 2. Pages written as plain objects, then those packed into object streams.
    let objects = countPlainPages(text);
    let tree = pageTreeCount(text);
    for (const match of objectStreams) {
        const packed = objectStreamText(bytes, text, match);
        if (packed === undefined) {
            return undefined;
        }
        objects += countPageObjects(packed);
        tree = Math.max(tree, pageTreeCount(packed));
    }

    // 3. A page tree that claims more pages than were found means some are hidden from the scan.
    return objects === 0 || tree > objects ? undefined : objects;
}

/** The decoded objects of one object stream; empty when it is stored uncompressed and already counted. */
function objectStreamText(bytes: Buffer, text: string, match: RegExpExecArray): string | undefined {
    const dictionary = match[1] ?? "";
    if (!/\/Filter\b/.test(dictionary)) {
        return "";
    }
    const filter = /\/Filter\s*(\[\s*\/FlateDecode\s*\]|\/FlateDecode)(?![A-Za-z0-9])/.exec(dictionary);
    const start = match.index + match[0].length;
    const end = text.indexOf("endstream", start);
    if (filter === null || /\/DecodeParms/.test(dictionary) || end === -1) {
        return undefined;
    }
    try {
        return inflateSync(bytes.subarray(start, end)).toString("latin1");
    } catch (error) {
        // Encrypted or damaged data: its pages cannot be counted, which the caller reports as unknown.
        if (error instanceof Error && "code" in error && String(error.code).startsWith("Z_")) {
            return undefined;
        }
        throw error;
    }
}

/** Page objects written as `n g obj`, each object number once: an incremental update rewrites a page in full. */
function countPlainPages(text: string): number {
    const pages = new Set<string>();
    for (const match of text.matchAll(/(\d+)\s+(\d+)\s+obj\b([^]*?)endobj/g)) {
        if (countPageObjects(match[3] ?? "") > 0) {
            pages.add(`${match[1]} ${match[2]}`);
        }
    }
    return pages.size;
}

function countPageObjects(text: string): number {
    return (text.match(/\/Type\s*\/Page(?![A-Za-z0-9])/g) ?? []).length;
}

/** The largest `/Count` of a flat `/Type /Pages` dictionary: the root's is the whole document. */
function pageTreeCount(text: string): number {
    let largest = 0;
    for (const match of text.matchAll(/<<((?:(?!<<|>>)[^])*)>>/g)) {
        const dictionary = match[1] ?? "";
        const count = /\/Count\s+(\d+)/.exec(dictionary)?.[1];
        if (count !== undefined && /\/Type\s*\/Pages(?![A-Za-z0-9])/.test(dictionary)) {
            largest = Math.max(largest, Number(count));
        }
    }
    return largest;
}
