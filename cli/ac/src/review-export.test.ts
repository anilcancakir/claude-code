import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXPORT_MARKER, exportReview } from "./review-export.ts";
import { upsertDecision, upsertGroup, upsertItem } from "./review-hub.ts";
import type { ItemInput } from "./review-hub.ts";
import type { Hub } from "./review-model.ts";
import { ReviewStore } from "./review-store.ts";

const INDEX = join(dirname(fileURLToPath(import.meta.url)), "index.ts");
const NOW = new Date("2026-12-16T10:20:30.456Z");

let sandbox: string;
let root: string;
let out: string;

beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), "ac-review-export-"));
    root = join(sandbox, "project");
    out = join(sandbox, "site");
    mkdirSync(root);
});

afterEach(() => {
    rmSync(sandbox, { recursive: true, force: true });
});

function file(path: string, content = path): void {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
}

function seed(): ReviewStore {
    return ReviewStore.init(root, { title: "Demo", lang: "en", now: () => NOW }).store;
}

function item(store: ReviewStore, input: Omit<ItemInput, "name">): void {
    upsertItem(store, { name: input.id, ...input });
}

function readData(dir: string): { hub: Hub; root: string; exportedAt: string; texts: Record<string, string> } {
    const window: { REVIEW_STATIC?: unknown } = {};
    new Function("window", readFileSync(join(dir, "data.js"), "utf8"))(window);
    return window.REVIEW_STATIC as { hub: Hub; root: string; exportedAt: string; texts: Record<string, string> };
}

function tree(dir: string): string[] {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
        .sort();
}

describe("exportReview", () => {
    test("writes the pages, data, marker and the files the items reference", () => {
        const store = seed();
        file("shots/a.png");
        file("notes/plan.md", "# Plan </script>  ");
        file("logs/run.txt", "line one");
        item(store, { id: "shot", kind: "image", src: "shots/a.png" });
        item(store, { id: "plan", kind: "markdown", src: "notes/plan.md" });
        item(store, { id: "run", kind: "text", src: "logs/run.txt" });

        const report = exportReview(store, out, {});

        expect(tree(out)).toEqual([
            ".ac-review-export",
            ".nojekyll",
            "data.js",
            "files/logs/run.txt",
            "files/notes/plan.md",
            "files/shots/a.png",
            "index.html",
            "ui/app.css",
            "ui/common.js",
        ]);
        expect(readFileSync(join(out, EXPORT_MARKER), "utf8").split("\n")).toEqual([
            "2026-12-16T10:20:30Z",
            "index.html",
            "ui/common.js",
            "ui/app.css",
            "data.js",
            ".nojekyll",
            "files/shots/a.png",
            "files/notes/plan.md",
            "files/logs/run.txt",
            "",
        ]);
        const raw = readFileSync(join(out, "data.js"), "utf8");
        expect(raw).not.toContain("</script");
        expect(raw).not.toContain(" ");
        const data = readData(out);
        expect(data.root).toBe("project");
        expect(data.exportedAt).toBe("2026-12-16T10:20:30Z");
        expect(data.hub.items.map((entry) => entry.id)).toEqual(["shot", "plan", "run"]);
        expect(data.texts).toEqual({
            "notes/plan.md": "# Plan </script>  ",
            "logs/run.txt": "line one",
        });
        expect(report).toMatchObject({ items: 3, decisions: 0, files: 3, skipped: [] });
        expect(report.bytes).toBeGreaterThan(0);
    });

    test("copies html references and the stylesheet url chain, ignoring absolute ones", () => {
        const store = seed();
        file("pages/home.html", [
            "<link href=\"../shared/style.css?v=2\" rel=\"stylesheet\">",
            "<img src=\"./img/a.png\" srcset=\"img/a%201x.png 1x, img/a2.png 2x\" data-src=\"img/lazy.png\">",
            "<video poster='img/poster.jpg'></video>",
            "<div style=\"background: url('img/bg.png')\"></div>",
            "<style>@import \"inline.css\"; h1 { background: url(img/h1.png#frag) }</style>",
            "<a href=\"#top\"></a><a href=\"https://example.com/x.png\"></a><img src=\"data:image/png;base64,AA\">",
            "<script src=\"//cdn.example.com/x.js\"></script><img src=\"/abs.png\">",
        ].join("\n"));
        for (const path of ["img/a.png", "img/a 1x.png", "img/a2.png", "img/poster.jpg", "img/bg.png", "img/h1.png"]) {
            file(`pages/${path}`);
        }
        file("pages/inline.css", "body { background: url(deep.png) }");
        file("shared/style.css", "@import 'base.css'; @font-face { src: url(\"../fonts/x.woff2\") }");
        file("shared/base.css", "a { background: url(never.png) }");
        file("fonts/x.woff2");
        item(store, { id: "home", kind: "html", src: "pages/home.html" });

        const report = exportReview(store, out, {});

        expect(tree(join(out, "files"))).toEqual([
            "fonts/x.woff2",
            "pages/home.html",
            "pages/img/a 1x.png",
            "pages/img/a.png",
            "pages/img/a2.png",
            "pages/img/bg.png",
            "pages/img/h1.png",
            "pages/img/poster.jpg",
            "pages/inline.css",
            "shared/base.css",
            "shared/style.css",
        ]);
        // inline.css is a stylesheet referenced from the html, so its missing deep.png is reported.
        expect(report.skipped).toEqual([
            { from: "pages/inline.css", ref: "deep.png", reason: "missing" },
        ]);
    });

    test("copies markdown images and the still, and skips unsafe and missing references with reasons", () => {
        const store = seed();
        writeFileSync(join(sandbox, "outside.png"), "secret");
        file(".env", "TOKEN=1");
        file(".git/config");
        file("docs/diagram.png");
        file("docs/still.png");
        file("docs/guide.md", [
            "![](diagram.png) ![alt](<diagram.png> \"title\")",
            "![](../../outside.png) ![](../.env) ![](../.git/config) ![](gone.png)",
            "<img src=\"../.ac/review/hub.json\">",
        ].join("\n"));
        item(store, { id: "guide", kind: "markdown", src: "docs/guide.md", still: "docs/still.png" });

        const report = exportReview(store, out, {});

        expect(tree(join(out, "files"))).toEqual([
            "docs/diagram.png",
            "docs/guide.md",
            "docs/still.png",
        ]);
        expect(report.skipped).toEqual([
            { from: "docs/guide.md", ref: "../../outside.png", reason: "outside the project" },
            { from: "docs/guide.md", ref: "../.env", reason: "refused path" },
            { from: "docs/guide.md", ref: "../.git/config", reason: "refused path" },
            { from: "docs/guide.md", ref: "gone.png", reason: "missing" },
            { from: "docs/guide.md", ref: "../.ac/review/hub.json", reason: "refused path" },
        ]);
    });

    test("filters items by status, keeps every decision and drops the groups left empty", () => {
        const store = seed();
        file("a.png");
        file("b.png");
        upsertGroup(store, { id: "g1", name: "One" });
        upsertGroup(store, { id: "g2", name: "Two" });
        upsertGroup(store, { id: "g3", name: "Three" });
        item(store, { id: "kept", kind: "image", src: "a.png", group: "g1", status: "approved" });
        item(store, { id: "dropped", kind: "image", src: "b.png", group: "g2", status: "review" });
        upsertDecision(store, {
            id: "pick",
            title: "Pick one",
            group: "g3",
            options: [
                { label: "A" },
                { label: "B" },
            ],
        });

        const report = exportReview(store, out, { statuses: ["approved"] });

        const data = readData(out);
        expect(data.hub.items.map((entry) => entry.id)).toEqual(["kept"]);
        expect(data.hub.decisions.map((entry) => entry.id)).toEqual(["pick"]);
        expect(data.hub.groups.map((entry) => entry.id)).toEqual(["g1", "g3"]);
        expect(tree(join(out, "files"))).toEqual(["a.png"]);
        expect(report).toMatchObject({ items: 1, decisions: 1, files: 1 });
    });

    test("copies each option's file and what an html option references, refusing .ac outside .ac/design", () => {
        const store = seed();
        file(".ac/design/screens/a.html", "<link href=\"../shared.css\"><img src=\"../../review/hub.json\">");
        file(".ac/design/shared.css", "body { background: url(bg.png) }");
        file(".ac/design/bg.png");
        file(".ac/design/screens/b.png");
        upsertDecision(store, {
            id: "home",
            title: "Home",
            options: [
                { label: "A", kind: "html", src: ".ac/design/screens/a.html" },
                { label: "B", kind: "image", src: ".ac/design/screens/b.png" },
                { label: "C" },
            ],
        });

        const report = exportReview(store, out, {});

        expect(tree(join(out, "files"))).toEqual([
            ".ac/design/bg.png",
            ".ac/design/screens/a.html",
            ".ac/design/screens/b.png",
            ".ac/design/shared.css",
        ]);
        expect(readData(out).hub.decisions[0]?.options[1]).toEqual({
            label: "B",
            kind: "image",
            src: ".ac/design/screens/b.png",
        });
        expect(report.skipped).toEqual([
            { from: ".ac/design/screens/a.html", ref: "../../review/hub.json", reason: "refused path" },
        ]);
    });

    test("leaves archived items out by default", () => {
        const store = seed();
        file("a.png");
        file("b.png");
        item(store, { id: "live", kind: "image", src: "a.png" });
        item(store, { id: "old", kind: "image", src: "b.png", status: "archived" });

        exportReview(store, out, {});

        expect(readData(out).hub.items.map((entry) => entry.id)).toEqual(["live"]);
    });

    test("a re-export removes what the earlier export wrote and keeps what the user added", () => {
        const store = seed();
        file("a.png");
        file("shots/b.png");
        item(store, { id: "a", kind: "image", src: "a.png" });
        exportReview(store, out, {});
        writeFileSync(join(out, "CNAME"), "review.example.com");
        mkdirSync(join(out, ".git"));
        writeFileSync(join(out, ".git", "HEAD"), "ref: refs/heads/gh-pages");
        item(store, { id: "a", kind: "image", src: "shots/b.png" });

        exportReview(store, out, {});

        expect(existsSync(join(out, "files", "a.png"))).toBe(false);
        expect(existsSync(join(out, "files", "shots", "b.png"))).toBe(true);
        expect(readFileSync(join(out, "CNAME"), "utf8")).toBe("review.example.com");
        expect(readFileSync(join(out, ".git", "HEAD"), "utf8")).toBe("ref: refs/heads/gh-pages");
        expect(readFileSync(join(out, EXPORT_MARKER), "utf8").split("\n")).toContain("files/shots/b.png");
    });

    test("a tampered marker cannot delete anything outside the export folder", () => {
        const store = seed();
        file("a.png");
        item(store, { id: "a", kind: "image", src: "a.png" });
        exportReview(store, out, {});
        writeFileSync(join(out, EXPORT_MARKER), "2026-12-16T10:20:30Z\n../../project/a.png\n");

        exportReview(store, out, {});

        expect(existsSync(join(root, "a.png"))).toBe(true);
    });

    test("refuses a non-empty folder that holds no earlier export, and writes over it with force", () => {
        const store = seed();
        file("a.png");
        item(store, { id: "a", kind: "image", src: "a.png" });
        mkdirSync(out);
        writeFileSync(join(out, "keep.txt"), "mine");

        expect(() => exportReview(store, out, {}))
            .toThrow(`${out} is not empty and holds no earlier export; pass --force to write into it`);
        expect(readdirSync(out)).toEqual(["keep.txt"]);

        exportReview(store, out, { force: true });

        expect(readFileSync(join(out, "keep.txt"), "utf8")).toBe("mine");
        expect(existsSync(join(out, "index.html"))).toBe(true);
        // Unmarked, so the next export cannot empty a folder that holds the user's own files.
        expect(existsSync(join(out, ".ac-review-export"))).toBe(false);
        expect(() => exportReview(store, out, {})).toThrow("pass --force to write into it");
        expect(readFileSync(join(out, "keep.txt"), "utf8")).toBe("mine");
    });

    test("refuses the project root, a folder containing it, and the review folder", () => {
        const store = seed();

        expect(() => exportReview(store, root, {})).toThrow("is the project root or contains it");
        expect(() => exportReview(store, sandbox, {})).toThrow("is the project root or contains it");
        expect(() => exportReview(store, join(root, ".ac", "review", "site"), {})).toThrow("is inside");
        expect(existsSync(join(root, ".ac", "review", "site"))).toBe(false);
    });

    test("an export inside the project does not copy itself", () => {
        const store = seed();
        file("page.html", "<img src=\"docs/review/files/a.png\"><img src=\"a.png\">");
        file("a.png");
        item(store, { id: "page", kind: "html", src: "page.html" });
        const inside = join(root, "docs", "review");
        exportReview(store, inside, {});

        const report = exportReview(store, inside, {});

        expect(tree(join(inside, "files"))).toEqual([
            "a.png",
            "page.html",
        ]);
        expect(report.skipped).toEqual([
            { from: "page.html", ref: "docs/review/files/a.png", reason: "inside the export" },
        ]);
    });
});

describe("ac review export", () => {
    test("prints the summary, the open hint and each skipped reference", () => {
        const store = seed();
        file("page.html", "<img src=\"gone.png\">");
        item(store, { id: "page", kind: "html", src: "page.html" });

        const result = Bun.spawnSync([process.execPath, INDEX, "review", "export", out, "--dir", root]);

        expect(result.exitCode).toBe(0);
        const lines = result.stdout.toString().split("\n");
        expect(lines[0]).toMatch(new RegExp(`^exported 1 items, 0 decisions, 1 files \\(\\d+\\.\\d KB\\) to ${out}$`));
        expect(lines[1]).toBe(`open ${join(out, "index.html")}`);
        expect(result.stderr.toString()).toBe("skipped page.html: gone.png (missing)\n");
    });

    test("rejects an unknown status and an unmarked folder with one stderr line", () => {
        seed();
        mkdirSync(out);
        writeFileSync(join(out, "keep.txt"), "mine");

        const base = [process.execPath, INDEX, "review", "export", out, "--dir", root];
        const status = Bun.spawnSync([...base, "--status", "x"]);
        const refused = Bun.spawnSync(base);

        expect(status.exitCode).toBe(1);
        expect(status.stderr.toString()).toBe("--status must be one of planned, review, redo, approved, archived\n");
        expect(refused.exitCode).toBe(1);
        expect(refused.stderr.toString()).toContain("pass --force to write into it");
    });
});
