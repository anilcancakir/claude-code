import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { pdfPageCount, pdfPages } from "./review-pdf.ts";

const roots: string[] = [];

afterEach(() => {
    for (const root of roots.splice(0)) {
        rmSync(root, { force: true, recursive: true });
    }
});

/** An uncompressed PDF with `count` page objects under a page tree that says `treeCount`. */
function plainPdf(count: number, treeCount = count): string {
    const ids = Array.from({ length: count }, (_, index) => index + 3);
    return [
        "%PDF-1.4",
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj",
        `2 0 obj\n<< /Type /Pages /Kids [${ids.map((id) => `${id} 0 R`).join(" ")}] /Count ${treeCount} >>\nendobj`,
        ...ids.map((id) => `${id} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>\nendobj`),
        "%%EOF",
        "",
    ].join("\n");
}

/** A PDF 1.5 file whose page objects sit in one compressed object stream with the given filter entry. */
function objectStreamPdf(count: number, filter = "/Filter /FlateDecode"): Buffer {
    const objects = deflateSync(Array.from({ length: count }, () => "<</Type/Page/Parent 2 0 R>>").join(" "));
    return Buffer.concat([
        Buffer.from("%PDF-1.5\n2 0 obj\n<</Type/Pages/Count 1>>\nendobj\n"),
        Buffer.from(`5 0 obj\n<< /Type /ObjStm /N ${count} /First 0 /Length ${objects.length} ${filter} >>\n`),
        Buffer.from("stream\r\n"),
        objects,
        Buffer.from("\nendstream\nendobj\n%%EOF\n"),
    ]);
}

test("counts page objects in the file and in Flate object streams, ignoring the page tree node", () => {
    expect(pdfPageCount(Buffer.from(plainPdf(3)))).toBe(3);
    expect(pdfPageCount(objectStreamPdf(4))).toBe(4);
    expect(pdfPageCount(objectStreamPdf(4, "/Filter [ /FlateDecode ]"))).toBe(4);
});

test("a page an incremental update rewrites counts once", () => {
    const update = "3 0 obj\n<< /Type /Page /Parent 2 0 R /Rotate 90 >>\nendobj\n%%EOF\n";
    expect(pdfPageCount(Buffer.from(plainPdf(2) + update))).toBe(2);
});

test("knows nothing when the page tree claims more pages than the objects found", () => {
    expect(pdfPageCount(Buffer.from(plainPdf(1, 5)))).toBeUndefined();
    expect(pdfPageCount(Buffer.from(plainPdf(3, 2)))).toBe(3);
});

test("knows nothing when it finds no page or an object stream it cannot read", () => {
    expect(pdfPageCount(Buffer.from("%PDF-1.4\n%%EOF\n"))).toBeUndefined();
    expect(pdfPageCount(objectStreamPdf(3, "/Filter 12 0 R"))).toBeUndefined();
    expect(pdfPageCount(objectStreamPdf(3, "/Filter /LZWDecode"))).toBeUndefined();
    expect(pdfPageCount(objectStreamPdf(3, "/Filter /FlateDecode /DecodeParms << /Predictor 12 >>")))
        .toBeUndefined();
    const broken = Buffer.concat([
        Buffer.from(plainPdf(1)),
        Buffer.from("9 0 obj\n<< /Type /ObjStm /N 1 /First 0 /Filter /FlateDecode >>\nstream\nnot zlib\nendstream\n"),
    ]);
    expect(pdfPageCount(broken)).toBeUndefined();
});

test("pdfPages counts again once the file changes", () => {
    const root = mkdtempSync(join(tmpdir(), "ac-review-pdf-"));
    roots.push(root);
    const file = join(root, "deck.pdf");
    writeFileSync(file, plainPdf(2));
    expect(pdfPages(file)).toBe(2);

    writeFileSync(file, plainPdf(5));
    const later = new Date(Date.now() + 5_000);
    utimesSync(file, later, later);
    expect(pdfPages(file)).toBe(5);
});
