import { afterEach, expect, test } from "bun:test";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHub, ReviewError } from "./review-model.ts";
import { ReviewStore } from "./review-store.ts";

const roots: string[] = [];
const FIXED = () => new Date("2026-12-15T10:20:30.456Z");

function freshRoot(): string {
    const root = mkdtempSync(join(tmpdir(), "ac-review-"));
    roots.push(root);
    return root;
}

function initStore(root: string): ReviewStore {
    return ReviewStore.init(root, { title: "Demo", lang: "en", now: FIXED }).store;
}

afterEach(() => {
    while (roots.length > 0) {
        const root = roots.pop();
        if (root !== undefined) {
            rmSync(root, { force: true, recursive: true });
        }
    }
});

test("init creates the directory, the inner gitignore and an empty round 1 hub", () => {
    const root = freshRoot();
    const { store, created, gitignore } = ReviewStore.init(root, { title: "Demo", lang: "tr" });
    expect(created).toBe(true);
    expect(gitignore).toBe("absent");
    expect(existsSync(join(root, ".gitignore"))).toBe(false);
    expect(readFileSync(join(store.dir, ".gitignore"), "utf8")).toBe("draft.json\nserver.json\n.lock\n*.tmp\n");
    expect(store.read()).toEqual({
        version: 1,
        title: "Demo",
        lang: "tr",
        round: 1,
        groups: [],
        items: [],
        decisions: [],
    });
    expect(readFileSync(store.hubPath, "utf8")).toEndWith("}\n");
    expect(readFileSync(store.hubPath, "utf8")).toContain('\n  "title": "Demo",');
});

test("a repeated init never overwrites the hub", () => {
    const root = freshRoot();
    const store = initStore(root);
    store.mutate((hub) => {
        hub.title = "Changed";
    });
    const again = ReviewStore.init(root, { title: "Other", lang: "en" });
    expect(again.created).toBe(false);
    expect(again.store.read().title).toBe("Changed");
});

test("init turns a whole-directory .ac rule into .ac/* plus the review and design negations", () => {
    const root = freshRoot();
    writeFileSync(join(root, ".gitignore"), "node_modules\n/.ac/\ndist\n");
    expect(ReviewStore.init(root, { title: "Demo", lang: "en" }).gitignore).toBe("patched");
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe("node_modules\n/.ac/*\n!.ac/review/\n!.ac/design/\ndist\n");
    expect(ReviewStore.init(root, { title: "Demo", lang: "en" }).gitignore).toBe("unchanged");
});

test("init adds the negation after a bare .ac/* rule and leaves other files alone", () => {
    const patchRoot = freshRoot();
    writeFileSync(join(patchRoot, ".gitignore"), ".ac/*\n");
    expect(ReviewStore.init(patchRoot, { title: "Demo", lang: "en" }).gitignore).toBe("patched");
    expect(readFileSync(join(patchRoot, ".gitignore"), "utf8")).toBe(".ac/*\n!.ac/review/\n!.ac/design/\n");

    const plainRoot = freshRoot();
    writeFileSync(join(plainRoot, ".gitignore"), "node_modules\n.acme/\n");
    expect(ReviewStore.init(plainRoot, { title: "Demo", lang: "en" }).gitignore).toBe("unchanged");
    expect(readFileSync(join(plainRoot, ".gitignore"), "utf8")).toBe("node_modules\n.acme/\n");
});

test("init adds only the negation a .gitignore still lacks", () => {
    const root = freshRoot();
    writeFileSync(join(root, ".gitignore"), ".ac/*\n!.ac/review/\n");
    expect(ReviewStore.init(root, { title: "Demo", lang: "en" }).gitignore).toBe("patched");
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe(".ac/*\n!.ac/design/\n!.ac/review/\n");

    const both = freshRoot();
    writeFileSync(join(both, ".gitignore"), ".ac/*\n!.ac/design/\n!.ac/review/\n");
    expect(ReviewStore.init(both, { title: "Demo", lang: "en" }).gitignore).toBe("unchanged");
});

test("read without a hub tells the user to run init", () => {
    const store = new ReviewStore(freshRoot());
    expect(store.exists()).toBe(false);
    expect(() => store.read()).toThrow(new ReviewError(`no review hub at ${store.dir}; run \`ac review init\``));
});

test("a malformed hub names the file and the bad field", () => {
    const store = initStore(freshRoot());
    const hub = JSON.parse(readFileSync(store.hubPath, "utf8"));
    hub.items = [{ id: "a", name: "A", kind: "gif" }];
    writeFileSync(store.hubPath, JSON.stringify(hub));
    expect(() => store.read()).toThrow(
        `${store.hubPath}: items[0].kind must be one of image, html, video, audio, markdown, text, pdf`,
    );
    writeFileSync(store.hubPath, "{ not json");
    expect(() => store.read()).toThrow(ReviewError);
});

test("parseHub rejects traversal in src, out-of-range anchors and duplicate ids", () => {
    const item = {
        id: "a",
        name: "A",
        kind: "image",
        status: "review",
        src: "../secret.png",
        links: [],
        meta: {},
        notes: [],
        updated: "2026-12-15T10:20:30Z",
    };
    const hub = { version: 1, title: "T", lang: "en", round: 1, groups: [], items: [item], decisions: [] };
    expect(() => parseHub(hub)).toThrow("items[0].src must be a project-relative path inside the project");

    const pinned = {
        ...item,
        src: "shots/a.png",
        notes: [{
            at: "2026-12-15T10:20:30Z",
            by: "user",
            type: "revise",
            text: "",
            round: 1,
            pins: [{ anchor: { kind: "point", x: 1.5, y: 0 }, text: "here" }],
        }],
    };
    expect(() => parseHub({ ...hub, items: [pinned] })).toThrow(
        "items[0].notes[0].pins[0].anchor.x must be a fraction in [0, 1]",
    );

    const valid = { ...item, src: "shots/a.png" };
    expect(() => parseHub({ ...hub, items: [valid, valid] }, "import")).toThrow(
        'import: items[1].id duplicates "a"',
    );
});

test("a throwing mutate leaves the hub untouched and no temp file behind", () => {
    const store = initStore(freshRoot());
    const before = readFileSync(store.hubPath, "utf8");
    expect(() => store.mutate(() => {
        throw new ReviewError("nope");
    })).toThrow("nope");
    expect(readFileSync(store.hubPath, "utf8")).toBe(before);
    store.mutate((hub) => {
        hub.round = 2;
    });
    expect(store.read().round).toBe(2);
    expect(readdirSync(store.dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(existsSync(store.lockPath)).toBe(false);
});

test("append numbers events by line and events skips a partial trailing line", () => {
    const store = initStore(freshRoot());
    const first = store.append({ type: "note", target: "item", id: "a", round: 1, note: "one" });
    const second = store.append({ type: "note", target: "item", id: "b", round: 1 });
    expect(first).toEqual({
        seq: 1,
        at: "2026-12-15T10:20:30Z",
        type: "note",
        target: "item",
        id: "a",
        round: 1,
        note: "one",
    });
    expect(second.seq).toBe(2);
    writeFileSync(store.eventsPath, readFileSync(store.eventsPath, "utf8") + '{"seq":3,"at"');
    expect(store.lastSeq()).toBe(2);
    expect(store.events(0).map((event) => event.id)).toEqual(["a", "b"]);
    expect(store.events(1).map((event) => event.seq)).toEqual([2]);
    expect(new ReviewStore(freshRoot()).events(0)).toEqual([]);

    // A writer that crashed mid-append left that partial line; the next append must not fuse onto it.
    const third = store.append({ type: "note", target: "item", id: "c", round: 1 });
    expect(third.seq).toBe(3);
    expect(store.events(0).map((event) => event.id)).toEqual(["a", "b", "c"]);
});

test("transact writes the hub change, its event and the draft clearing together", () => {
    const store = initStore(freshRoot());
    store.writeDraft("item:a", { note: "half", pins: [], option: null });
    store.writeDraft("item:b", { note: "keep", pins: [], option: null });
    const result = store.transact((hub) => {
        hub.title = "New";
        return {
            result: "done",
            event: { type: "upsert", target: "hub", id: "x", round: hub.round },
            clearDraft: "item:a",
        };
    });
    expect(result).toBe("done");
    expect(store.read().title).toBe("New");
    expect(store.events(0)).toHaveLength(1);
    expect(Object.keys(store.readDraft())).toEqual(["item:b"]);

    expect(() => store.transact(() => {
        throw new ReviewError("rejected");
    })).toThrow("rejected");
    expect(store.lastSeq()).toBe(1);
});

test("drafts round-trip, null deletes, and a malformed key is refused", () => {
    const store = initStore(freshRoot());
    expect(store.readDraft()).toEqual({});
    const draft = {
        note: "x",
        pins: [{ anchor: { kind: "point" as const, x: 0.5, y: 0.5 }, text: "pin" }],
        option: null,
    };
    store.writeDraft("decision:d1", draft);
    expect(store.readDraft()).toEqual({ "decision:d1": draft });
    store.writeDraft("decision:d1", null);
    expect(store.readDraft()).toEqual({});
    expect(() => store.writeDraft("__proto__", null)).toThrow(ReviewError);
});

test("a lock held by a dead pid or older than 30 s is taken over", () => {
    const store = initStore(freshRoot());
    writeFileSync(store.lockPath, "999999");
    store.append({ type: "note", target: "item", id: "a", round: 1 });
    expect(existsSync(store.lockPath)).toBe(false);

    writeFileSync(store.lockPath, String(process.pid));
    const old = new Date(Date.now() - 60_000);
    utimesSync(store.lockPath, old, old);
    store.append({ type: "note", target: "item", id: "b", round: 1 });
    expect(store.lastSeq()).toBe(2);
});

test("init and transact write README.md beside hub.json, leaving hub.json bytes alone", () => {
    const root = freshRoot();
    const store = initStore(root);
    const readmePath = join(store.dir, "README.md");
    expect(readFileSync(readmePath, "utf8")).toStartWith("# Demo\n");

    store.transact((hub) => {
        hub.title = "Renamed";
        hub.items.push({
            id: "a",
            name: "Alpha",
            status: "review",
            kind: "image",
            src: "shots/a.png",
            links: [],
            meta: {},
            notes: [],
            updated: "2026-12-15T10:20:30Z",
        });
        return {
            result: null,
            event: { type: "upsert", target: "hub", id: "a", round: hub.round },
        };
    });
    const readme = readFileSync(readmePath, "utf8");
    expect(readme).toStartWith("# Renamed\n");
    expect(readme).toContain("<b>Alpha</b>");
    expect(readme).toContain('<img src="../../shots/a.png"');
    expect(readFileSync(store.hubPath, "utf8")).toBe(JSON.stringify(store.read(), null, 2) + "\n");

    store.mutate((hub) => {
        hub.title = "Mutated";
    });
    expect(readFileSync(readmePath, "utf8")).toStartWith("# Mutated\n");
    expect(readdirSync(store.dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

test("the README probes the project for the png beside an html item", () => {
    const root = freshRoot();
    const store = initStore(root);
    mkdirSync(join(root, "p"));
    writeFileSync(join(root, "p", "a.png"), "");
    store.mutate((hub) => {
        hub.items.push({
            id: "a",
            name: "Page",
            status: "review",
            kind: "html",
            src: "p/a.html",
            links: [],
            meta: {},
            notes: [],
            updated: "2026-12-15T10:20:30Z",
        });
    });
    expect(readFileSync(join(store.dir, "README.md"), "utf8")).toContain('<img src="../../p/a.png"');
});

test("init on an existing hub regenerates README.md and leaves hub.json untouched", () => {
    const root = freshRoot();
    const store = initStore(root);
    store.mutate((hub) => {
        hub.title = "Changed";
    });
    const hubBefore = readFileSync(store.hubPath, "utf8");
    const readmePath = join(store.dir, "README.md");
    rmSync(readmePath);

    const again = ReviewStore.init(root, { title: "Other", lang: "en", now: FIXED });
    expect(again.created).toBe(false);
    expect(readFileSync(readmePath, "utf8")).toStartWith("# Changed\n");
    expect(readFileSync(store.hubPath, "utf8")).toBe(hubBefore);
    expect(existsSync(store.lockPath)).toBe(false);
});
