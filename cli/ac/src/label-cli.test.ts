import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { crc32 } from "./design-shot.ts";
import { LabelStore } from "./label-store.ts";

// End to end through `src/index.ts`, the way review-cli.test.ts runs its commands.
const INDEX = join(dirname(fileURLToPath(import.meta.url)), "index.ts");

// Every command is a process of its own, and the loop test runs over a dozen of them.
setDefaultTimeout(60_000);

const TASK = {
    title: "Lanes",
    lang: "en",
    guide: "Guide",
    fields: [
        { id: "ok", label: "Ok", type: "boolean" },
        { id: "car", label: "Car", type: "box", options: ["car"] },
    ],
};

let root: string;

beforeEach(() => {
    // Real path, because the CLI compares it with the working directory it sees.
    root = realpathSync(mkdtempSync(join(tmpdir(), "ac-label-cli-")));
    writeFileSync(join(root, "task.json"), JSON.stringify(TASK));
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

function label(...args: string[]) {
    const result = Bun.spawnSync([process.execPath, INDEX, "label", ...args], { cwd: root });
    return {
        code: result.exitCode,
        out: result.stdout.toString(),
        err: result.stderr.toString(),
    };
}

function uint(value: number, bytes: number): Buffer {
    const buffer = Buffer.alloc(bytes);
    buffer.writeUIntBE(value, 0, bytes);
    return buffer;
}

function pngChunk(type: string, data: Buffer): Buffer {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    return Buffer.concat([uint(data.length, 4), body, uint(crc32(body), 4)]);
}

/** A grayscale PNG; `orientation` adds an eXIf chunk. */
function png(width: number, height: number, orientation?: number): Buffer {
    const exif = orientation === undefined ? [] : [
        pngChunk("eXIf", Buffer.concat([
            Buffer.from("MM"),
            uint(42, 2),
            uint(8, 4),
            uint(1, 2),
            uint(0x0112, 2),
            uint(3, 2),
            uint(1, 4),
            uint(orientation, 2),
            uint(0, 2),
        ])),
    ];
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk("IHDR", Buffer.concat([uint(width, 4), uint(height, 4), Buffer.from([8, 0, 0, 0, 0])])),
        ...exif,
        pngChunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))),
        pngChunk("IEND", Buffer.alloc(0)),
    ]);
}

function picture(path: string, width = 200, height = 100, orientation?: number): void {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), png(width, height, orientation));
}

function jsonl(name: string, values: readonly unknown[]): string {
    writeFileSync(join(root, name), values.map((value) => JSON.stringify(value) + "\n").join(""));
    return name;
}

function prediction(item: string, confidence: number) {
    return {
        item,
        fields: {
            ok: { value: true, confidence },
            car: { value: [{ label: "car", box: [0.1, 0.1, 0.5, 0.5] }], confidence },
        },
    };
}

/** A task with the pictures `a` to `c` and, unless told otherwise, predictions of run r1 for each. */
function seed(predict = true): void {
    for (const id of ["a", "b", "c"]) {
        picture(`shots/${id}.png`);
    }
    expect(label("init", "lanes", "--from", "task.json").code).toBe(0);
    expect(label("add", "lanes", "--images", "shots").code).toBe(0);
    if (predict) {
        const file = jsonl("preds.jsonl", ["a", "b", "c"].map((id) => prediction(id, 0.93)));
        expect(label("predict", "lanes", "--run", "r1", "--from", file, "--model", "tiny").code).toBe(0);
    }
}

function open(): LabelStore {
    return LabelStore.open(root, "lanes");
}

const ANSWER = ["--set", "ok=true", "--set", 'car=[{"label":"car","box":[0.1,0.1,0.5,0.5]}]'];

describe("ac label", () => {
    test("runs the whole loop from init to export", () => {
        picture("shots/a.png");
        picture("shots/b.png");
        picture("shots/C D.PNG");
        writeFileSync(join(root, ".gitignore"), ".ac/\n");

        const created = label("init", "lanes", "--from", "task.json");
        const updated = label("init", "lanes", "--from", "task.json");
        const added = label("add", "lanes", "--images", "shots");
        const sampled = label("sample", "lanes", "--size", "1");
        const topped = label("sample", "lanes", "--size", "2");
        const file = jsonl("preds.jsonl", ["a", "b", "c-d"].map((id) => prediction(id, 0.93)));
        const predicted = label("predict", "lanes", "--run", "r1", "--from", file);

        expect(created.out).toContain(`label task ready: ${join(root, ".ac", "label", "lanes")} (created; gitignore `);
        expect(updated.out).toContain("(updated; gitignore unchanged)");
        expect(added.out).toBe("added 3 items (total 3)\n");
        expect(sampled.out).toContain("sample: sampled 1, new 1, total 3 items\nwarning: a sample of 1");
        expect(topped.out).toContain("sample: sampled 2, new 1, total 3 items");
        expect(predicted.out).toBe(
            "imported run r1: 3 items, 0 left unlabelled\nactive run: r1 (the task's first run)\n",
        );

        const pending = [...open().state().items.values()].filter((item) => item.sample === "pending");
        for (const item of pending) {
            expect(label("answer", "lanes", item.id, ...ANSWER).out).toBe(`answered ${item.id} (blind)\n`);
        }
        const exported = label(
            "export", "lanes", "--format", "metadata", "--out", "dataset", "--split", "100/0/0", "--train-on-sample",
        );
        const status = label("status", "lanes");
        const compare = label("compare", "lanes");
        const list = label("list");

        expect(exported.code).toBe(0);
        expect(exported.out).toContain("exported 3 items (3 pictures) as metadata");
        expect(exported.out).toContain("splits: train 3, val 0, test 0");
        expect(existsSync(join(root, "dataset", "train", "metadata.jsonl"))).toBe(true);
        expect(JSON.parse(readFileSync(join(root, "dataset", "dataset.json"), "utf8")).quality.overall.all.n).toBe(4);
        expect(status.out).toContain("sample: 2 answered, 0 pending");
        expect(status.out).toContain("auto-accepted answers right on the blind sample: 2/2 (34%..100%)");
        expect(status.out).toContain("next: ac label export lanes --format metadata --out <dir>");
        expect(compare.out).toMatch(/r1 +- +- +4\/4 \(34%\.\.100%\)/);
        expect(list.out).toBe("lanes  Lanes  items 3, queue 0, settled 3, run r1\n");
    });

    test("hides the prediction of a pending sample item in text and JSON", () => {
        seed();
        label("sample", "lanes", "--size", "3");

        const text = label("show", "lanes", "a");
        const json = label("show", "lanes", "a", "--json");
        const status = label("status", "lanes");

        // The model is sure of all three; a total that counts them would say so.
        expect(status.out).toContain("field ok (threshold 0.8): human 0, auto 0, uncertain 0, unlabelled 0, blind 3");
        expect(status.out).toContain("needs review 0, unlabelled 0");
        expect(text.out).toContain("ok: blind, answer first\ncar: blind, answer first");
        expect(text.out).not.toContain("0.93");
        expect(json.out).not.toContain("0.93");
        expect(JSON.parse(json.out).fields).toEqual({
            ok: { status: "blind", note: "blind, answer first" },
            car: { status: "blind", note: "blind, answer first" },
        });
    });

    test("refuses a blind answer that leaves a field out", () => {
        seed();
        label("sample", "lanes", "--size", "3");

        const refused = label("answer", "lanes", "a", "--set", "ok=unsure");

        expect(refused.code).toBe(1);
        expect(refused.err).toContain("missing: car\n");
        expect(open().state().items.get("a")?.sample).toBe("pending");
    });

    test("refuses to draw or grow the sample once an item outside it is answered, but still shrinks it", () => {
        seed();
        label("answer", "lanes", "a", "--set", "ok=true");
        const first = label("sample", "lanes", "--size", "2");
        open().append({ type: "sample", items: ["b", "c"] });

        const grown = label("sample", "lanes", "--size", "3");

        for (const refused of [first, grown]) {
            expect(refused.code).toBe(1);
            expect(refused.err).toContain("1 items outside it are answered already");
            expect(refused.err).toContain("ac label init");
        }
        expect(label("sample", "lanes", "--size", "2").out).toContain("sampled 2, new 0");
        expect(label("sample", "lanes", "--size", "1").out).toContain("sampled 1, released 1");
        expect(open().state().items.get("a")?.sample).toBeNull();
    });

    test("draws a sample around answers no review of a run produced, and leaves those items out", () => {
        seed(false);
        label("answer", "lanes", "--from", jsonl("earlier.jsonl", [{ item: "a", values: { ok: true } }]));
        const file = jsonl("preds.jsonl", ["a", "b", "c"].map((id) => prediction(id, 0.93)));
        label("predict", "lanes", "--run", "r1", "--from", file);
        expect(label("status", "lanes").out).toContain("next: ac label sample lanes");

        const drawn = label("sample", "lanes", "--size", "3");

        expect(drawn.code).toBe(0);
        expect(drawn.out).toContain("sample: sampled 2, new 2, total 3 items");
        expect(drawn.out).toContain("left out: 1 items answered already, which cannot measure the model blind");
        expect(open().state().items.get("a")?.sample).toBeNull();
    });

    test("does not suggest a sample when no item is left to draw", () => {
        seed(false);
        const lines = ["a", "b", "c"].map((item) => ({ item, values: { ok: true, car: [] } }));
        label("answer", "lanes", "--from", jsonl("earlier.jsonl", lines));
        label("predict", "lanes", "--run", "r1", "--from", jsonl("preds.jsonl", [prediction("a", 0.9)]));

        expect(label("status", "lanes").out).toContain("next: ac label export lanes");
        const refused = label("sample", "lanes", "--size", "2");
        expect(refused.code).toBe(1);
        expect(refused.err).toContain("every item outside it is answered already");
    });

    test("takes several held-out values and puts their items in test", () => {
        for (const id of ["a", "b", "c"]) {
            picture(`shots/${id}.png`);
        }
        const items = jsonl("items.jsonl", ["a", "b", "c"].map((id) => ({
            id,
            image: `shots/${id}.png`,
            meta: { place: `shelf-${id}` },
        })));
        expect(label("init", "lanes", "--from", "task.json").code).toBe(0);
        expect(label("add", "lanes", "--items", items).code).toBe(0);
        for (const id of ["a", "b", "c"]) {
            expect(label("answer", "lanes", id, ...ANSWER).code).toBe(0);
        }
        const args = ["export", "lanes", "--format", "metadata", "--out", "dataset", "--group-by", "place"];

        const exported = label(...args, "--hold-out", "shelf-a", "--hold-out", "shelf-c", "--split", "100/0/0");
        const unknown = label(...args, "--hold-out", "shelf-z", "--replace");

        expect(exported.code).toBe(0);
        expect(exported.out).toContain("splits: train 1, val 0, test 2");
        expect(JSON.parse(readFileSync(join(root, "dataset", "dataset.json"), "utf8")).options.holdOut)
            .toEqual(["shelf-a", "shelf-c"]);
        expect(unknown.code).toBe(1);
        expect(unknown.err)
            .toBe('no item has "place" "shelf-z"; the values are "shelf-a", "shelf-b", "shelf-c"\n');
    });

    test("says that a written dataset is missing from the log when its event cannot be stored", () => {
        seed();
        const log = join(root, ".ac", "label", "lanes", "events.jsonl");
        chmodSync(log, 0o444);

        const exported = label("export", "lanes", "--format", "metadata", "--out", "train", "--split", "100/0/0");

        expect(exported.code).toBe(1);
        expect(existsSync(join(root, "train", "dataset.json"))).toBe(true);
        expect(exported.err).toContain("the dataset is written to");
        expect(exported.err).toContain("--replace");
        chmodSync(log, 0o644);
        expect(open().state().trained).toBe(false);
    });

    test("does not suggest a sample that would be refused", () => {
        seed();
        label("answer", "lanes", "a", "--set", "ok=true");

        expect(label("status", "lanes").out).toContain("next: ac label export lanes");
    });

    test("logs what an export trains on and then refuses a new sample", () => {
        seed();
        const none = label("export", "lanes", "--format", "metadata", "--out", "test", "--split", "0/0/100");
        expect(none.code).toBe(0);
        expect(label("sample", "lanes", "--size", "1").code).toBe(0);

        label("export", "lanes", "--format", "metadata", "--out", "train", "--split", "100/0/0");
        const again = label("export", "lanes", "--format", "metadata", "--out", "train");
        const refused = label("sample", "lanes", "--size", "2");

        expect(again.code).toBe(1);
        expect(open().events().filter((event) => event.type === "export")).toMatchObject([
            { train: 0 },
            { train: 2 },
        ]);
        expect(refused.code).toBe(1);
        expect(refused.err).toContain("training");
        expect(label("sample", "lanes", "--size", "1").code).toBe(0);
    });

    test("releases unanswered items when the blind sample is made smaller, never answered ones", () => {
        seed();
        label("sample", "lanes", "--size", "3");
        label("answer", "lanes", "a", "--set", "ok=true", "--set", "car=[]");

        const smaller = label("sample", "lanes", "--size", "2");
        const smallest = label("sample", "lanes", "--size", "1");
        const states = [...open().state().items.values()].map((item) => item.sample);

        expect(smaller.out).toContain("sample: sampled 2, released 1, total 3 items");
        expect(smallest.out).toContain("sample: sampled 1, released 1, total 3 items");
        expect(states).toEqual(["answered", null, null]);
        expect(label("sample", "lanes", "--size", "2").out).toContain("sampled 2, new 1");
    });

    test("takes an option that reads as JSON for the option it is", () => {
        const fields = [{ id: "count", label: "Count", type: "choice", options: ["1", "2"] }];
        writeFileSync(join(root, "task.json"), JSON.stringify({ ...TASK, fields }));
        seed(false);

        expect(label("answer", "lanes", "a", "--set", "count=2").code).toBe(0);
        expect(open().itemState("a").fields.count).toMatchObject({ status: "human", value: "2" });
    });

    test("writes nothing when one line of an answer file is bad", () => {
        seed();
        const file = jsonl("answers.jsonl", [
            { item: "a", values: { ok: true } },
            { item: "b", values: { ok: "maybe" } },
        ]);

        const refused = label("answer", "lanes", "--from", file);

        expect(refused.code).toBe(1);
        expect(refused.err).toBe("answers.jsonl line 2: values.ok must be true, false or null\n");
        expect(open().events().filter((event) => event.type === "answer")).toHaveLength(0);
    });

    test("converts pixel shapes against the upright picture and leaves a bad shape to the store", () => {
        picture("shots/turned.png", 200, 100, 6);
        label("init", "lanes", "--from", "task.json");
        label("add", "lanes", "--images", "shots/*.png");
        const line = (box: unknown) => ({ item: "turned", fields: { car: { value: box, confidence: 0.9 } } });

        const bad = label(
            "predict", "lanes", "--run", "bad", "--pixels",
            "--from", jsonl("bad.jsonl", [line([{ label: "car", box: [10, 20, 30] }])]),
        );
        const good = label(
            "predict", "lanes", "--run", "r1", "--pixels",
            "--from", jsonl("good.jsonl", [line([{ label: "car", box: [10, 20, 30, 40] }])]),
        );

        expect(bad.err).toBe("bad.jsonl line 1: fields.car.value[0].box must be [x, y, width, height]\n");
        expect(good.code).toBe(0);
        // Orientation 6 turns the stored 200x100 into an upright 100x200.
        expect(open().predictions("r1").get("turned")?.fields.car?.value).toEqual([
            { label: "car", box: [0.1, 0.1, 0.3, 0.2] },
        ]);
    });

    test("adds pictures when the project is named through a symlink, and still refuses one outside it", () => {
        seed();
        const link = `${root}-link`;
        const elsewhere = `${root}-out`;
        symlinkSync(root, link);
        mkdirSync(elsewhere);
        writeFileSync(join(elsewhere, "e.png"), png(20, 10));
        try {
            picture("more/d.png");
            const added = label("add", "lanes", "--images", "more", "--dir", link);
            const outside = label("add", "lanes", "--images", elsewhere, "--dir", link);

            expect(added.err).toBe("");
            expect(open().items().get("d")?.images.image?.path).toBe("more/d.png");
            expect(outside.err).toContain("must be inside the project");
        } finally {
            rmSync(link);
            rmSync(elsewhere, { recursive: true });
        }
    });

    test("refuses a picture that a symlinked folder takes out of the project", () => {
        seed();
        const elsewhere = `${root}-out`;
        mkdirSync(elsewhere);
        writeFileSync(join(elsewhere, "e.png"), png(20, 10));
        try {
            symlinkSync(elsewhere, join(root, "linked"));

            const refused = label("add", "lanes", "--images", "linked");

            expect(refused.code).toBe(1);
            expect(refused.err).toContain("a symlink takes it out of the project");
            expect(open().items().has("e")).toBe(false);
        } finally {
            rmSync(elsewhere, { recursive: true });
        }
    });

    test("writes nothing when two files give one item id", () => {
        picture("shots/A.png");
        picture("other/a.png");
        label("init", "lanes", "--from", "task.json");

        const refused = label("add", "lanes", "--images", "*/*.png");

        expect(refused.code).toBe(1);
        expect(refused.err).toContain('both give the item id "a"');
        expect(open().items().size).toBe(0);
    });

    test("reads picture sizes itself for an items file and names the item of an unreadable picture", () => {
        picture("shots/a.png", 40, 30);
        writeFileSync(join(root, "shots", "b.png"), "not a picture");
        label("init", "lanes", "--from", "task.json");
        const good = jsonl("good.jsonl", [{ id: "a", image: "shots/a.png", width: 9, meta: { at: 1 } }]);
        const bad = jsonl("bad.jsonl", [{ id: "b", images: { image: { path: "shots/b.png" } } }]);

        expect(label("add", "lanes", "--items", good).code).toBe(0);
        const refused = label("add", "lanes", "--items", bad);

        expect(open().items().get("a")?.images.image).toEqual({ path: "shots/a.png", width: 40, height: 30 });
        expect(refused.err).toContain('bad.jsonl line 1: item "b": ');
        expect(refused.err).toContain("not a PNG, JPEG or WebP file\n");
    });

    test("changes the threshold by event and names the fields that keep their own", () => {
        writeFileSync(
            join(root, "task.json"),
            JSON.stringify({ ...TASK, fields: [TASK.fields[0], { ...TASK.fields[1], threshold: 0.9 }] }),
        );
        seed();

        const changed = label("threshold", "lanes", "95%");

        expect(changed.out).toBe(
            "threshold 0.95 for the task\nqueue: 0 -> 3\n"
                + "field car keeps its own threshold 0.9; change it with --field car\n",
        );
    });

    test("prints one line on stderr and no stack trace for an error", () => {
        writeFileSync(join(root, "broken.json"), "{\n  \"title\": x\n}");

        const unknown = label("status", "nope");
        const broken = label("init", "lanes", "--from", "broken.json");

        for (const result of [unknown, broken]) {
            expect(result.code).toBe(1);
            expect(result.out).toBe("");
            expect(result.err.trimEnd().split("\n")).toHaveLength(1);
            expect(result.err).not.toContain("    at ");
        }
    });
});
