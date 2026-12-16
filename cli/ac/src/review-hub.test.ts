import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    addNote,
    answer,
    importHub,
    markRedrawn,
    pendingRevisions,
    sendRound,
    setStatus,
    upsertDecision,
    upsertGroup,
    upsertItem,
} from "./review-hub.ts";
import { kindForPath, parsePins, ReviewError } from "./review-model.ts";
import type { Hub, ItemKind } from "./review-model.ts";
import { ReviewStore } from "./review-store.ts";

const roots: string[] = [];
const STAMP = "2026-12-15T10:20:30Z";

function freshStore(): ReviewStore {
    const root = mkdtempSync(join(tmpdir(), "ac-review-"));
    roots.push(root);
    const now = (): Date => new Date("2026-12-15T10:20:30.999Z");
    return ReviewStore.init(root, { title: "Demo", lang: "en", now }).store;
}

function seed(store: ReviewStore): void {
    upsertGroup(store, { id: "screens", name: "Screens" });
    upsertItem(store, { id: "home", name: "Home", group: "screens", kind: "image", src: "shots/home.png" });
    upsertItem(store, { id: "about", name: "About", kind: "html", src: "pages/about.html", width: 1280 });
    upsertDecision(store, {
        id: "palette",
        title: "Palette",
        options: [
            { label: "Warm" },
            { label: "Cool", recommended: true },
        ],
    });
}

afterEach(() => {
    while (roots.length > 0) {
        const root = roots.pop();
        if (root !== undefined) {
            rmSync(root, { force: true, recursive: true });
        }
    }
});

test("upsertItem defaults a new item to review, appends it and logs an upsert", () => {
    const store = freshStore();
    seed(store);
    const hub = store.read();
    expect(hub.items.map((item) => item.id)).toEqual(["home", "about"]);
    expect(hub.items[0]).toEqual({
        id: "home",
        name: "Home",
        group: "screens",
        kind: "image",
        status: "review",
        src: "shots/home.png",
        links: [],
        meta: {},
        notes: [],
        updated: STAMP,
    });
    expect(store.events(0).map((event) => [event.type, event.target, event.id])).toEqual([
        ["upsert", "hub", "screens"],
        ["upsert", "item", "home"],
        ["upsert", "item", "about"],
        ["upsert", "decision", "palette"],
    ]);
});

test("an item update keeps its position, status and omitted fields, and replaces given links", () => {
    const store = freshStore();
    seed(store);
    setStatus(store, "home", "approved");
    const updated = upsertItem(store, {
        id: "home",
        name: "Home v2",
        kind: "image",
        src: "shots/home-2.png",
        links: [{ to: "about", label: "next" }],
        note: "tightened the header",
    });
    expect(updated.status).toBe("approved");
    expect(updated.group).toBe("screens");
    expect(updated.links).toEqual([{ to: "about", label: "next" }]);
    expect(updated.notes.map((note) => note.type)).toEqual(["status", "note"]);
    expect(store.read().items.map((item) => item.id)).toEqual(["home", "about"]);
});

test("upserts validate ids, groups, kinds and decision options", () => {
    const store = freshStore();
    seed(store);
    expect(() => upsertItem(store, { id: "Bad Id", name: "X", kind: "image", src: "x.png" })).toThrow(
        "id must match",
    );
    expect(() => upsertItem(store, { id: "x", name: "X", group: "nope", kind: "image", src: "x.png" })).toThrow(
        'unknown group "nope"',
    );
    expect(() => upsertDecision(store, { id: "d", title: "D", options: [{ label: "Only" }] })).toThrow(
        "options must hold at least two options",
    );
    expect(() => upsertDecision(store, {
        id: "d",
        title: "D",
        options: [
            { label: "A" },
            { label: "A" },
        ],
    })).toThrow("options labels must be unique");
    expect(store.read().items).toHaveLength(2);
});

test("approve and revise move the item status and log the answer with the round", () => {
    const store = freshStore();
    seed(store);
    store.writeDraft("item:about", { note: "typing", pins: [], option: null });
    answer(store, { target: "item", id: "home", verdict: "approved" });
    const pins = [
        {
            anchor: { kind: "element" as const, selector: "h1", x: 0.1, y: 0.2, fx: 0.5, fy: 0.5 },
            text: "bigger",
        },
    ];
    const revised = answer(store, { target: "item", id: "about", verdict: "revise", pins });
    expect(revised).toMatchObject({ status: "redo" });
    expect(store.read().items[0]?.status).toBe("approved");
    expect(store.readDraft()).toEqual({});

    const events = store.events(4);
    expect(events).toEqual([
        { seq: 5, at: STAMP, type: "answer", target: "item", id: "home", round: 1, verdict: "approved" },
        { seq: 6, at: STAMP, type: "answer", target: "item", id: "about", round: 1, verdict: "revise", pins },
    ]);
    expect(pendingRevisions(store.read())).toEqual([
        {
            item: expect.objectContaining({ id: "about" }),
            note: { at: STAMP, by: "user", type: "revise", text: "", pins, round: 1 },
        },
    ]);
});

test("a revision without a note or pin text, and a mismatched verdict, are refused without writes", () => {
    const store = freshStore();
    seed(store);
    const before = store.lastSeq();
    const emptyPin = [{ anchor: { kind: "point" as const, x: 0, y: 0 }, text: " " }];
    expect(() => answer(store, { target: "item", id: "home", verdict: "revise", pins: emptyPin })).toThrow(
        ReviewError,
    );
    expect(() => answer(store, { target: "item", id: "home", verdict: "chose", option: "Warm" })).toThrow(
        "cannot take the verdict chose",
    );
    expect(() => answer(store, { target: "decision", id: "palette", verdict: "approved" })).toThrow(
        "cannot take the verdict approved",
    );
    expect(() => answer(store, { target: "decision", id: "palette", verdict: "chose", option: "Neon" })).toThrow(
        "needs option to be one of Warm, Cool",
    );
    expect(() => answer(store, { target: "item", id: "ghost", verdict: "approved" })).toThrow('unknown item "ghost"');
    expect(store.lastSeq()).toBe(before);
    expect(store.read().items[0]?.notes).toEqual([]);
});

test("chose decides the decision; skipped records a note only when there is something to say", () => {
    const store = freshStore();
    seed(store);
    const decided = answer(store, {
        target: "decision",
        id: "palette",
        verdict: "chose",
        option: "Cool",
        note: "calmer",
    });
    expect(decided).toMatchObject({ status: "decided", chosen: "Cool" });
    expect(decided.notes[0]).toMatchObject({ by: "user", type: "chose", option: "Cool", text: "calmer" });

    answer(store, { target: "item", id: "home", verdict: "skipped" });
    answer(store, { target: "item", id: "about", verdict: "skipped", note: "later" });
    const hub = store.read();
    expect(hub.items[0]?.notes).toEqual([]);
    expect(hub.items[0]?.status).toBe("review");
    expect(hub.items[1]?.notes.map((note) => note.type)).toEqual(["skipped"]);
    expect(store.events(0).at(-3)).toMatchObject({ verdict: "chose", option: "Cool", note: "calmer" });
});

test("sendRound counts the last answer per target and opens the next round", () => {
    const store = freshStore();
    seed(store);
    answer(store, { target: "item", id: "home", verdict: "revise", note: "smaller logo" });
    answer(store, { target: "item", id: "home", verdict: "approved" });
    answer(store, { target: "item", id: "about", verdict: "skipped" });
    answer(store, { target: "decision", id: "palette", verdict: "chose", option: "Warm" });
    const closed = sendRound(store);
    expect(closed).toEqual({ round: 1, summary: { approved: 1, revise: 0, chose: 1, skipped: 1 } });
    expect(store.read().round).toBe(2);
    expect(store.events(0).at(-1)).toMatchObject({ type: "round", target: "hub", round: 1, summary: closed.summary });

    answer(store, { target: "item", id: "about", verdict: "revise", note: "again" });
    expect(sendRound(store)).toEqual({ round: 2, summary: { approved: 0, revise: 1, chose: 0, skipped: 0 } });
});

test("agent operations add typed notes and log their events", () => {
    const store = freshStore();
    seed(store);
    answer(store, { target: "item", id: "home", verdict: "revise", note: "redo" });
    const redrawn = markRedrawn(store, "home", "new crop");
    expect(redrawn.status).toBe("review");
    const noted = addNote(store, "decision", "palette", "see brand doc");
    const archived = setStatus(store, "about", "archived", "out of scope");
    expect(redrawn.notes.at(-1)).toMatchObject({ by: "agent", type: "redrawn", text: "new crop", round: 1 });
    expect(noted.notes.at(-1)).toMatchObject({ by: "agent", type: "note" });
    expect(archived.notes.at(-1)).toMatchObject({ type: "status", status: "archived", text: "out of scope" });
    expect(store.events(5).map((event) => event.type)).toEqual(["redrawn", "note", "status"]);
    expect(pendingRevisions(store.read())).toEqual([]);
    expect(() => addNote(store, "item", "home", "  ")).toThrow("note must not be empty");
});

test("importHub merges by id, keeps hub settings once populated, and logs one event", () => {
    const store = freshStore();
    seed(store);
    const doc: Hub = {
        version: 1,
        title: "Imported",
        lang: "tr",
        round: 7,
        groups: [],
        items: [
            {
                id: "home",
                name: "Home imported",
                kind: "video",
                status: "planned",
                src: "clips/home.mp4",
                links: [],
                meta: { source: "figma" },
                notes: [],
                updated: STAMP,
            },
            {
                id: "faq",
                name: "FAQ",
                kind: "markdown",
                status: "review",
                src: "docs/faq.md",
                links: [],
                meta: {},
                notes: [],
                updated: STAMP,
            },
        ],
        decisions: [],
    };
    expect(importHub(store, doc)).toEqual({ groups: 0, items: 2, decisions: 0 });
    const hub = store.read();
    expect([hub.title, hub.lang, hub.round]).toEqual(["Demo", "en", 1]);
    expect(hub.items.map((item) => item.id)).toEqual(["home", "about", "faq"]);
    expect(hub.items[0]).toMatchObject({ kind: "video", group: undefined, meta: { source: "figma" } });
    expect(store.events(0).at(-1)).toMatchObject({ type: "upsert", target: "hub", id: "import" });

    const empty = freshStore();
    importHub(empty, doc);
    expect(empty.read()).toMatchObject({ title: "Imported", lang: "tr", round: 7 });
    expect(() => importHub(empty, { ...doc, version: 2 })).toThrow("import: version must be 1");
});

test("a page pin needs a whole page number from 1", () => {
    expect(parsePins([{ anchor: { kind: "page", page: 2 }, text: "typo" }], "pins")).toEqual([
        { anchor: { kind: "page", page: 2 }, text: "typo" },
    ]);
    expect(() => parsePins([{ anchor: { kind: "page", page: 0 }, text: "x" }], "pins")).toThrow(
        "pins[0].anchor.page must be a whole page number from 1",
    );
    expect(() => parsePins([{ anchor: { kind: "page", page: 1.5 }, text: "x" }], "pins")).toThrow(ReviewError);
});

test("a page pin past the last page the counter reads is refused without writes", () => {
    const store = freshStore();
    upsertItem(store, { id: "deck", name: "Deck", kind: "pdf", src: "deck.pdf" });
    const page = (n: number) => [{ anchor: { kind: "page" as const, page: n }, text: "typo" }];
    const twoPages = () => 2;
    const before = store.lastSeq();

    expect(() => answer(store, { target: "item", id: "deck", verdict: "revise", pins: page(3) }, twoPages)).toThrow(
        'page 3 is past the last page of item "deck" (2)',
    );
    expect(store.lastSeq()).toBe(before);
    expect(answer(store, { target: "item", id: "deck", verdict: "revise", pins: page(2) }, twoPages).status)
        .toBe("redo");
    expect(answer(store, { target: "item", id: "deck", verdict: "revise", pins: page(99) }).status).toBe("redo");
});

test("a src, still or version inside .git, .ac or a .env file is refused", () => {
    const store = freshStore();
    expect(() => upsertItem(store, { id: "e", name: "E", kind: "text", src: ".env" })).toThrow(
        "src must not point into .git, .ac (outside .ac/design) or a .env file",
    );
    expect(() => upsertItem(store, { id: "h", name: "H", kind: "text", src: ".ac/review/hub.json" })).toThrow(
        ReviewError,
    );
    expect(() => upsertItem(store, {
        id: "v",
        name: "V",
        kind: "image",
        src: "a.png",
        versions: [{ label: "v1", src: "config/.ENV.local" }],
    })).toThrow("versions[0].src must not point into .git, .ac (outside .ac/design) or a .env file");
    expect(() => upsertItem(store, { id: "d", name: "D", kind: "image", src: "./a.png" })).toThrow(
        'src must be a normalized path, with no empty or "." segment',
    );
    expect(() => upsertItem(store, { id: "s", name: "S", kind: "image", src: "a\ud800.png" })).toThrow(
        "src must be valid Unicode text",
    );
    expect(store.read().items).toEqual([]);
});

test("an option carries its own artifact, validated like the decision's, and .ac/design is the one .ac folder", () => {
    const store = freshStore();
    const decision = upsertDecision(store, {
        id: "home",
        title: "Home",
        width: 390,
        options: [
            { label: "A", kind: "html", src: ".ac/design/screens/a.html" },
            { label: "B", note: "dense" },
        ],
    });
    const withSrc = (src: string, kind?: ItemKind): void => {
        upsertDecision(store, {
            id: "x",
            title: "X",
            options: [
                { label: "A", kind, src },
                { label: "B" },
            ],
        });
    };

    expect(decision.options).toEqual([
        { label: "A", kind: "html", src: ".ac/design/screens/a.html" },
        { label: "B", note: "dense" },
    ]);
    expect(() => withSrc(".ac/review/hub.json", "text"))
        .toThrow("options[0].src must not point into .git, .ac (outside .ac/design) or a .env file");
    expect(() => withSrc(".ac/state/run.json", "text")).toThrow(ReviewError);
    expect(() => withSrc(".AC/review/server.json", "text")).toThrow(ReviewError);
    expect(() => withSrc("a/.ac/design/a.html", "html")).toThrow(ReviewError);
    expect(() => withSrc("../outside.html", "html"))
        .toThrow("options[0].src must be a project-relative path inside the project");
    expect(() => withSrc("a.html")).toThrow("options[0].kind is required with a src");
    expect(store.read().decisions.map((entry) => entry.id)).toEqual(["home"]);
    expect(() => upsertItem(store, { id: "screen", name: "S", kind: "html", src: ".ac/design/screens/a.html" }))
        .not.toThrow();
});

test("updating options keeps each stored option's artifact when its label stays and no src is given", () => {
    const store = freshStore();
    upsertDecision(store, {
        id: "home",
        title: "Home",
        options: [
            { label: "A", kind: "html", src: "a.html", width: 1280 },
            { label: "B", kind: "image", src: "b.png" },
        ],
    });

    const updated = upsertDecision(store, {
        id: "home",
        title: "Home",
        options: [
            { label: "A", note: "calm" },
            { label: "B", kind: "image", src: "b2.png" },
            { label: "C" },
        ],
    });

    expect(updated.options).toEqual([
        { label: "A", note: "calm", kind: "html", src: "a.html", width: 1280 },
        { label: "B", kind: "image", src: "b2.png" },
        { label: "C" },
    ]);
});

test("kindForPath maps each rendered extension and nothing else", () => {
    expect(kindForPath("docs/scene-1.FOUNTAIN")).toBe("text");
    expect(kindForPath("audio/vo.m4a")).toBe("audio");
    expect(kindForPath("deck.pdf")).toBe("pdf");
    expect(kindForPath("brief.docx")).toBeUndefined();
    expect(kindForPath("Makefile")).toBeUndefined();
});

test("an item may be a markdown description alone, but never nothing", () => {
    const store = freshStore();
    const spec = upsertItem(store, {
        id: "age-refused",
        name: "Age limit",
        status: "planned",
        body: "Info template. Title: you need to be 16.",
    });
    expect(spec).toMatchObject({ status: "planned", body: "Info template. Title: you need to be 16." });
    expect(spec.src).toBeUndefined();
    expect(() => upsertItem(store, { id: "empty", name: "Empty" })).toThrow("needs a src, a body, or both");
    expect(() => upsertItem(store, { id: "half", name: "Half", src: "a.png" })).toThrow("kind is required with a src");
    expect(() => upsertItem(store, { id: "still", name: "Still", body: "x", still: "a.png" }))
        .toThrow("src is required with a kind or a still");
});

test("a decision can show an artifact and an item keeps its earlier versions", () => {
    const store = freshStore();
    const decision = upsertDecision(store, {
        id: "dock",
        title: "Where does the assistant sit?",
        kind: "html",
        src: "designs/dock-variants.html",
        options: [
            { label: "A" },
            { label: "B" },
        ],
    });
    const item = upsertItem(store, {
        id: "today",
        name: "Today",
        kind: "image",
        src: "designs/today-v3.png",
        versions: [
            { label: "v1", src: "designs/today-v1.png", note: "Wrong sentence." },
            { label: "v2", src: "designs/today-v2.png" },
        ],
    });
    expect(decision).toMatchObject({ kind: "html", src: "designs/dock-variants.html" });
    expect(item.versions?.map((version) => version.label)).toEqual(["v1", "v2"]);
    expect(() => upsertItem(store, {
        id: "bad",
        name: "Bad",
        body: "x",
        versions: [{ label: "v1", src: "../outside.png" }],
    })).toThrow(ReviewError);
});

test("a decided decision may record its choice without options; an open one needs two", () => {
    const store = freshStore();
    const recorded = importHub(store, {
        version: 1,
        title: "Demo",
        lang: "en",
        round: 1,
        groups: [],
        items: [],
        decisions: [
            {
                id: "direction",
                title: "Visual direction: A",
                status: "decided",
                options: [],
                notes: [],
                updated: STAMP,
            },
        ],
    });
    expect(recorded.decisions).toBe(1);
    expect(() => upsertDecision(store, { id: "lonely", title: "One?", options: [{ label: "Only" }] }))
        .toThrow("must hold at least two options");
    expect(() => upsertDecision(store, { id: "none", title: "None?", options: [] }))
        .toThrow("must hold at least two options");
});
