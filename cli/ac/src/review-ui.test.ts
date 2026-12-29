import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DISABLE_CODE_SIGN_CLONE, findChrome } from "./design-shot.ts";
import { upsertDecision, upsertItem } from "./review-hub.ts";
import { startReviewServer } from "./review-server.ts";
import type { RunningReviewServer } from "./review-server.ts";
import { ReviewStore } from "./review-store.ts";

const CHROME = findChrome(process.env, existsSync);

const roots: string[] = [];
const servers: RunningReviewServer[] = [];

afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
    for (const root of roots.splice(0)) {
        rmSync(root, { force: true, recursive: true });
    }
});

/** Bodies drawn at 390 CSS px, and the frame height the review page has to give each one. */
const FRAMES = [
    {
        label: "screen",
        body: "<main style=\"min-height:100vh\"><p>Question</p><button style=\"position:fixed;bottom:0\">Go</button></main>",
        height: 844,
    },
    {
        label: "tall",
        body: "<div style=\"min-height:100vh\"><div style=\"height:1500px\">Long list</div></div>",
        height: 1500,
    },
    {
        label: "card",
        body: "<div style=\"height:120px\">One component</div>",
        height: 120,
    },
    // A part that grows with the frame has no document height to fit, so the frame keeps the screen's and scrolls.
    {
        label: "hero",
        body: "<div style=\"height:100vh\">Hero</div><div style=\"height:500px\">More</div>",
        height: 844,
    },
];

test.skipIf(CHROME === undefined)("a live frame shows its document as a screen would", async () => {
    const root = mkdtempSync(join(tmpdir(), "ac-review-ui-"));
    roots.push(root);
    const { store } = ReviewStore.init(root, { title: "T", lang: "en" });
    for (const { label, body } of FRAMES) {
        writeFileSync(join(root, `${label}.html`), `<!DOCTYPE html><body style="margin:0">${body}</body>`);
    }
    upsertDecision(store, {
        id: "layout",
        title: "Layout",
        width: 390,
        options: FRAMES.map(({ label }) => ({ label, kind: "html", src: `${label}.html` })),
    });
    const server = await startReviewServer({ root, port: 0 });
    servers.push(server);

    const dom = await renderedDom(CHROME ?? "", new URL("/review", server.url).href, join(root, "profile"));

    const heights = Object.fromEntries(FRAMES.map(({ label }) => {
        const frame = dom.match(new RegExp(`<iframe[^>]*src="[^"]*${label}\\.html[^>]*>`))?.[0] ?? "";
        return [label, Number(frame.match(/height: (\d+)px/)?.[1])];
    }));
    expect(heights).toEqual(Object.fromEntries(FRAMES.map(({ label, height }) => [label, height])));
}, 60_000);

test.skipIf(CHROME === undefined)("a demo follows the buttons of the screens and asks which case one stands for", async () => {
    const root = mkdtempSync(join(tmpdir(), "ac-review-demo-"));
    roots.push(root);
    const { store } = ReviewStore.init(root, { title: "T", lang: "en" });
    // Each screen presses its own button once it is up, as a reviewer would.
    const press = "<script>onload = () => setTimeout(() => document.querySelector('button').click(), 300)</script>";
    writeFileSync(join(root, "a.html"), `<!DOCTYPE html><body><button>Go on</button>${press}</body>`);
    writeFileSync(join(root, "b.html"), `<!DOCTYPE html><body><button>Next</button><i>Skip</i>${press}</body>`);
    const screen = { kind: "html" as const, width: 390 };
    upsertItem(store, {
        ...screen,
        id: "a",
        name: "Screen A",
        src: "a.html",
        links: [{ to: "b", label: "Go on (nothing entered)" }],
    });
    upsertItem(store, {
        ...screen,
        id: "b",
        name: "Screen B",
        src: "b.html",
        links: [
            { to: "a", label: "Found", control: "Next" },
            { to: "c", label: "Not found", control: "Next" },
            { to: "c", label: "Timed out" },
        ],
    });
    upsertItem(store, { id: "c", name: "Screen C", body: "Not drawn yet." });
    const server = await startReviewServer({ root, port: 0 });
    servers.push(server);

    const dom = await renderedDom(CHROME ?? "", new URL("/review#demo=a", server.url).href, join(root, "profile"));

    const choice = dom.match(/<div class="rv-demo-choice">.*?<\/div><\/div>/s)?.[0] ?? "";
    expect(dom).toContain("Step 2");
    expect(dom).toMatch(/<iframe[^>]*src="files\/b\.html"/);
    expect(choice.match(/<span>[^<]*<\/span><small>[^<]*<\/small>/g)).toEqual([
        "<span>Found</span><small>→ Screen A</small>",
        "<span>Not found</span><small>→ Screen C</small>",
    ]);
    expect(dom).toMatch(/Without a button on the screen<\/div>.*?<small>Timed out<\/small>/s);
}, 60_000);

test.skipIf(CHROME === undefined)("a demo keeps the frame and the panel on the same screen", async () => {
    const root = mkdtempSync(join(tmpdir(), "ac-review-demo-"));
    roots.push(root);
    const { store } = ReviewStore.init(root, { title: "T", lang: "tr" });
    // Each script runs once, so the walk ends: A, B, C by B's own script, and back on B.
    const once = (name: string, code: string) =>
        `<script>onload = () => setTimeout(() => {
            if (!sessionStorage.${name}) { sessionStorage.${name} = 1; ${code} }
        }, 300)</script>`;
    const press = "document.querySelector('button').click()";
    writeFileSync(
        join(root, "a.html"),
        `<!DOCTYPE html><html lang="tr"><button style="text-transform:uppercase">Giriş yap</button>${once("a", press)}`,
    );
    writeFileSync(join(root, "b.html"), `<!DOCTYPE html><body>B${once("b", "location.href = 'c.html'")}</body>`);
    // The entry this screen adds to the tab's history is no step of the walk.
    writeFileSync(
        join(root, "c.html"),
        `<!DOCTYPE html><button>Geri</button>${once("c", `history.pushState(null, "", "#more"); ${press}`)}`,
    );
    const screen = { kind: "html" as const, width: 390 };
    upsertItem(store, { ...screen, id: "a", name: "A", src: "a.html", links: [{ to: "b", label: "Giriş yap" }] });
    upsertItem(store, { ...screen, id: "b", name: "B", src: "b.html", links: [{ to: "c", label: "Kendiliğinden" }] });
    upsertItem(store, { ...screen, id: "c", name: "C", src: "c.html" });
    const server = await startReviewServer({ root, port: 0 });
    servers.push(server);

    const dom = await renderedDom(CHROME ?? "", new URL("/review#demo=a", server.url).href, join(root, "profile"));

    expect(dom).toContain("Adım 2 · 3 ekranın 3 tanesi görüldü");
    expect(dom).toMatch(/<iframe[^>]*src="files\/b\.html"/);
    expect(dom).toMatch(/<title>B · /);
    expect(dom).toMatch(/<button[^>]*title="GİRİŞ YAP"/);
}, 60_000);

test.skipIf(CHROME === undefined)("a demo reads file names as a browser writes them and stays where a control is off", async () => {
    const root = mkdtempSync(join(tmpdir(), "ac-review-demo-"));
    roots.push(root);
    const { store } = ReviewStore.init(root, { title: "T", lang: "en" });
    const later = (code: string) => `<script>onload = () => setTimeout(() => { ${code} }, 300)</script>`;
    writeFileSync(
        join(root, "a.html"),
        `<!DOCTYPE html><svg><a href="#x"><text y="20">Map</text></a></svg><a href="b@2+x.html">On</a>${later("document.querySelector('svg ~ a').click()")}`,
    );
    // A disabled button sends no click, only the pointer's events.
    const press = "document.querySelector('button').dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))";
    writeFileSync(
        join(root, "b@2+x.html"),
        `<!DOCTYPE html><div class="wrap"><button disabled>Pay</button></div>${later(press)}`,
    );
    const screen = { kind: "html" as const, width: 390 };
    upsertItem(store, { ...screen, id: "a", name: "A", src: "a.html" });
    upsertItem(store, {
        ...screen,
        id: "b",
        name: "B",
        src: "b@2+x.html",
        links: [{ to: "a", label: "Paid", control: "css:.wrap" }],
    });
    const server = await startReviewServer({ root, port: 0 });
    servers.push(server);

    const dom = await renderedDom(CHROME ?? "", new URL("/review#demo=a", server.url).href, join(root, "profile"));

    expect(dom).toMatch(/<title>B · /);
    expect(dom).toContain("Step 2");
    expect(dom).toMatch(/class="rv-demo-notice"[^>]*><span>“Pay” is off until/);
}, 60_000);

/** The page's DOM once its scripts and the frames' late measure (1 s) have run. */
async function renderedDom(chrome: string, url: string, profile: string): Promise<string> {
    const child = Bun.spawn(
        [
            chrome,
            "--headless=new",
            "--disable-gpu",
            DISABLE_CODE_SIGN_CLONE,
            "--no-first-run",
            "--window-size=2400,1400",
            `--user-data-dir=${profile}`,
            "--virtual-time-budget=5000",
            "--dump-dom",
            url,
        ],
        { stdout: "pipe", stderr: "ignore" },
    );
    const dom = await new Response(child.stdout).text();
    await child.exited;
    return dom;
}
