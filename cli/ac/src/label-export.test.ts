import { afterEach, describe, expect, test } from "bun:test";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { crc32 } from "./design-shot.ts";
import { exportDataset, SPLIT_NAMES } from "./label-export.ts";
import type { ExportOptions, SplitName } from "./label-export.ts";
import type { Entry, FieldValue, MetaValue } from "./label-model.ts";
import { LabelStore } from "./label-store.ts";

const roots: string[] = [];

afterEach(() => {
    for (const root of roots.splice(0)) {
        rmSync(root, { force: true, recursive: true });
    }
});

const WIDTH = 200;
const HEIGHT = 100;
const ALL_TRAIN = { train: 1, val: 0, test: 0 };

const FIELDS = {
    ok: { id: "ok", label: "Ok", type: "boolean" },
    color: { id: "color", label: "Color", type: "choice", options: ["a/b", "..", "Kapı açık", "A_B"] },
    car: { id: "car", label: "Car", type: "box", options: ["car", "van \"big\""] },
    road: { id: "road", label: "Road", type: "polygon", options: ["road"] },
    lane: { id: "lane", label: "Lane", type: "line", options: ["lane"] },
};

function uint(value: number, bytes: number): Buffer {
    const buffer = Buffer.alloc(bytes);
    buffer.writeUIntBE(value, 0, bytes);
    return buffer;
}

function pngChunk(type: string, data: Buffer): Buffer {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    return Buffer.concat([uint(data.length, 4), body, uint(crc32(body), 4)]);
}

/** A grayscale PNG; `tag` makes its bytes its own, `orientation` adds an eXIf chunk. */
function png(width: number, height: number, tag: string, orientation?: number): Buffer {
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
        pngChunk("tEXt", Buffer.from(`id\0${tag}`)),
        pngChunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))),
        pngChunk("IEND", Buffer.alloc(0)),
    ]);
}

function freshRoot(): string {
    const root = mkdtempSync(join(tmpdir(), "ac-label-export-"));
    roots.push(root);
    return root;
}

function entries(values: readonly unknown[]): Entry[] {
    return values.map((value, index) => ({ where: `in[${index}]`, value }));
}

function makeStore(fields: readonly unknown[], images: readonly string[] = ["image"]): LabelStore {
    return LabelStore.create(freshRoot(), {
        version: 1,
        id: "t",
        title: "T",
        lang: "en",
        guide: "Guide text",
        images,
        fields,
    }).store;
}

/** Writes each item's pictures and adds the items. */
function addItems(store: LabelStore, ids: readonly string[], meta: Record<string, MetaValue>[] = []): void {
    store.addItems(entries(ids.map((id, index) => ({
        id,
        meta: meta[index] ?? {},
        images: Object.fromEntries(store.task().images.map((name) => {
            const path = `shots/${id}-${name}.png`;
            mkdirSync(join(store.root, "shots"), { recursive: true });
            writeFileSync(join(store.root, path), png(WIDTH, HEIGHT, path));
            return [name, { path, width: WIDTH, height: HEIGHT }];
        })),
    }))));
}

function answer(store: LabelStore, item: string, values: Record<string, FieldValue>): void {
    store.append({ type: "answer", item, by: "me", mode: "review", values });
}

function predict(store: LabelStore, predictions: Record<string, Record<string, [FieldValue, number]>>): void {
    store.importPredictions(
        { run: "r1" },
        entries(Object.entries(predictions).map(([item, fields]) => ({
            item,
            fields: Object.fromEntries(
                Object.entries(fields).map(([id, [value, confidence]]) => [id, { value, confidence }]),
            ),
        }))),
    );
    store.append({ type: "activate", run: "r1" });
}

function run(store: LabelStore, options: Partial<ExportOptions> & Pick<ExportOptions, "format">) {
    return exportDataset(store, {
        out: join(store.root, "dataset"),
        split: ALL_TRAIN,
        quality: null,
        ...options,
    });
}

function read(dir: string, ...path: string[]): string {
    return readFileSync(join(dir, ...path), "utf8");
}

function json(dir: string, ...path: string[]): any {
    return JSON.parse(read(dir, ...path));
}

function jsonLines(dir: string, ...path: string[]): any[] {
    return read(dir, ...path).trimEnd().split("\n").map((line) => JSON.parse(line));
}

function sameBytes(store: LabelStore, source: string, copy: string): boolean {
    return readFileSync(join(store.root, source)).equals(readFileSync(copy));
}

/** The split each item landed in, read off the metadata.jsonl files. */
function splitsOnDisk(dir: string): Map<string, SplitName> {
    const found = new Map<string, SplitName>();
    for (const split of SPLIT_NAMES) {
        if (existsSync(join(dir, split, "metadata.jsonl"))) {
            for (const row of jsonLines(dir, split, "metadata.jsonl")) {
                found.set(row._item, split);
            }
        }
    }
    return found;
}

describe("metadata", () => {
    test("writes every field with its source beside byte-equal pictures and a dataset.json", () => {
        const store = makeStore([FIELDS.ok, FIELDS.road]);
        addItems(store, ["one", "two"], [{ camera: "front" }]);
        const triangle = [[0.1, 0.1], [0.5, 0.1], [0.1, 0.5]] as [number, number][];
        predict(store, {
            one: { ok: [true, 0.95], road: [[{ label: "road", points: triangle, confidence: 0.9 }], 0.9] },
        });
        answer(store, "two", { ok: null, road: [] });

        const report = run(store, { format: "metadata", quality: { accuracy: 0.9 } });

        expect(jsonLines(report.out, "train", "metadata.jsonl")).toEqual([
            {
                file_name: "one.png",
                ok: true,
                road: JSON.stringify([{ label: "road", points: triangle }]),
                _item: "one",
                _source: JSON.stringify({ ok: "model", road: "model" }),
                _confidence: JSON.stringify({ ok: 0.95, road: 0.9 }),
                _meta: JSON.stringify({ camera: "front" }),
            },
            {
                file_name: "two.png",
                ok: null,
                road: "[]",
                _item: "two",
                _source: JSON.stringify({ ok: "human", road: "human" }),
                _confidence: "{}",
                _meta: "{}",
            },
        ]);
        expect(sameBytes(store, "shots/one-image.png", join(report.out, "train", "one.png"))).toBe(true);
        const dataset = json(report.out, "dataset.json");
        expect(dataset).toMatchObject({
            generator: "ac label",
            format: "metadata",
            run: "r1",
            quality: { accuracy: 0.9 },
            items: 2,
            splits: { train: 2, val: 0, test: 0 },
            sources: { human: 2, model: 2 },
            values: { ok: { yes: 1, "(unsure)": 1 }, road: { road: 1 } },
            options: { seed: "1", onlyHuman: false, split: ALL_TRAIN },
        });
        expect(dataset.task.guide).toBe("Guide text");
        expect(dataset.thresholds).toEqual({ ok: 0.8, road: 0.8 });
    });

    test("names each of several pictures and its key after the picture", () => {
        const store = makeStore([FIELDS.ok], ["front", "left"]);
        addItems(store, ["one"]);
        answer(store, "one", { ok: true });

        const report = run(store, { format: "metadata" });

        expect(jsonLines(report.out, "train", "metadata.jsonl")[0]).toMatchObject({
            front_file_name: "one__front.png",
            left_file_name: "one__left.png",
        });
        expect(sameBytes(store, "shots/one-left.png", join(report.out, "train", "one__left.png"))).toBe(true);
        expect(report.pictures).toBe(2);
    });

    test("gives a column one type in every split, whatever values land there", () => {
        const store = makeStore([
            FIELDS.ok,
            FIELDS.car,
            { id: "count", label: "Count", type: "number" },
            { id: "wet", label: "Wet", type: "boolean" },
        ]);
        const ids = Array.from({ length: 40 }, (_, index) => `i${index}`);
        addItems(store, ids);
        ids.forEach((id) => answer(store, id, { ok: true, car: [], count: 2, wet: null }));
        const placed = splitsOnDisk(run(store, { format: "metadata", split: undefined }).out);
        const inTrain = ids.filter((id) => placed.get(id) === "train");
        // Only train gets a fraction, a box and a known "wet".
        answer(store, inTrain[0]!, { ok: true, car: [{ label: "car", box: [0, 0, 1, 1] }], count: 2.5, wet: true });

        const report = run(store, { format: "metadata", split: undefined, replace: true });

        const lines = SPLIT_NAMES.map((split) => read(report.out, split, "metadata.jsonl"));
        const types = lines.map((text) => {
            const rows = text.trimEnd().split("\n").map((line) => JSON.parse(line));
            return ["ok", "car", "count", "wet", "_source", "_confidence", "_meta"].map((column) =>
                [...new Set(rows.map((row) => typeof row[column]))].join());
        });
        expect(types[0]).toEqual(["boolean", "string", "number", "string", "string", "string", "string"]);
        expect(types[1]).toEqual(types[0]!);
        expect(types[2]).toEqual(types[0]!);
        // A reader takes 2 for a whole number and 2.5 for a fraction, so every number is spelled as a fraction.
        expect(lines.join("")).toContain('"count":2.0');
        expect(lines.join("")).not.toMatch(/"count":2[,}]/);
        expect(report.warnings).toEqual([
            'column "wet" holds JSON text, because the val and test splits have no value that shows its type',
        ]);
        expect(json(report.out, "dataset.json").jsonColumns).toEqual(["car", "wet", "_source", "_confidence", "_meta"]);
    });

    test("renames the column of a picture that a field shares its name with", () => {
        const store = makeStore([{ id: "left", label: "Left", type: "boolean" }], ["left", "right"]);
        addItems(store, ["one"]);
        answer(store, "one", { left: true });
        const report = run(store, { format: "metadata" });
        expect(jsonLines(report.out, "train", "metadata.jsonl")[0]).toMatchObject({
            left_image_file_name: "one__left.png",
            right_file_name: "one__right.png",
            left: true,
        });
        expect(report.warnings).toEqual([
            'picture "left" is the column "left_image", because a field has its name',
        ]);

        const single = makeStore([{ id: "image", label: "Image", type: "boolean" }]);
        addItems(single, ["one"]);
        answer(single, "one", { image: true });
        expect(jsonLines(run(single, { format: "metadata" }).out, "train", "metadata.jsonl")[0]).toMatchObject({
            image_image_file_name: "one.png",
            image: true,
        });
    });

    test("refuses a field id that is a picture key", () => {
        const store = makeStore([{ id: "file_name", label: "F", type: "boolean" }]);
        expect(() => run(store, { format: "metadata" })).toThrow('field "file_name" collides');
    });

    test("leaves out what is unsettled, and with onlyHuman the model's fields, counting each", () => {
        const store = makeStore([FIELDS.ok, { id: "wet", label: "Wet", type: "boolean" }]);
        addItems(store, ["auto", "mixed", "doubt", "none", "gone", "sampled", "human"]);
        predict(store, {
            auto: { ok: [true, 1], wet: [true, 1] },
            mixed: { ok: [true, 1], wet: [true, 1] },
            doubt: { ok: [true, 0.1], wet: [true, 1] },
            gone: { ok: [true, 1], wet: [true, 1] },
            sampled: { ok: [true, 1], wet: [true, 1] },
        });
        answer(store, "mixed", { ok: false });
        answer(store, "human", { ok: true, wet: false });
        store.append({ type: "discard", item: "gone" });
        store.append({ type: "sample", items: ["sampled"] });

        const all = run(store, { format: "metadata" });
        expect(all.leftOut).toEqual({
            discarded: 1,
            pending: 1,
            unlabelled: 1,
            uncertain: 1,
            unsure: 0,
            modelAccepted: 0,
            heldOut: 0,
        });
        expect([...splitsOnDisk(all.out).keys()].sort()).toEqual(["auto", "human", "mixed"]);
        expect(readdirSync(join(all.out, "train")).sort()).toEqual([
            "auto.png",
            "human.png",
            "metadata.jsonl",
            "mixed.png",
        ]);

        const human = run(store, { format: "metadata", onlyHuman: true, replace: true });
        expect(human.leftOut.modelAccepted).toBe(3);
        expect([...splitsOnDisk(human.out).keys()].sort()).toEqual(["human", "mixed"]);
        const mixed = jsonLines(human.out, "train", "metadata.jsonl")[0];
        expect(JSON.parse(mixed._source)).toEqual({ ok: "human" });
        expect(mixed.wet).toBeNull();
        expect(json(human.out, "dataset.json").leftOut).toEqual(human.leftOut);
    });
});

describe("classes", () => {
    test("turns free option texts into distinct safe directories and keeps the mapping", () => {
        const store = makeStore([FIELDS.color]);
        const options = FIELDS.color.options;
        addItems(store, ["a", "b", "c", "d"]);
        options.forEach((option, index) => answer(store, ["a", "b", "c", "d"][index]!, { color: option }));

        const report = run(store, { format: "classes" });

        const mapping = [
            { value: "a/b", directory: "a_b" },
            { value: "..", directory: "__" },
            { value: "Kapı açık", directory: "Kapı açık" },
            { value: "A_B", directory: "A_B_2" },
        ];
        expect(json(report.out, "dataset.json").classes).toEqual(mapping);
        expect(readdirSync(join(report.out, "train")).sort()).toEqual(mapping.map((entry) => entry.directory).sort());
        for (const [index, { directory }] of mapping.entries()) {
            const id = ["a", "b", "c", "d"][index]!;
            expect(readdirSync(join(report.out, "train", directory))).toEqual([`${id}.png`]);
            expect(sameBytes(store, `shots/${id}-image.png`, join(report.out, "train", directory, `${id}.png`)))
                .toBe(true);
        }
    });

    test("names the classes a split has no picture of, which torchvision refuses by default", () => {
        const store = makeStore([FIELDS.ok]);
        addItems(store, ["a", "b"]);
        answer(store, "a", { ok: true });
        answer(store, "b", { ok: true });

        const report = run(store, { format: "classes" });

        expect(report.warnings)
            .toEqual(["train has no picture of no; torchvision's ImageFolder needs allow_empty=True"]);
    });

    test("keeps a class named like a split from being read as one", () => {
        const options = ["train", "bus", "test drive", "trainer"];
        const store = makeStore([{ ...FIELDS.color, options }]);
        addItems(store, options.map((_, index) => `i${index}`));
        options.forEach((option, index) => answer(store, `i${index}`, { color: option }));

        const { out } = run(store, { format: "classes" });

        expect(json(out, "dataset.json").classes.map((entry: { directory: string }) => entry.directory))
            .toEqual(["trainclass", "bus", "testclass drive", "trainer"]);
    });

    test("uses yes and no, counts unsure out, and asks which field and picture", () => {
        const store = makeStore([FIELDS.ok, FIELDS.color], ["front", "left"]);
        addItems(store, ["a", "b"]);
        answer(store, "a", { ok: false, color: ".." });
        answer(store, "b", { ok: null, color: ".." });

        expect(() => run(store, { format: "classes" })).toThrow("several fields fit (ok, color)");
        expect(() => run(store, { format: "classes", field: "ok" })).toThrow("several pictures fit (front, left)");
        expect(() => run(store, { format: "classes", field: "ok", image: "rear" })).toThrow('unknown picture "rear"');

        const report = run(store, { format: "classes", field: "ok", image: "left" });
        expect(report.leftOut.unsure).toBe(1);
        expect(readdirSync(join(report.out, "train")).sort()).toEqual(["no", "yes"]);
        expect(readdirSync(join(report.out, "train", "no"))).toEqual(["a.png"]);
        expect(sameBytes(store, "shots/a-left.png", join(report.out, "train", "no", "a.png"))).toBe(true);
    });
});

describe("yolo and coco", () => {
    const triangle: [number, number][] = [[0.1, 0.2], [0.5, 0.2], [0.1, 0.6]];

    function shapes(): LabelStore {
        const store = makeStore([FIELDS.car, FIELDS.road]);
        addItems(store, ["full", "empty"]);
        answer(store, "full", {
            car: [{ label: "van \"big\"", box: [0.1, 0.2, 0.4, 0.5] }],
            road: [{ label: "road", points: triangle }],
        });
        answer(store, "empty", { car: [], road: [] });
        return store;
    }

    test("yolo writes data.yaml, box and polygon rows, and an empty label file", () => {
        const store = shapes();

        const boxes = run(store, { format: "yolo", field: "car" });
        expect(read(boxes.out, "data.yaml")).toBe([
            "train: images/train",
            "val: images/val",
            "test: images/test",
            "names:",
            "  0: \"car\"",
            "  1: \"van \\\"big\\\"\"",
            "",
        ].join("\n"));
        expect(read(boxes.out, "labels", "train", "full.txt")).toBe("1 0.300000 0.450000 0.400000 0.500000\n");
        expect(read(boxes.out, "labels", "train", "empty.txt")).toBe("");
        expect(sameBytes(store, "shots/full-image.png", join(boxes.out, "images", "train", "full.png"))).toBe(true);
        expect(readdirSync(join(boxes.out, "images")).sort()).toEqual(["test", "train", "val"]);

        const polygons = run(store, { format: "yolo", field: "road", replace: true });
        expect(read(polygons.out, "labels", "train", "full.txt"))
            .toBe("0 0.100000 0.200000 0.500000 0.200000 0.100000 0.600000\n");
    });

    test("coco writes pixel boxes, polygon areas and empty segmentations", () => {
        const store = shapes();

        const boxes = run(store, { format: "coco", field: "car" });
        expect(json(boxes.out, "annotations", "instances_train.json")).toEqual({
            info: {},
            images: [
                { id: 1, width: WIDTH, height: HEIGHT, file_name: "full.png" },
                { id: 2, width: WIDTH, height: HEIGHT, file_name: "empty.png" },
            ],
            annotations: [{
                id: 1,
                image_id: 1,
                category_id: 2,
                bbox: [20, 20, 80, 50],
                segmentation: [],
                area: 4000,
                iscrowd: 0,
            }],
            categories: [{ id: 1, name: "car" }, { id: 2, name: "van \"big\"" }],
        });
        expect(json(boxes.out, "annotations", "instances_val.json").images).toEqual([]);
        expect(existsSync(join(boxes.out, "images", "train", "empty.png"))).toBe(true);

        const polygons = run(store, { format: "coco", field: "road", replace: true });
        expect(json(polygons.out, "annotations", "instances_train.json").annotations[0]).toMatchObject({
            bbox: [20, 20, 80, 40],
            segmentation: [[20, 20, 100, 20, 20, 60]],
            area: 1600,
        });
    });

    test("refuses lines, several candidates and a field of the wrong type", () => {
        const store = makeStore([FIELDS.car, FIELDS.road, FIELDS.lane, FIELDS.ok]);
        expect(() => run(store, { format: "yolo" })).toThrow("several fields fit (car, road)");
        expect(() => run(store, { format: "coco", field: "lane" })).toThrow("metadata format");
        expect(() => run(store, { format: "yolo", field: "ok" })).toThrow("needs a box or polygon field");
        expect(() => run(store, { format: "yolo", field: "nope" })).toThrow('unknown field "nope"');
        expect(() => run(makeStore([FIELDS.lane]), { format: "yolo" })).toThrow("metadata format");
    });
});

describe("splits", () => {
    const DEFAULTS = { format: "metadata" as const, split: undefined };

    function labelled(store: LabelStore, ids: readonly string[], meta: Record<string, MetaValue>[] = []): void {
        addItems(store, ids, meta);
        for (const id of ids) {
            answer(store, id, { ok: true });
        }
    }

    test("keeps every old item in its split when items are added, and the seed changes them", () => {
        const store = makeStore([FIELDS.ok]);
        const ids = Array.from({ length: 60 }, (_, index) => `i${index}`);
        labelled(store, ids.slice(0, 40));
        const before = splitsOnDisk(run(store, DEFAULTS).out);
        expect(new Set(before.values()).size).toBe(3);

        labelled(store, ids.slice(40));
        const after = splitsOnDisk(run(store, { ...DEFAULTS, replace: true }).out);
        expect(after.size).toBe(60);
        for (const [id, split] of before) {
            expect(after.get(id)).toBe(split);
        }
        const reseeded = splitsOnDisk(run(store, { ...DEFAULTS, seed: "2", replace: true }).out);
        expect([...reseeded]).not.toEqual([...after]);
    });

    test("keeps a time block in one split, whatever way the time is written", () => {
        const store = makeStore([FIELDS.ok]);
        const blocks = 30;
        const ids: string[] = [];
        const meta: Record<string, MetaValue>[] = [];
        for (let block = 0; block < blocks; block += 1) {
            const hour = `2026-12-${String(block + 1).padStart(2, "0")}`;
            const seconds = Date.parse(`${hour}T10:09:59Z`) / 1000;
            const times = [`${hour}T10:00:00Z`, `${hour} 10:05:00.250`, `${hour}T13:01:00+03:00`, seconds];
            for (const [index, at] of times.entries()) {
                ids.push(`b${block}-${index}`);
                meta.push({ at });
            }
        }
        labelled(store, ids, meta);

        const found = splitsOnDisk(run(store, { ...DEFAULTS, groupBy: "at", blockMinutes: 10 }).out);

        const perBlock = Array.from({ length: blocks }, (_, block) =>
            new Set([0, 1, 2, 3].map((index) => found.get(`b${block}-${index}`))));
        expect(perBlock.every((splits) => splits.size === 1)).toBe(true);
        expect(new Set(found.values()).size).toBeGreaterThan(1);
    });

    test("refuses an item without the key or time by name, and bad ratios", () => {
        const store = makeStore([FIELDS.ok]);
        labelled(store, ["a", "odd"], [{ at: 5 }, { at: "noon" }]);
        expect(() => run(store, { ...DEFAULTS, groupBy: "drive" })).toThrow('item "a" has no meta "drive"');
        expect(() => run(store, { ...DEFAULTS, groupBy: "at", blockMinutes: 1 })).toThrow('item "odd"');
        expect(() => run(store, { ...DEFAULTS, blockMinutes: 1 })).toThrow("needs groupBy");
        const millis = makeStore([FIELDS.ok]);
        labelled(millis, ["a"], [{ at: Date.parse("2026-12-25T10:00:00Z") }]);
        expect(() => run(millis, { ...DEFAULTS, groupBy: "at", blockMinutes: 10 })).toThrow("milliseconds");
        expect(() => run(store, { ...DEFAULTS, split: { train: 0.8, val: 0.1, test: 0.2 } })).toThrow("add up to 1");
    });

    test("keeps the blind sample out of train, and says when a neighbour of it stays there", () => {
        const store = makeStore([FIELDS.ok]);
        const ids = Array.from({ length: 40 }, (_, index) => `i${index}`);
        labelled(store, ids, ids.map((_, index) => ({ drive: `d${Math.floor(index / 2)}` })));
        const before = splitsOnDisk(run(store, DEFAULTS).out);
        store.append({ type: "sample", items: ids.filter((_, index) => index % 2 === 0) });
        for (const id of ids.filter((_, index) => index % 2 === 0)) {
            store.append({ type: "answer", item: id, by: "me", mode: "blind", values: { ok: true } });
        }

        const report = run(store, { ...DEFAULTS, replace: true });

        const after = splitsOnDisk(report.out);
        const held = ids.filter((id, index) => index % 2 === 0 && before.get(id) === "train");
        expect(held.length).toBeGreaterThan(0);
        expect(report.leftOut.heldOut).toBe(held.length);
        expect(ids.filter((id) => !after.has(id))).toEqual(held);
        expect([...after].every(([id, split]) => before.get(id) === split)).toBe(true);

        const grouped = run(store, { ...DEFAULTS, groupBy: "drive", replace: true });
        expect(grouped.warnings.join()).toContain(`${grouped.leftOut.heldOut} blind sample items share a "drive"`);
        const all = run(store, { ...DEFAULTS, trainOnSample: true, replace: true });
        expect(all.leftOut.heldOut).toBe(0);
        expect(all.items).toBe(40);
        expect(json(all.out, "dataset.json").options.trainOnSample).toBe(true);
    });

    /** 40 items in 20 places, two to a place. */
    const PLACED = Array.from({ length: 40 }, (_, index) => `i${index}`);
    const placeOf = (index: number): string => `p${Math.floor(index / 2)}`;
    const HELD = { ...DEFAULTS, groupBy: "place", holdOut: ["p3", "p7"] };

    function placed(store: LabelStore, from = 0, to = PLACED.length): void {
        labelled(store, PLACED.slice(from, to), PLACED.slice(from, to).map((_, index) => ({
            place: placeOf(from + index),
        })));
    }

    test("puts exactly the held-out groups in test and shares the rest between train and val", () => {
        const store = makeStore([FIELDS.ok]);
        placed(store);

        const report = run(store, HELD);

        const found = splitsOnDisk(report.out);
        expect(PLACED.filter((id) => found.get(id) === "test")).toEqual(["i6", "i7", "i14", "i15"]);
        expect(report.splits.train).toBeGreaterThan(report.splits.val);
        expect(report.splits.val).toBeGreaterThan(0);
        expect(report.splits.train + report.splits.val).toBe(36);
        expect(report.warnings).toEqual([]);
        expect(json(report.out, "dataset.json").options).toMatchObject({ groupBy: "place", holdOut: ["p3", "p7"] });
    });

    test("never puts another item in test, however the split shares it", () => {
        const store = makeStore([FIELDS.ok]);
        placed(store);

        const report = run(store, { ...HELD, split: { train: 0.1, val: 0.1, test: 0.8 } });

        expect(report.splits.test).toBe(4);
    });

    test("keeps every old item in its split when items are added under a held-out group", () => {
        const store = makeStore([FIELDS.ok]);
        placed(store, 0, 24);
        const before = splitsOnDisk(run(store, HELD).out);

        placed(store, 24);
        const after = splitsOnDisk(run(store, { ...HELD, replace: true }).out);

        expect(after.size).toBe(40);
        for (const [id, split] of before) {
            expect(after.get(id)).toBe(split);
        }
    });

    test("sends blind sample items outside the held-out groups to val, not out", () => {
        const store = makeStore([FIELDS.ok]);
        placed(store);
        const plain = splitsOnDisk(run(store, HELD).out);
        const sampled = PLACED.filter((_, index) => index % 2 === 0);
        store.append({ type: "sample", items: sampled });
        for (const id of sampled) {
            store.append({ type: "answer", item: id, by: "me", mode: "blind", values: { ok: true } });
        }

        const report = run(store, { ...HELD, replace: true });

        const found = splitsOnDisk(report.out);
        expect(report.leftOut.heldOut).toBe(0);
        expect(found.size).toBe(40);
        expect(sampled.filter((id) => found.get(id) === "test")).toEqual(["i6", "i14"]);
        expect(sampled.filter((id) => found.get(id) === "train")).toEqual([]);
        expect(sampled.filter((id) => found.get(id) === "val")).toHaveLength(18);
        // The sample items moved out of train leave their place's other item behind.
        const moved = sampled.filter((id) => plain.get(id) === "train");
        expect(moved.length).toBeGreaterThan(0);
        expect(report.warnings.join()).toContain(`${moved.length} blind sample items share a "place"`);
        expect(report.warnings.join()).toContain("18 blind sample items are in val, where a training picks its best epoch");

        const all = run(store, { ...HELD, trainOnSample: true, replace: true });
        expect([...splitsOnDisk(all.out)].sort()).toEqual([...plain].sort());
    });

    test("expects a test split even when the split gives test none", () => {
        const store = makeStore([FIELDS.ok]);
        placed(store);
        store.append({ type: "discard", item: "i6" });
        store.append({ type: "discard", item: "i7" });

        const report = run(store, {
            ...HELD,
            holdOut: ["p3"],
            split: { train: 0.9, val: 0.1, test: 0 },
        });

        expect(report.splits.test).toBe(0);
        expect(report.warnings).toEqual(["the test split is empty"]);
    });

    test("matches a held-out value against the text of a number", () => {
        const store = makeStore([FIELDS.ok]);
        labelled(store, ["a", "b"], [{ drive: 7 }, { drive: 8 }]);

        const report = run(store, { ...DEFAULTS, groupBy: "drive", holdOut: ["7"] });

        expect(splitsOnDisk(report.out).get("a")).toBe("test");
        expect(splitsOnDisk(report.out).get("b")).not.toBe("test");
    });

    test("refuses a held-out value no item has, naming at most 20 of those there are", () => {
        const store = makeStore([FIELDS.ok]);
        const names = Array.from({ length: 25 }, (_, index) => `s${String(index).padStart(2, "0")}`);
        labelled(store, names.map((name) => `i-${name}`), names.map((place) => ({ place })));
        const listed = names.slice(0, 20).map((name) => `"${name}"`).join(", ");

        expect(() => run(store, { ...HELD, holdOut: ["s03", "attic"] }))
            .toThrow(`no item has "place" "attic"; the values are ${listed} and 5 more`);
        expect(existsSync(join(store.root, "dataset"))).toBe(false);
    });

    test("refuses holdOut without groupBy, with blockMinutes, and with nothing to share the rest", () => {
        const store = makeStore([FIELDS.ok]);
        placed(store);

        expect(() => run(store, { ...DEFAULTS, holdOut: ["p3"] })).toThrow("holdOut needs groupBy");
        expect(() => run(store, { ...HELD, blockMinutes: 10 })).toThrow("holdOut cannot go with blockMinutes");
        expect(() => run(store, { ...HELD, split: { train: 0, val: 0, test: 1 } }))
            .toThrow("holdOut needs a train or val share");
        expect(existsSync(join(store.root, "dataset"))).toBe(false);
    });

    test("warns about a split that came out empty", () => {
        const store = makeStore([FIELDS.ok]);
        labelled(store, ["a"]);
        const report = run(store, { format: "metadata", split: { train: 0, val: 0.5, test: 0.5 } });
        expect(report.warnings).toHaveLength(1);
        expect(json(report.out, "dataset.json").warnings).toEqual(report.warnings);
    });
});

describe("pictures", () => {
    function single(): LabelStore {
        const store = makeStore([FIELDS.ok]);
        addItems(store, ["a"]);
        answer(store, "a", { ok: true });
        return store;
    }

    test("counts the pictures with an EXIF orientation", () => {
        const store = single();
        // Orientation 3 turns by half, so the upright size stays.
        writeFileSync(join(store.root, "shots/a-image.png"), png(WIDTH, HEIGHT, "a", 3));
        expect(run(store, { format: "metadata" }).exifRotated).toBe(1);
    });

    test("refuses a changed, missing or escaping picture and leaves nothing behind", () => {
        const store = single();
        const picture = join(store.root, "shots/a-image.png");
        const before = readdirSync(store.root).sort();

        writeFileSync(picture, png(WIDTH, HEIGHT + 1, "a"));
        expect(() => run(store, { format: "metadata" })).toThrow('item "a": picture shots/a-image.png changed');
        rmSync(picture);
        expect(() => run(store, { format: "metadata" })).toThrow("is missing");

        const outside = join(freshRoot(), "secret.png");
        writeFileSync(outside, png(WIDTH, HEIGHT, "secret"));
        symlinkSync(outside, picture);
        expect(() => run(store, { format: "metadata" })).toThrow("resolves outside the project");
        expect(readdirSync(store.root).sort()).toEqual(before);
    });
});

describe("the output directory", () => {
    function single(): LabelStore {
        const store = makeStore([FIELDS.ok]);
        addItems(store, ["a"]);
        answer(store, "a", { ok: true });
        return store;
    }

    test("takes an empty one, and replaces only an earlier dataset and only when asked", () => {
        const store = single();
        const out = join(store.root, "dataset");
        mkdirSync(out);
        run(store, { format: "metadata" });
        writeFileSync(join(out, "stale"), "");

        expect(() => run(store, { format: "metadata" })).toThrow("is not empty");
        run(store, { format: "metadata", replace: true });
        expect(existsSync(join(out, "stale"))).toBe(false);
        expect(readdirSync(store.root).sort()).toEqual([".ac", "dataset", "shots"]);
    });

    test("refuses an export without a single item, and keeps the earlier dataset", () => {
        const store = makeStore([FIELDS.ok]);
        addItems(store, ["a"]);
        predict(store, { a: { ok: [true, 0.9] } });
        const { out } = run(store, { format: "metadata" });

        store.append({ type: "threshold", value: 1 });

        expect(() => run(store, { format: "metadata", replace: true })).toThrow("no item is settled");
        expect(json(out, "dataset.json").items).toBe(1);
    });

    test("never replaces a directory it did not write", () => {
        const store = single();
        const out = join(store.root, "mine");
        mkdirSync(out);
        writeFileSync(join(out, "notes.txt"), "keep");
        expect(() => run(store, { format: "metadata", out, replace: true })).toThrow("left alone");
        writeFileSync(join(out, "dataset.json"), '{"generator":"other"}');
        expect(() => run(store, { format: "metadata", out, replace: true })).toThrow("left alone");
        writeFileSync(join(out, "dataset.json"), "not json");
        expect(() => run(store, { format: "metadata", out, replace: true })).toThrow("invalid JSON");
        expect(read(out, "notes.txt")).toBe("keep");
    });

    test("refuses the root, its parents, .ac and a directory holding source pictures", () => {
        const store = single();
        const refused = (out: string): void => {
            expect(() => run(store, { format: "metadata", out, replace: true })).toThrow(/root|inside|source/);
        };
        refused(store.root);
        refused(dirname(store.root));
        refused(join(store.root, ".ac"));
        refused(join(store.root, ".ac", "label", "out"));
        refused(join(store.root, ".AC", "out"));
        refused(join(store.root, "shots"));
        symlinkSync(join(store.root, ".ac"), join(store.root, "alias"));
        refused(join(store.root, "alias", "out"));
        expect(existsSync(join(store.root, "shots", "a-image.png"))).toBe(true);
    });
});
