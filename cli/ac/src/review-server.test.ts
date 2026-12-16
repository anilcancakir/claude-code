import { afterEach, expect, test } from "bun:test";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { upsertDecision, upsertItem } from "./review-hub.ts";
import { ReviewError } from "./review-model.ts";
import type { Hub } from "./review-model.ts";
import { readServerInfo, startReviewServer } from "./review-server.ts";
import type { RunningReviewServer } from "./review-server.ts";
import { ReviewStore } from "./review-store.ts";

const roots: string[] = [];
const servers: RunningReviewServer[] = [];

function freshRoot(): string {
    const root = mkdtempSync(join(tmpdir(), "ac-review-server-"));
    roots.push(root);
    const { store } = ReviewStore.init(root, { title: "T", lang: "en" });
    upsertItem(store, { id: "hero", name: "Hero", kind: "image", src: "art/hero.png" });
    upsertDecision(store, {
        id: "palette",
        title: "Palette",
        options: [
            { label: "warm" },
            { label: "cool" },
        ],
    });
    return root;
}

async function serve(root: string): Promise<RunningReviewServer> {
    const server = await startReviewServer({ root, port: 0 });
    servers.push(server);
    return server;
}

function post(server: RunningReviewServer, path: string, body: unknown): Promise<Response> {
    return fetch(new URL(path, server.url), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
}

/** Sends `path` verbatim with a chosen Host; fetch would normalise dot segments and force its own Host. */
function raw(server: RunningReviewServer, path: string, host = `127.0.0.1:${server.port}`): Promise<number> {
    return new Promise((done, reject) => {
        const outgoing = httpRequest({ host: "127.0.0.1", port: server.port, path, headers: { Host: host } }, (res) => {
            res.resume();
            res.on("end", () => done(res.statusCode ?? 0));
        });
        outgoing.on("error", reject);
        outgoing.end();
    });
}

afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
    for (const root of roots.splice(0)) {
        rmSync(root, { force: true, recursive: true });
    }
});

test("serves a UI asset with no-store and nosniff", async () => {
    const server = await serve(freshRoot());
    const response = await fetch(server.url);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-type")).toContain("text/html");
    expect((await response.text()).length).toBeGreaterThan(0);
});

test("a foreign Host header gets 403", async () => {
    const server = await serve(freshRoot());
    expect(await raw(server, "/api/hub", `evil.example:${server.port}`)).toBe(403);
    expect(await raw(server, "/api/hub", `localhost:${server.port}`)).toBe(200);
});

test("/api/hub returns the state and its rev changes after an answer", async () => {
    const root = freshRoot();
    const server = await serve(root);
    const before = await (await fetch(new URL("/api/hub", server.url))).json() as {
        rev: string;
        hub: Hub;
        draft: Record<string, unknown>;
        root: string;
    };
    expect(before.hub.items.map((item) => item.id)).toEqual(["hero"]);
    expect(before.draft).toEqual({});
    expect(before.root).toBe(basename(root));
    expect(typeof before.rev).toBe("string");

    expect((await post(server, "/api/answer", { target: "item", id: "hero", verdict: "approved" })).status).toBe(200);
    const after = await (await fetch(new URL("/api/hub", server.url))).json() as { rev: string; hub: Hub };
    expect(after.rev).not.toBe(before.rev);
    expect(after.hub.items[0]?.status).toBe("approved");
});

test("a draft is written, read back and deleted when emptied", async () => {
    const server = await serve(freshRoot());
    const draft = { target: "decision", id: "palette", note: "maybe", pins: [], option: "warm" };
    expect(await (await post(server, "/api/draft", draft)).json()).toEqual({ ok: true });
    const state = await (await fetch(new URL("/api/hub", server.url))).json() as { draft: unknown };
    expect(state.draft).toEqual({ "decision:palette": { note: "maybe", pins: [], option: "warm" } });

    await post(server, "/api/draft", { target: "decision", id: "palette", note: "", pins: [], option: null });
    const cleared = await (await fetch(new URL("/api/hub", server.url))).json() as { draft: unknown };
    expect(cleared.draft).toEqual({});
});

test("a draft for an id the hub does not hold is 400 and is not stored, but clearing one is fine", async () => {
    const root = freshRoot();
    const server = await serve(root);
    const response = await post(server, "/api/draft", { target: "item", id: "nonexistent", note: "x" });
    const cleared = await post(server, "/api/draft", { target: "item", id: "nonexistent", note: "" });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'unknown item "nonexistent"' });
    expect(cleared.status).toBe(200);
    expect(new ReviewStore(root).readDraft()).toEqual({});
});

/** A PDF whose page tree and page objects both say `count`. */
function pdfOf(count: number): string {
    const pages = Array.from(
        { length: count },
        (_, index) => `${index + 3} 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj`,
    );
    return `%PDF-1.4\n2 0 obj\n<< /Type /Pages /Count ${count} >>\nendobj\n${pages.join("\n")}\n%%EOF\n`;
}

test("a PDF reaches the browser with its page count and bounds page pins as it is on disk now", async () => {
    const root = freshRoot();
    writeFileSync(join(root, "deck.pdf"), pdfOf(2));
    upsertItem(new ReviewStore(root), { id: "deck", name: "Deck", kind: "pdf", src: "deck.pdf" });
    const server = await serve(root);
    const pin = (page: number) => ({
        target: "item",
        id: "deck",
        verdict: "revise",
        pins: [{ anchor: { kind: "page", page }, text: "typo" }],
    });
    const state = async () => (await (await fetch(new URL("/api/hub", server.url))).json()) as { hub: Hub };

    expect((await state()).hub.items.map((item) => [item.id, (item as { pages?: number }).pages])).toEqual([
        ["hero", undefined],
        ["deck", 2],
    ]);
    const refused = await post(server, "/api/answer", pin(5));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: 'page 5 is past the last page of item "deck" (2)' });

    // Redrawn in place, with no CLI call that names the file again.
    writeFileSync(join(root, "deck.pdf"), pdfOf(5));
    const later = new Date(Date.now() + 5_000);
    utimesSync(join(root, "deck.pdf"), later, later);
    expect((await post(server, "/api/answer", pin(5))).status).toBe(200);
    expect(((await state()).hub.items[1] as { pages?: number }).pages).toBe(5);
    expect(JSON.parse(readFileSync(join(root, ".ac", "review", "hub.json"), "utf8")).items[1].pages).toBeUndefined();
});

test("a bad answer is 400 with the ReviewError message", async () => {
    const server = await serve(freshRoot());
    const response = await post(server, "/api/answer", { target: "item", id: "hero", verdict: "revise" });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "a revision of item \"hero\" needs a note or a pin with text" });
});

test("/api/round closes the round with its summary", async () => {
    const server = await serve(freshRoot());
    await post(server, "/api/answer", { target: "decision", id: "palette", verdict: "chose", option: "cool" });
    const response = await post(server, "/api/round", {});
    expect(await response.json()).toEqual({
        round: 1,
        summary: { approved: 0, revise: 0, chose: 1, skipped: 0 },
    });
});

test("POST bodies need a JSON content type, a size under the cap and valid JSON", async () => {
    const server = await serve(freshRoot());
    const plain = await fetch(new URL("/api/round", server.url), { method: "POST", body: "{}" });
    expect(plain.status).toBe(415);

    const huge = await post(server, "/api/draft", { target: "item", id: "hero", note: "x".repeat(300 * 1024) });
    expect(huge.status).toBe(413);

    const broken = await fetch(new URL("/api/draft", server.url), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{",
    });
    expect(broken.status).toBe(400);
    expect((await fetch(new URL("/api/answer", server.url))).status).toBe(405);
    expect((await fetch(new URL("/api/nope", server.url))).status).toBe(404);
});

test("/files serves a project file with its content type", async () => {
    const root = freshRoot();
    mkdirSync(join(root, "art"));
    writeFileSync(join(root, "art", "hero copy.png"), "PNGDATA");
    const server = await serve(root);
    const response = await fetch(new URL("/files/art/hero%20copy.png", server.url));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(await response.text()).toBe("PNGDATA");
});

test("/files refuses traversal, .git, .env and a symlink out of the root", async () => {
    const root = freshRoot();
    const outside = mkdtempSync(join(tmpdir(), "ac-review-outside-"));
    roots.push(outside);
    writeFileSync(join(outside, "secret.txt"), "secret");
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, ".git", "config"), "[core]");
    writeFileSync(join(root, ".env.local"), "KEY=1");
    symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));
    symlinkSync(join(root, ".git", "config"), join(root, "git-link"));
    const server = await serve(root);

    for (const path of [
        "/files/..%2f..%2fetc/passwd",
        "/files/%2e%2e/x",
        "/files/../x",
        "/files/.git/config",
        "/files/.GIT/config",
        "/files/a%2f.git%2fconfig",
        "/files/.env.local",
        "/files/link.txt",
        "/files/git-link",
        "/files/missing.txt",
        "/files/.ac",
        "/files/.ac/review/hub.json",
        "/files/.AC/review/server.json",
    ]) {
        expect([path, await raw(server, path)]).toEqual([path, 404]);
    }
    expect(await raw(server, "/files/%E0%A4%A")).toBe(400);
});

test("/files serves an option's file under .ac/design and the hub carries the option src", async () => {
    const root = freshRoot();
    mkdirSync(join(root, ".ac", "design", "screens"), { recursive: true });
    writeFileSync(join(root, ".ac", "design", "screens", "a.html"), "<h1>A</h1>");
    symlinkSync(join(root, ".ac", "review", "hub.json"), join(root, ".ac", "design", "hub-link.json"));
    upsertDecision(new ReviewStore(root), {
        id: "home",
        title: "Home",
        options: [
            { label: "A", kind: "html", src: ".ac/design/screens/a.html" },
            { label: "B" },
        ],
    });
    const server = await serve(root);

    const page = await fetch(new URL("/files/.ac/design/screens/a.html", server.url));
    const hub = (await (await fetch(new URL("/api/hub", server.url))).json()) as { hub: Hub };

    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await page.text()).toBe("<h1>A</h1>");
    expect(hub.hub.decisions.find((decision) => decision.id === "home")?.options[0]?.src)
        .toBe(".ac/design/screens/a.html");
    for (const path of ["/files/.ac/design", "/files/.ac/design/hub-link.json", "/files/.ac/designs/x.html"]) {
        expect([path, await raw(server, path)]).toEqual([path, 404]);
    }
});

test("/files honours a single byte range and answers 416 past the end", async () => {
    const root = freshRoot();
    writeFileSync(join(root, "clip.mp4"), "0123456789");
    const server = await serve(root);
    const url = new URL("/files/clip.mp4", server.url);

    const middle = await fetch(url, { headers: { Range: "bytes=2-5" } });
    expect(middle.status).toBe(206);
    expect(middle.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(middle.headers.get("accept-ranges")).toBe("bytes");
    expect(await middle.text()).toBe("2345");

    const suffix = await fetch(url, { headers: { Range: "bytes=-3" } });
    expect(await suffix.text()).toBe("789");
    const open = await fetch(url, { headers: { Range: "bytes=7-" } });
    expect(await open.text()).toBe("789");
    const multiple = await fetch(url, { headers: { Range: "bytes=0-1,4-5" } });
    expect(multiple.status).toBe(200);
    expect(await multiple.text()).toBe("0123456789");

    const beyond = await fetch(url, { headers: { Range: "bytes=10-" } });
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get("content-range")).toBe("bytes */10");
});

test("server.json is written on start, read back while alive and removed on close", async () => {
    const root = freshRoot();
    const server = await startReviewServer({ root, port: 0 });
    const infoPath = join(root, ".ac", "review", "server.json");
    expect(JSON.parse(readFileSync(infoPath, "utf8")).port).toBe(server.port);
    expect(readServerInfo(root)?.url).toBe(`http://127.0.0.1:${server.port}/`);
    await server.close();
    expect(existsSync(infoPath)).toBe(false);
    expect(readServerInfo(root)).toBeUndefined();
});

test("an explicit port already taken is a ReviewError", async () => {
    const root = freshRoot();
    const server = await serve(root);
    await expect(startReviewServer({ root, port: server.port })).rejects.toThrow(`port ${server.port} is in use`);
});

test("readServerInfo ignores a server.json whose pid is dead", () => {
    const root = freshRoot();
    const pid = Bun.spawnSync(["true"]).pid;
    writeFileSync(join(root, ".ac", "review", "server.json"), JSON.stringify({
        pid,
        port: 8766,
        url: "http://127.0.0.1:8766/",
        root,
        startedAt: "2026-01-01T00:00:00Z",
    }));
    expect(readServerInfo(root)).toBeUndefined();
});

test("startReviewServer on a project without a hub throws ReviewError", async () => {
    const root = mkdtempSync(join(tmpdir(), "ac-review-empty-"));
    roots.push(root);
    await expect(startReviewServer({ root, port: 0 })).rejects.toBeInstanceOf(ReviewError);
});
