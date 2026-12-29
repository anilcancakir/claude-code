import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatPin, formatReviewEvent } from "./review-cli.ts";
import { addNote, answer, sendRound, upsertDecision, upsertGroup, upsertItem } from "./review-hub.ts";
import type { Pin, ReviewEvent } from "./review-model.ts";
import { ReviewStore } from "./review-store.ts";

// End to end through `src/index.ts`, the way lease.test.ts and pr-watch-cli.test.ts run their commands.
const INDEX = join(dirname(fileURLToPath(import.meta.url)), "index.ts");

const ELEMENT_PIN: Pin = {
    anchor: { kind: "element", selector: ".hero h1", x: 0.19, y: 0.31, fx: 0.5, fy: 0.5 },
    text: "hide the target label",
};
const TIME_PIN: Pin = {
    anchor: { kind: "time", t: 12.4 },
    text: "cut here",
};

let root: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ac-review-cli-"));
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

function review(args: string[], cwd?: string) {
    const result = Bun.spawnSync([process.execPath, INDEX, "review", ...args], { cwd });
    return {
        code: result.exitCode,
        out: result.stdout.toString(),
        err: result.stderr.toString(),
    };
}

function seedHub(): ReviewStore {
    return ReviewStore.init(root, { title: "Seed", lang: "en" }).store;
}

function addWelcome(store: ReviewStore): void {
    upsertItem(store, {
        id: "welcome",
        name: "Welcome",
        kind: "html",
        src: "designs/g1-welcome.html",
    });
}

describe("ac review init", () => {
    test("creates the hub, then reports it as existing", () => {
        const first = review(["init", "--dir", root, "--title", "Demo"]);
        const second = review(["init", "--dir", root]);

        expect(first.code).toBe(0);
        expect(first.out).toBe(`review hub ready: ${join(root, ".ac", "review")} (created; gitignore absent)\n`);
        expect(second.out).toContain("(existing; gitignore absent)");
        expect(new ReviewStore(root).read().title).toBe("Demo");
    });

    test("titles the hub after the project folder by default and rejects an unknown language", () => {
        review(["init", "--dir", root]);
        const bad = review(["init", "--dir", root, "--lang", "de"]);

        expect(new ReviewStore(root).read().title).toBe(basename(root));
        expect(bad.code).toBe(1);
        expect(bad.err).toBe("--lang must be one of en, tr\n");
    });
});

describe("ac review add", () => {
    beforeEach(() => {
        seedHub();
        mkdirSync(join(root, "designs"));
        writeFileSync(join(root, "designs", "g1-welcome.html"), "<h1>hi</h1>");
        writeFileSync(join(root, "designs", "still.png"), "png");
    });

    test("adds, then updates, an item with links, meta and a note", () => {
        review(["group", "g1", "--dir", root, "--name", "Onboarding"]);
        const added = review([
            "add", "welcome", "--dir", root, "--name", "Welcome", "--kind", "html",
            "--src", "designs/g1-welcome.html", "--still", "./designs/still.png", "--group", "g1",
            "--width", "390", "--link", "nav=See nav", "--meta", "owner=ada=lovelace", "--note", "first draft",
        ]);
        const updated = review([
            "add", "welcome", "--dir", root, "--name", "Welcome v2", "--kind", "html",
            "--src", "designs/g1-welcome.html", "--status", "planned",
        ]);
        const item = new ReviewStore(root).read().items[0];

        expect(added.out).toBe("added welcome (review)\n");
        expect(updated.out).toBe("updated welcome (planned)\n");
        expect(item?.name).toBe("Welcome v2");
        expect(item?.still).toBe("designs/still.png");
        expect(item?.width).toBe(390);
        expect(item?.links).toEqual([{ to: "nav", label: "See nav" }]);
        expect(item?.meta).toEqual({ owner: "ada=lovelace" });
        expect(item?.notes.map((note) => note.text)).toEqual(["first draft"]);
    });

    test("a link names its control after `::`, and `link` sets one link without restating the others", () => {
        review([
            "add", "you", "--dir", root, "--name", "You", "--body", "Height and weight.",
            "--link", "face=Continue::Devam", "--link", "why=Nothing entered",
        ]);
        const set = review(["link", "you", "why=Nothing entered::css:.next", "--dir", root]);
        const added = review(["link", "you", "back=Back", "--dir", root]);
        const shown = review(["show", "you", "--dir", root]);
        const unknown = review(["link", "ghost", "back=Back", "--dir", root]);

        expect(set.out).toBe("updated link you -> why\n");
        expect(added.out).toBe("added link you -> back\n");
        expect(new ReviewStore(root).read().items[0]?.links).toEqual([
            { to: "face", label: "Continue", control: "Devam" },
            { to: "why", label: "Nothing entered", control: "css:.next" },
            { to: "back", label: "Back" },
        ]);
        expect(shown.out).toContain("link face: Continue [Devam]\n");
        expect(unknown.err).toBe("unknown item \"ghost\"\n");
    });

    test("needs --name for a new item only; drawing a planned item without --status sends it to review", () => {
        const nameless = review(["add", "plan", "--dir", root, "--body", "A planned screen."]);
        review(["add", "plan", "--dir", root, "--name", "Plan", "--body", "A planned screen.", "--status", "planned"]);
        review(["add", "plan", "--dir", root, "--brief", "Still words only."]);
        const stillPlanned = new ReviewStore(root).read().items[0]?.status;
        const drawn = review(["add", "plan", "--dir", root, "--src", "designs/g1-welcome.html"]);
        const item = new ReviewStore(root).read().items[0];

        expect(stillPlanned).toBe("planned");

        expect(nameless.err).toBe("a new item needs --name\n");
        expect(drawn.out).toBe("updated plan (review)\n");
        expect(item?.name).toBe("Plan");
        expect(item?.src).toBe("designs/g1-welcome.html");
    });

    test("fails with one stderr line when --src names no file", () => {
        const result = review([
            "add", "ghost", "--dir", root, "--name", "Ghost", "--kind", "image", "--src", "designs/missing.png",
        ]);

        expect(result.code).toBe(1);
        expect(result.out).toBe("");
        expect(result.err).toStartWith("--src file not found: designs/missing.png");
    });

    test("fails when --src leaves the project", () => {
        const result = review([
            "add", "ghost", "--dir", root, "--name", "Ghost", "--kind", "image", "--src", "../outside.png",
        ]);

        expect(result.code).toBe(1);
        expect(result.err).toContain("--src must name a file inside the project");
    });

    test("fails on a malformed --meta pair and an unknown kind", () => {
        const base = ["add", "x", "--dir", root, "--name", "X", "--src", "designs/still.png"];

        const meta = review([...base, "--kind", "image", "--meta", "novalue"]);

        expect(meta.err).toContain("--meta must look like key=value");
        expect(review([...base, "--kind", "gif"]).err)
            .toBe("--kind must be one of image, html, video, audio, markdown, text, pdf\n");
    });

    test("keeps earlier files with --previous and describes a file-less item with --body", () => {
        writeFileSync(join(root, "designs", "today-v1.png"), "png");

        const added = review([
            "add", "today", "--dir", root, "--name", "Today", "--src", "designs/still.png",
            "--previous", "v1=designs/today-v1.png",
        ]);
        review(["add", "goal", "--dir", root, "--name", "Goal", "--body", "Question template.", "--status", "planned"]);
        const neither = review(["add", "ghost", "--dir", root, "--name", "Ghost"]);
        const [today, goal] = new ReviewStore(root).read().items;

        expect(added.out).toBe("added today (review)\n");
        expect(today?.versions).toEqual([{ label: "v1", src: "designs/today-v1.png" }]);
        expect(goal).toMatchObject({ body: "Question template.", status: "planned" });
        expect(goal?.src).toBeUndefined();
        expect(neither.err).toBe("a new item needs --src, --body, or both\n");
    });

    test("infers the kind from the --src extension and asks for it when the extension says nothing", () => {
        writeFileSync(join(root, "designs", "scene-1.fountain"), "INT. KITCHEN - DAY");
        writeFileSync(join(root, "designs", "voice.m4a"), "m4a");
        writeFileSync(join(root, "designs", "brief.docx"), "docx");

        review(["add", "scene", "--dir", root, "--name", "Scene 1", "--src", "designs/scene-1.fountain"]);
        review(["add", "voice", "--dir", root, "--name", "Voice", "--src", "designs/voice.m4a"]);
        const unknown = review(["add", "brief", "--dir", root, "--name", "Brief", "--src", "designs/brief.docx"]);

        expect(new ReviewStore(root).read().items.map((item) => item.kind)).toEqual(["text", "audio"]);
        expect(unknown.code).toBe(1);
        expect(unknown.err).toStartWith("--kind is required: the extension of designs/brief.docx implies none");
    });

    test("refuses a --src inside .git, .ac or a .env file", () => {
        writeFileSync(join(root, ".env"), "KEY=1");
        const result = review(["add", "e", "--dir", root, "--name", "E", "--kind", "text", "--src", ".env"]);

        expect(result.code).toBe(1);
        expect(result.err).toBe("src must not point into .git, .ac (outside .ac/design) or a .env file\n");
        expect(new ReviewStore(root).read().items).toEqual([]);
    });
});

describe("ac review decision", () => {
    beforeEach(() => {
        seedHub();
    });

    test("stores options with notes and marks the recommended one", () => {
        const result = review([
            "decision", "nav", "--dir", root, "--title", "Which nav?",
            "--option", "Tabs::fast to reach", "--option", "Drawer", "--recommend", "Drawer",
        ]);
        const decision = new ReviewStore(root).read().decisions[0];

        expect(result.out).toBe("added decision nav (open)\n");
        expect(decision?.options).toEqual([
            { label: "Tabs", note: "fast to reach" },
            { label: "Drawer", recommended: true },
        ]);
    });

    test("--option-src gives options their own file, kept on an update without it, and show prints it", () => {
        const screens = join(root, ".ac", "design", "screens");
        mkdirSync(screens, { recursive: true });
        for (const name of ["a.html", "b.html", "c.png"]) {
            writeFileSync(join(screens, name), name);
        }
        const added = review([
            "decision", "home-variant", "--dir", root, "--title", "Home", "--width", "390",
            "--option", "A::calm", "--option", "B::dense", "--option", "C::bold",
            "--option-src", "A::.ac/design/screens/a.html", "--option-src", "B::.ac/design/screens/b.html",
        ]);
        const restated = review([
            "decision", "home-variant", "--dir", root, "--title", "Home",
            "--option", "A::calmer", "--option", "B::dense", "--option", "C::bold", "--recommend", "A",
        ]);
        const attached = review([
            "decision", "home-variant", "--dir", root, "--title", "Home",
            "--option-src", "C::.ac/design/screens/c.png",
        ]);
        const decision = new ReviewStore(root).read().decisions[0];
        const shown = review(["show", "home-variant", "--dir", root]).out.split("\n");

        expect([added.out, restated.out, attached.out]).toEqual([
            "added decision home-variant (open)\n",
            "updated decision home-variant (open)\n",
            "updated decision home-variant (open)\n",
        ]);
        expect(decision?.width).toBe(390);
        expect(decision?.options).toEqual([
            { label: "A", note: "calmer", recommended: true, kind: "html", src: ".ac/design/screens/a.html" },
            { label: "B", note: "dense", kind: "html", src: ".ac/design/screens/b.html" },
            { label: "C", note: "bold", kind: "image", src: ".ac/design/screens/c.png" },
        ]);
        expect(shown).toContain("option A [html .ac/design/screens/a.html] (recommended): calmer");
        expect(shown).toContain("option C [image .ac/design/screens/c.png]: bold");
    });

    test("--option-src fails on a label no option has, a missing file and a malformed pair", () => {
        writeFileSync(join(root, "a.html"), "a");
        const base = ["decision", "nav", "--dir", root, "--title", "Nav?", "--option", "Tabs", "--option", "Drawer"];

        const unknown = review([...base, "--option-src", "Rail::a.html"]);
        const missing = review([...base, "--option-src", "Tabs::gone.html"]);
        const malformed = review([...base, "--option-src", "Tabs=a.html"]);

        expect(unknown.code).toBe(1);
        expect(unknown.err).toBe('--option-src names no option "Rail"; the options are Tabs, Drawer\n');
        expect(missing.err).toStartWith("--option-src file not found: gone.html");
        expect(malformed.err).toBe('--option-src must look like label::path, got "Tabs=a.html"\n');
        expect(new ReviewStore(root).read().decisions).toEqual([]);
    });

    test("rejects a --recommend that is no label", () => {
        const result = review([
            "decision", "nav", "--dir", root, "--title", "Which nav?",
            "--option", "Tabs", "--option", "Drawer", "--recommend", "Rail",
        ]);

        expect(result.code).toBe(1);
        expect(result.err).toBe("--recommend must be one of Tabs, Drawer\n");
    });
});

describe("ac review redrawn, note and status", () => {
    test("each reports and records its change", () => {
        const store = seedHub();
        addWelcome(store);
        answer(store, { target: "item", id: "welcome", verdict: "revise", note: "smaller title" });

        const status = review(["status", "welcome", "planned", "--dir", root, "--note", "later"]);
        const note = review(["note", "welcome", "--dir", root, "--text", "checking"]);
        const redrawn = review(["redrawn", "welcome", "--dir", root, "--note", "title is smaller"]);
        const bad = review(["status", "welcome", "done", "--dir", root]);

        expect(status.out).toBe("welcome -> planned\n");
        expect(note.out).toBe("noted item:welcome\n");
        expect(redrawn.out).toBe("welcome back in review\n");
        expect(bad.err).toBe("status must be one of planned, review, redo, approved, archived\n");
        expect(store.read().items[0]?.status).toBe("review");
    });
});

describe("ac review list and show", () => {
    function seedRevision(): ReviewStore {
        const store = seedHub();
        addWelcome(store);
        upsertItem(store, { id: "about", name: "About", kind: "image", src: "designs/about.png", status: "approved" });
        upsertDecision(store, {
            id: "nav",
            title: "Which nav?",
            options: [{ label: "Tabs" }, { label: "Drawer" }],
        });
        answer(store, {
            target: "item",
            id: "welcome",
            verdict: "revise",
            note: "make the title smaller\nand bolder",
            pins: [ELEMENT_PIN, TIME_PIN],
        });
        answer(store, { target: "decision", id: "nav", verdict: "chose", option: "Tabs" });
        return store;
    }

    test("list prints each pending revision with its note and pins, then the summary line", () => {
        seedRevision();
        const result = review(["list", "--dir", root]);

        expect(result.out).toBe([
            "redo welcome (html designs/g1-welcome.html) round 1",
            "  note: make the title smaller and bolder",
            "  pin 1 element .hero h1 at (0.19, 0.31): hide the target label",
            "  pin 2 time 12.4s: cut here",
            "items: review 0, redo 1, approved 1, planned 0, archived 0; decisions: open 0, decided 1; round 1",
            "",
        ].join("\n"));
    });

    test("list names an item described only by its body as a spec", () => {
        const store = seedHub();
        upsertItem(store, { id: "plan", name: "Plan", body: "Three steps." });
        answer(store, { target: "item", id: "plan", verdict: "revise", note: "add a fourth" });

        expect(review(["list", "--dir", root]).out).toStartWith("redo plan (spec) round 1\n  note: add a fourth\n");
    });

    test("list --status lists that status and --json prints items with the hub counts", () => {
        seedRevision();
        const approved = review(["list", "--dir", root, "--status", "approved"]);
        const json = JSON.parse(review(["list", "--dir", root, "--json"]).out);

        expect(approved.out).toStartWith("approved about (image designs/about.png)\nitems: ");
        expect(json.items.map((item: { id: string }) => item.id)).toEqual(["welcome"]);
        expect(json.hub).toEqual({
            round: 1,
            counts: {
                items: { review: 0, redo: 1, approved: 1, planned: 0, archived: 0 },
                decisions: { open: 0, decided: 1 },
            },
        });
    });

    test("show prints the item with its notes history oldest first, and a decision by id", () => {
        seedRevision();
        const store = new ReviewStore(root);
        addNote(store, "item", "welcome", "on it");
        const item = review(["show", "welcome", "--dir", root]).out.split("\n");
        const decision = review(["show", "nav", "--dir", root]).out;

        expect(item[0]).toBe("item welcome: Welcome");
        expect(item).toContain("status: redo");
        expect(item).toContain("notes (2):");
        const revise = item.findIndex((line) => / user revise round 1: make the title smaller/.test(line));
        const agent = item.findIndex((line) => / agent note round 1: on it$/.test(line));
        expect(revise).toBeGreaterThan(0);
        expect(agent).toBeGreaterThan(revise);
        expect(item[revise + 1]).toBe("    pin 1 element .hero h1 at (0.19, 0.31): hide the target label");
        expect(decision).toContain("decision nav: Which nav?");
        expect(decision).toContain("chosen: Tabs");
        expect(decision).toMatch(/ user chose option "Tabs" round 1:/);
    });

    test("show --json prints the entity and an unknown id fails", () => {
        seedRevision();
        const json = JSON.parse(review(["show", "welcome", "--dir", root, "--json"]).out);
        const missing = review(["show", "nope", "--dir", root]);

        expect(json.status).toBe("redo");
        expect(missing.code).toBe(1);
        expect(missing.err).toBe('unknown item or decision "nope"\n');
    });

    test("every command fails with the init hint when the project has no hub", () => {
        const result = review(["list", "--dir", root]);

        expect(result.code).toBe(1);
        expect(result.err).toContain("run `ac review init`");
    });
});

describe("ac review import", () => {
    test("merges a hub file given relative to the cwd and prints the counts", () => {
        seedHub();
        const doc = {
            version: 1,
            title: "Imported",
            lang: "en",
            round: 1,
            groups: [{ id: "g1", name: "One" }],
            items: [{
                id: "welcome",
                name: "Welcome",
                group: "g1",
                kind: "html",
                status: "planned",
                src: "a.html",
                links: [],
                meta: {},
                notes: [],
                updated: "2026-01-01T00:00:00Z",
            }],
            decisions: [],
        };
        writeFileSync(join(root, "doc.json"), JSON.stringify(doc));
        const result = review(["import", "doc.json", "--dir", root], root);
        const missing = review(["import", "nope.json", "--dir", root], root);

        expect(result.out).toBe("imported 1 groups, 1 items, 0 decisions\n");
        expect(new ReviewStore(root).read().items.map((item) => item.id)).toEqual(["welcome"]);
        expect(missing.code).toBe(1);
        expect(missing.err).toStartWith("import file not found:");
    });

    test("refuses a document whose src points into .ac", () => {
        seedHub();
        const doc = {
            version: 1,
            title: "Imported",
            lang: "en",
            round: 1,
            groups: [],
            items: [{
                id: "state",
                name: "State",
                kind: "text",
                status: "review",
                src: ".ac/review/hub.json",
                links: [],
                meta: {},
                notes: [],
                updated: "2026-01-01T00:00:00Z",
            }],
            decisions: [],
        };
        writeFileSync(join(root, "doc.json"), JSON.stringify(doc));
        const result = review(["import", "doc.json", "--dir", root], root);

        expect(result.code).toBe(1);
        expect(result.err).toBe(
            "import: items[0].src must not point into .git, .ac (outside .ac/design) or a .env file\n",
        );
    });
});

describe("formatPin", () => {
    test("labels each anchor kind and keeps the position to two decimals", () => {
        expect(formatPin(ELEMENT_PIN, 1)).toBe("pin1 element .hero h1 (0.19,0.31): hide the target label");
        expect(formatPin(TIME_PIN, 2)).toBe("pin2 time 12.4s: cut here");
        expect(formatPin({ anchor: { kind: "time", t: 3, x: 0.5, y: 0.2 }, text: "a" }, 3))
            .toBe("pin3 time 3s (0.50,0.20): a");
        expect(formatPin({ anchor: { kind: "point", x: 1, y: 0 }, text: "dot" }, 1))
            .toBe("pin1 point (1.00,0.00): dot");
        expect(formatPin({
            anchor: { kind: "quote", exact: "exact text", prefix: "", suffix: "", start: 0 },
            text: "line one\nline two",
        }, 4)).toBe('pin4 quote "exact text": line one line two');
        expect(formatPin({ anchor: { kind: "page", page: 3 }, text: "typo" }, 5)).toBe("pin5 page 3: typo");
    });
});

describe("formatReviewEvent", () => {
    const base = { at: "2026-01-01T00:00:00Z", round: 3 };

    test.each<[string, Omit<ReviewEvent, "at" | "round">, string]>([
        [
            "an approval without a note",
            { seq: 12, type: "answer", target: "item", id: "welcome", verdict: "approved" },
            "#12 APPROVED item:welcome round:3",
        ],
        [
            "an approval with a note",
            { seq: 12, type: "answer", target: "item", id: "welcome", verdict: "approved", note: "nice" },
            "#12 APPROVED item:welcome round:3 | nice",
        ],
        [
            "a revision with a multi-line note and pins",
            {
                seq: 13,
                type: "answer",
                target: "item",
                id: "welcome",
                verdict: "revise",
                note: "smaller\ntitle",
                pins: [ELEMENT_PIN, TIME_PIN],
            },
            "#13 REVISE item:welcome round:3 | smaller title"
            + " | pin1 element .hero h1 (0.19,0.31): hide the target label | pin2 time 12.4s: cut here",
        ],
        [
            "a choice",
            { seq: 14, type: "answer", target: "decision", id: "nav", verdict: "chose", option: "Tabs", note: "ok" },
            "#14 CHOSE decision:nav round:3 | option: Tabs | ok",
        ],
        [
            "a skip",
            { seq: 15, type: "answer", target: "item", id: "x", verdict: "skipped" },
            "#15 SKIPPED item:x round:3",
        ],
        [
            "a round",
            {
                seq: 16,
                type: "round",
                target: "hub",
                id: "round",
                summary: { approved: 5, revise: 2, chose: 1, skipped: 0 },
            },
            "#16 ROUND 3 sent | approved 5, revise 2, chose 1, skipped 0",
        ],
        [
            "a redraw",
            { seq: 17, type: "redrawn", target: "item", id: "welcome", note: "title\nsmaller" },
            "#17 REDRAWN item:welcome | title smaller",
        ],
        [
            "an agent note",
            { seq: 18, type: "note", target: "item", id: "x", note: "checking" },
            "#18 NOTE item:x | checking",
        ],
        [
            "a status change",
            { seq: 19, type: "status", target: "item", id: "x", status: "planned" },
            "#19 STATUS item:x -> planned",
        ],
        [
            "an upsert",
            { seq: 20, type: "upsert", target: "item", id: "x" },
            "#20 UPSERT item:x",
        ],
    ])("formats %s as one line", (_name, event, expected) => {
        const line = formatReviewEvent({ ...base, ...event });

        expect(line).toBe(expected);
        expect(line).not.toContain("\n");
    });
});

describe("ac review watch", () => {
    test("prints the user's answers and the round line, skips the agent's events, then exits 0", async () => {
        const store = seedHub();
        addWelcome(store);
        const proc = Bun.spawn(
            [process.execPath, INDEX, "review", "watch", "--dir", root, "--until-round", "--interval", "50"],
            { stdout: "pipe", stderr: "pipe" },
        );
        const reader = proc.stdout.getReader();
        const decoder = new TextDecoder();
        let out = "";
        const readUntil = async (done: (text: string) => boolean): Promise<void> => {
            while (!done(out)) {
                const chunk = await reader.read();
                if (chunk.done) {
                    return;
                }
                out += decoder.decode(chunk.value, { stream: true });
            }
        };

        await readUntil((text) => text.includes("\n"));
        addNote(store, "item", "welcome", "agent chatter");
        answer(store, {
            target: "item",
            id: "welcome",
            verdict: "revise",
            note: "make the title smaller",
            pins: [ELEMENT_PIN, TIME_PIN],
        });
        sendRound(store);
        await readUntil(() => false);
        const code = await proc.exited;

        expect(out.split("\n").filter((line) => line !== "")).toEqual([
            `WATCH hub=${join(root, ".ac", "review")} after=1 url=none`,
            "#3 REVISE item:welcome round:1 | make the title smaller"
            + " | pin1 element .hero h1 (0.19,0.31): hide the target label | pin2 time 12.4s: cut here",
            "#4 ROUND 1 sent | approved 0, revise 1, chose 0, skipped 0",
        ]);
        expect(code).toBe(0);
    }, 10_000);

    test("a log that shrinks under the watch prints RESET and the answers that follow", async () => {
        const store = seedHub();
        addWelcome(store);
        addNote(store, "item", "welcome", "one");
        addNote(store, "item", "welcome", "two");
        const proc = Bun.spawn(
            [process.execPath, INDEX, "review", "watch", "--dir", root, "--until-round", "--interval", "50"],
            { stdout: "pipe", stderr: "pipe" },
        );
        const reader = proc.stdout.getReader();
        const decoder = new TextDecoder();
        let out = "";
        while (!out.includes("\n")) {
            const chunk = await reader.read();
            out += decoder.decode(chunk.value, { stream: true });
        }
        // What a checkout to an older commit does to the committed log.
        const [firstEvent] = readFileSync(store.eventsPath, "utf8").split("\n");
        writeFileSync(store.eventsPath, `${firstEvent}\n`);
        await Bun.sleep(200);
        answer(store, { target: "item", id: "welcome", verdict: "approved" });
        sendRound(store);
        for (;;) {
            const chunk = await reader.read();
            if (chunk.done) {
                break;
            }
            out += decoder.decode(chunk.value, { stream: true });
        }

        expect(out.split("\n").slice(1, -1)).toEqual([
            "RESET seq=1 (events.jsonl shrank below 3; watching from its new end)",
            "#2 APPROVED item:welcome round:1",
            "#3 ROUND 1 sent | approved 1, revise 0, chose 0, skipped 0",
        ]);
        expect(await proc.exited).toBe(0);
    }, 10_000);

    test("--all with --after replays the agent's events too", () => {
        const store = seedHub();
        upsertGroup(store, { id: "g1", name: "One" });
        addWelcome(store);
        addNote(store, "item", "welcome", "hello");
        sendRound(store);
        const result = review(["watch", "--dir", root, "--after", "1", "--all", "--until-round", "--interval", "50"]);

        expect(result.code).toBe(0);
        expect(result.out.split("\n").slice(1, -1)).toEqual([
            "#2 UPSERT item:welcome",
            "#3 NOTE item:welcome | hello",
            "#4 ROUND 1 sent | approved 0, revise 0, chose 0, skipped 0",
        ]);
    }, 10_000);
});

describe("ac review serve", () => {
    test("review --help lists every subcommand and serve --help the flags", () => {
        const help = review(["--help"]).out;
        const serve = review(["serve", "--help"]).out;

        for (const name of [
            "init", "group", "add", "decision", "redrawn", "note", "status", "import", "list", "show", "serve", "watch",
        ]) {
            expect(help).toMatch(new RegExp(`^  ${name}[ \\n]`, "m"));
        }
        for (const flag of ["--port", "--open", "--detach"]) {
            expect(serve).toContain(flag);
        }
    });

    test("--detach starts one background server and a second call reports it as already running", () => {
        seedHub();
        const first = review(["serve", "--dir", root, "--detach", "--port", "0"]);
        const pid = /pid=(\d+)/.exec(first.out)?.[1];
        try {
            expect(first.code).toBe(0);
            expect(first.out).toMatch(/^SERVE url=http:\/\/127\.0\.0\.1:\d+\/ pid=\d+ root=.* seq=0\n$/);
            const second = review(["serve", "--dir", root, "--detach", "--port", "0"]);
            expect(second.out).toMatch(/^ALREADY url=http:\/\/127\.0\.0\.1:\d+\/ pid=\d+ seq=0\n$/);
            expect(second.out).toContain(`pid=${pid}`);
        } finally {
            if (pid !== undefined) {
                process.kill(Number(pid), "SIGTERM");
            }
        }
    }, 15_000);
});
