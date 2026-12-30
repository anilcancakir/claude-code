import { afterEach, expect, test } from "bun:test";
import {
    appendFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkPrediction, LabelError, parseEntries, parsePrediction, parseTask } from "./label-model.ts";
import type { Entry } from "./label-model.ts";
import { LabelStore } from "./label-store.ts";

const roots: string[] = [];
const FIXED = () => new Date("2026-12-15T10:20:30.456Z");

const TASK = {
    version: 1,
    id: "cars",
    title: "Cars",
    lang: "en",
    guide: "Label the nearest car.",
    images: ["front", "left"],
    fields: [
        { id: "parked", label: "Parked", type: "boolean" },
        { id: "color", label: "Color", type: "choice", options: ["red", "blue", "green"] },
        { id: "tags", label: "Tags", type: "multi", options: ["wet", "night"] },
        { id: "distance", label: "Distance", type: "number", unit: "m", min: 0, max: 100, threshold: 0.5 },
        { id: "car", label: "Car", type: "box", options: ["car", "van"], image: "front" },
        { id: "lane", label: "Lane", type: "line", options: ["lane"], image: "left" },
        { id: "road", label: "Road", type: "polygon", options: ["road"], image: "front" },
    ],
};

/** One boolean field at the default threshold, for tests about files rather than values. */
const SMALL = {
    version: 1,
    id: "small",
    title: "Small",
    lang: "en",
    guide: "",
    fields: [
        { id: "ok", label: "Ok", type: "boolean" },
        { id: "color", label: "Color", type: "choice", options: ["red", "blue"] },
    ],
};

function freshRoot(): string {
    const root = mkdtempSync(join(tmpdir(), "ac-label-"));
    roots.push(root);
    return root;
}

function entries(values: readonly unknown[]): Entry[] {
    return values.map((value, index) => ({ where: `in.json[${index}]`, value }));
}

function smallItem(id: string): unknown {
    return { id, images: { image: { path: `shots/${id}.png`, width: 640, height: 480 } } };
}

function carItem(id: string): Record<string, unknown> {
    const picture = { path: `shots/${id}.png`, width: 640, height: 480 };
    return { id, images: { front: picture, left: picture }, meta: { night: true } };
}

function smallStore(ids: readonly string[]): LabelStore {
    const { store } = LabelStore.create(freshRoot(), SMALL, { now: FIXED });
    store.addItems(entries(ids.map(smallItem)));
    return store;
}

function ok(item: string, confidence = 0.9, value: boolean | null = true): unknown {
    return { item, fields: { ok: { value, confidence } } };
}

function runFile(store: LabelStore, run: string): string {
    return join(store.dir, "predictions", `${run}.jsonl`);
}

function read(path: string): string {
    return existsSync(path) ? readFileSync(path, "utf8") : "";
}

afterEach(() => {
    for (const root of roots.splice(0)) {
        rmSync(root, { force: true, recursive: true });
    }
});

test("create writes the task with its defaults and lets the first task through the project gitignore", () => {
    const root = freshRoot();
    writeFileSync(join(root, ".gitignore"), ".ac/\n");
    const { store, gitignore } = LabelStore.create(root, SMALL);
    expect(gitignore).toBe("patched");
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe(".ac/*\n!.ac/label/\n");
    expect(readFileSync(join(root, ".ac/label/.gitignore"), "utf8")).toBe("server.json\n.lock\n*.tmp\n*.pid\n");
    expect(store.task()).toMatchObject({ threshold: 0.8, target: 0.8, images: ["image"] });
    expect(() => LabelStore.create(root, SMALL)).toThrow('label task "small" already exists');
    expect(LabelStore.create(root, { ...SMALL, id: "other" }).gitignore).toBeNull();
    expect(LabelStore.list(root)).toEqual(["other", "small"]);
});

test("open refuses an unknown task and an id that is a path", () => {
    const root = freshRoot();
    expect(() => LabelStore.open(root, "none")).toThrow('no label task "none"');
    expect(() => LabelStore.open(root, "../x")).toThrow(LabelError);
});

const TASK_REFUSALS: ReadonlyArray<[name: string, change: object, message: string]> = [
    ["version", { version: 2 }, "version must be 1"],
    ["id", { id: "../up" }, 'id "../up" must match'],
    ["threshold", { threshold: 1.2 }, "threshold must be within 0..1"],
    ["no fields", { fields: [] }, "fields must not be empty"],
    ["type", { fields: [{ id: "a", label: "A", type: "circle" }] }, "fields[0].type must be one of"],
    ["options", { fields: [{ id: "a", label: "A", type: "choice" }] }, "fields[0].options is required"],
    [
        "duplicate field",
        { fields: [TASK.fields[0], TASK.fields[0]] },
        'fields[1] duplicates "parked"',
    ],
    [
        "range",
        { fields: [{ id: "a", label: "A", type: "number", min: 2, max: 1 }] },
        "fields[0].min must not exceed max",
    ],
    [
        "shape without picture",
        { fields: [{ id: "a", label: "A", type: "box", options: ["x"] }] },
        "fields[0].image is required",
    ],
    [
        "unknown picture",
        { fields: [{ id: "a", label: "A", type: "boolean", image: "rear" }] },
        'fields[0].image: unknown picture "rear"',
    ],
    ["reserved key", { fields: [{ id: "constructor", label: "A", type: "boolean" }] }, "is reserved"],
    [
        "no overlap",
        { fields: [{ id: "a", label: "A", type: "box", options: ["x"], image: "front", overlap: 0 }] },
        "fields[0].overlap must be above 0 and at most 1, got 0",
    ],
    [
        "overlap above 1",
        { fields: [{ id: "a", label: "A", type: "polygon", options: ["x"], image: "front", overlap: 1.5 }] },
        "fields[0].overlap must be above 0 and at most 1, got 1.5",
    ],
];

test.each(TASK_REFUSALS)("a task is refused: %s", (_name, change, message) => {
    expect(() => parseTask({ ...TASK, ...change })).toThrow(message);
});

test("a shape field of a one-picture task names that picture", () => {
    const task = parseTask({ ...SMALL, fields: [{ id: "a", label: "A", type: "box", options: ["x"] }] });
    expect(task.fields[0]?.image).toBe("image");
});

test("the overlap of a box field may be changed in a task that has items", () => {
    const box = { id: "car", label: "Car", type: "box", options: ["car"] };
    const { store } = LabelStore.create(freshRoot(), { ...SMALL, fields: [box] });
    store.addItems(entries([smallItem("a")]));
    expect(store.task().fields[0]?.overlap).toBeUndefined();

    store.updateTask((task) => ({ ...task, fields: [{ ...task.fields[0]!, overlap: 0.7 }] }));

    expect(LabelStore.open(store.root, "small").task().fields[0]?.overlap).toBe(0.7);
});

const PATH_REFUSALS = [
    "/etc/passwd",
    "../secret.png",
    "a/../../b.png",
    "C:/x.png",
    "a\\b.png",
    ".env",
    ".git/x.png",
    ".ac/label/x.png",
    "a//b.png",
];

test.each(PATH_REFUSALS)("an item is refused for its path %s", (path) => {
    const { store } = LabelStore.create(freshRoot(), SMALL);
    const item = { id: "a", images: { image: { path, width: 1, height: 1 } } };
    expect(() => store.addItems(entries([item]))).toThrow("in.json[0]: images.image.path");
});

test("items are refused as a whole for a bad id, picture or repetition", () => {
    const { store } = LabelStore.create(freshRoot(), TASK);
    const good = carItem("a");
    const { front, left } = good.images as Record<string, unknown>;
    const refusals: Array<[unknown, string]> = [
        [{ ...good, id: "B 1" }, 'in.json[1]: id "B 1" must match'],
        [{ ...good, id: "b", images: { front, left, rear: front } }, 'in.json[1]: images: unknown picture "rear"'],
        [{ ...good, id: "b", images: { front } }, "in.json[1]: images.left is missing"],
        [{ ...good, id: "b", meta: { x: [1] } }, 'in.json[1]: meta: "x" must be'],
        [good, 'in.json[1]: item "a" is in this import twice'],
    ];
    for (const [bad, message] of refusals) {
        expect(() => store.addItems(entries([good, bad]))).toThrow(message);
    }
    expect(store.items().size).toBe(0);
    store.addItems(entries([good]));
    expect(() => store.addItems(entries([good]))).toThrow('item "a" already exists');
});

const BOX = { label: "car", box: [0.1, 0.2, 0.3, 0.4] };
const PREDICTION_REFUSALS: ReadonlyArray<[name: string, fields: Record<string, unknown>, message: string]> = [
    ["unknown field", { wheels: { value: 4, confidence: 1 } }, 'fields: unknown field "wheels"'],
    ["inherited name", { constructor: { value: 4, confidence: 1 } }, 'fields: unknown field "constructor"'],
    ["boolean type", { parked: { value: "yes", confidence: 1 } }, "fields.parked.value must be true, false or null"],
    ["missing value", { parked: { confidence: 1 } }, "fields.parked.value must be true, false or null"],
    ["option", { color: { value: "pink", confidence: 1 } }, 'fields.color.value: unknown option "pink"'],
    ["multi option", { tags: { value: ["wet", "x"], confidence: 1 } }, 'fields.tags.value[1]: unknown option "x"'],
    ["multi twice", { tags: { value: ["wet", "wet"], confidence: 1 } }, 'fields.tags.value[1] duplicates "wet"'],
    ["number type", { distance: { value: "5", confidence: 1 } }, "fields.distance.value must be a number"],
    ["range", { distance: { value: 101, confidence: 1 } }, "fields.distance.value must be within 0..100"],
    ["confidence", { parked: { value: true, confidence: 1.1 } }, "fields.parked.confidence must be within 0..1"],
    ["no confidence", { parked: { value: true } }, "fields.parked.confidence is required"],
    ["empty shapes", { car: { value: [] } }, "fields.car.confidence is required"],
    ["one shape unsure", { car: { value: [{ ...BOX, confidence: 1 }, BOX] } }, "fields.car.confidence is required"],
    ["shape label", { car: { value: [{ ...BOX, label: "bus" }], confidence: 1 } }, 'label: unknown option "bus"'],
    ["box form", { car: { value: [{ ...BOX, box: [0, 0, 1] }], confidence: 1 } }, "must be [x, y, width, height]"],
    ["box outside", { car: { value: [{ ...BOX, box: [0.8, 0, 0.3, 1] }], confidence: 1 } }, "inside the picture"],
    ["box empty", { car: { value: [{ ...BOX, box: [0.8, 0, 0, 1] }], confidence: 1 } }, "positive width"],
    ["line", { lane: { value: [{ label: "lane", points: [[0, 0]] }], confidence: 1 } }, "at least 2 points"],
    ["polygon", { road: { value: [{ label: "road", points: [[0, 0], [1, 1]] }], confidence: 1 } }, "at least 3"],
    ["point", { lane: { value: [{ label: "lane", points: [[0, 0], [2, 0]] }], confidence: 1 } }, "points[1][0] must"],
];

test.each(PREDICTION_REFUSALS)("a prediction is refused: %s", (_name, fields, message) => {
    const result = checkPrediction({ item: "a", fields }, parseTask(TASK), new Set(["a"]));
    expect(result.ok ? "accepted" : result.reason).toContain(message);
});

test("checkPrediction names an unknown item and a non-object without throwing", () => {
    const task = parseTask(TASK);
    expect(checkPrediction({ item: "b", fields: {} }, task, new Set(["a"]))).toEqual({
        ok: false,
        reason: 'item: unknown item "b"',
    });
    expect(checkPrediction("nonsense", task, new Set(["a"])).ok).toBe(false);
});

test("a shape field takes its lowest shape confidence, and rounding outside the picture is clamped", () => {
    const value = [
        { label: "car", box: [-5e-7, 0.5, 1.0000005, 0.5000004], confidence: 0.9 },
        { ...BOX, confidence: 0.4 },
    ];
    const { fields } = parsePrediction({ item: "a", fields: { car: { value } } }, parseTask(TASK), new Set(["a"]));
    expect(fields.car).toEqual({
        value: [
            { label: "car", box: [0, 0.5, 1, 0.5], confidence: 0.9 },
            { label: "car", box: [0.1, 0.2, 0.3, 0.4], confidence: 0.4 },
        ],
        confidence: 0.4,
    });
});

test("parseEntries reads JSON Lines and arrays, and names the bad line", () => {
    expect(parseEntries('{"a":1}\n\n{"a":2}\n', "p.jsonl").map((entry) => entry.where)).toEqual([
        "p.jsonl line 1",
        "p.jsonl line 3",
    ]);
    expect(parseEntries(" [1, 2]", "p.json")).toEqual([
        { where: "p.json[0]", value: 1 },
        { where: "p.json[1]", value: 2 },
    ]);
    expect(() => parseEntries('{"a":1}\n{oops\n', "p.jsonl")).toThrow("p.jsonl line 2: invalid JSON");
});

test("a refused import writes neither predictions nor a run", () => {
    const store = smallStore(["a", "b", "c"]);
    const bad = parseEntries([ok("a"), ok("b"), ok("nope")].map((line) => JSON.stringify(line)).join("\n"), "p.jsonl");
    expect(() => store.importPredictions({ run: "r1" }, bad)).toThrow('p.jsonl line 3: item: unknown item "nope"');
    expect(() => store.importPredictions({ run: "r1" }, entries([ok("a"), ok("a")]))).toThrow("in this import twice");
    expect(store.runs().size).toBe(0);
    expect(read(store.eventsPath)).toBe("");
    expect(existsSync(runFile(store, "r1"))).toBe(false);

    expect(store.importPredictions({ run: "r1" }, entries([ok("a")]))).toBe(1);
    const before = read(runFile(store, "r1"));
    expect(() => store.importPredictions({ run: "r1" }, entries([ok("b"), ok("a")]))).toThrow(
        'in.json[1]: item "a" is already predicted in this run',
    );
    expect(read(runFile(store, "r1"))).toBe(before);
    expect(store.importPredictions({ run: "r1" }, entries([ok("b")]))).toBe(1);
    expect([...LabelStore.open(store.root, "small").predictions("r1").keys()]).toEqual(["a", "b"]);
});

test("an import that crashed between its run event and its file can be repeated", () => {
    const store = smallStore(["a"]);
    store.createRun({ run: "r1", source: "import" });
    expect(store.importPredictions({ run: "r1" }, entries([ok("a")]))).toBe(1);
    expect(store.lastSeq()).toBe(1);
});

test("runs: a taken id, an unknown id, a foreign import and an orphan predictions file are refused", () => {
    const store = smallStore(["a"]);
    store.createRun({ run: "r1", source: "claude", model: "opus", per: 8 });
    expect(() => store.createRun({ run: "r1", source: "kiro" })).toThrow('run "r1" already exists');
    expect(() => store.createRun({ run: "../r", source: "kiro" })).toThrow("must match");
    expect(() => store.predictions("r2")).toThrow('unknown run "r2"');
    expect(() => store.append({ type: "activate", run: "r2" })).toThrow('run: unknown run "r2"');
    expect(() => store.importPredictions({ run: "r1" }, [])).toThrow("made by claude");
    mkdirSync(join(store.dir, "predictions"), { recursive: true });
    writeFileSync(runFile(store, "r3"), JSON.stringify(ok("a")) + "\n");
    expect(() => store.createRun({ run: "r3", source: "kiro" })).toThrow("without a run event");
});

test("a batch is stored with its cost, and a bad cost stores nothing", () => {
    const store = smallStore(["a", "b"]);
    store.createRun({ run: "r1", source: "claude" });
    expect(() => store.storeBatch("r1", [ok("a")], { failed: 0, ms: -1 })).toThrow("ms must be >= 0");
    expect(store.predictions("r1").size).toBe(0);
    expect(store.storeBatch("r1", [ok("a")], { failed: 1, usd: 0.02, ms: 900 })).toEqual({
        seq: 2,
        at: "2026-12-15T10:20:30Z",
        type: "batch",
        run: "r1",
        items: 1,
        failed: 1,
        usd: 0.02,
        ms: 900,
    });
    expect(store.predictions("r1").size).toBe(1);
});

test("a crash inside or right after the predictions append leaves a run that continues", () => {
    const store = smallStore(["a", "b", "c"]);
    store.createRun({ run: "r1", source: "claude" });
    // The complete line of "a", no batch event, and a "b" cut short.
    mkdirSync(join(store.dir, "predictions"), { recursive: true });
    writeFileSync(runFile(store, "r1"), `${JSON.stringify(ok("a"))}\n{"item":"b","fie`);
    expect([...store.predictions("r1").keys()]).toEqual(["a"]);
    store.storeBatch("r1", [ok("b"), ok("c")], { failed: 0, ms: 1 });
    expect([...store.predictions("r1").keys()]).toEqual(["a", "b", "c"]);
    expect([...LabelStore.open(store.root, "small").predictions("r1").keys()]).toEqual(["a", "b", "c"]);
});

test("a partial last event is never read and is cut before the next append", () => {
    const store = smallStore(["a", "b"]);
    store.append({ type: "discard", item: "a", note: "ünscharf" });
    // Cut inside a two-byte character, as a crash may do.
    appendFileSync(store.eventsPath, Buffer.concat([Buffer.from('{"seq":2,"note":"'), Buffer.from([0xc3])]));
    expect(LabelStore.open(store.root, "small").lastSeq()).toBe(1);
    expect(store.lastSeq()).toBe(1);
    expect(store.append({ type: "discard", item: "b" }).seq).toBe(2);
    expect(LabelStore.open(store.root, "small").events().map((event) => event.type)).toEqual(["discard", "discard"]);
});

test("a complete last line without its newline is read, completed and kept by the next append", () => {
    const store = smallStore(["a", "b"]);
    store.append({ type: "discard", item: "a" });
    const merged = JSON.stringify({ seq: 2, at: "2026-12-15T10:20:30Z", type: "discard", item: "b", note: "ü" });
    appendFileSync(store.eventsPath, merged);
    expect(LabelStore.open(store.root, "small").itemState("b").discarded).toBe(true);
    expect(store.append({ type: "send" }).seq).toBe(3);
    expect(read(store.eventsPath).split("\n")[1]).toBe(merged);
    expect(LabelStore.open(store.root, "small").events().map((event) => event.seq)).toEqual([1, 2, 3]);

    // The other files too, also when the file is replaced as a whole by the next write.
    writeFileSync(store.itemsPath, read(store.itemsPath).trimEnd());
    store.addItems(entries([smallItem("c")]));
    expect([...LabelStore.open(store.root, "small").items().keys()]).toEqual(["a", "b", "c"]);
});

/** A store whose clock, read under the lock and before the write, first runs what another process did. */
function interruptedStore(meanwhile: (store: LabelStore) => void): LabelStore {
    let armed = false;
    const { store } = LabelStore.create(freshRoot(), SMALL, {
        now: () => {
            if (armed) {
                armed = false;
                meanwhile(store);
            }
            return FIXED();
        },
    });
    store.addItems(entries([smallItem("a"), smallItem("b")]));
    store.append({ type: "send" });
    armed = true;
    return store;
}

const FOREIGN = JSON.stringify({ seq: 2, at: "2026-12-15T10:20:30Z", type: "discard", item: "b" });

test("a writer whose lock was taken over while it was paused deletes nothing the other one stored", () => {
    const store = interruptedStore(({ eventsPath, lockPath }) => {
        writeFileSync(lockPath, "1 other");
        appendFileSync(eventsPath, `${FOREIGN}\n`);
    });
    expect(() => store.append({ type: "discard", item: "a" })).toThrow("run the command again");
    expect(read(store.eventsPath)).toEndWith(`${FOREIGN}\n`);
    expect(read(store.lockPath)).toBe("1 other");

    rmSync(store.lockPath);
    expect(store.append({ type: "discard", item: "a" }).seq).toBe(3);
    expect(store.itemState("b").discarded).toBe(true);
});

test("an append never cuts a complete line, even one written without the lock", () => {
    const store = interruptedStore(({ eventsPath }) => appendFileSync(eventsPath, `${FOREIGN}\n{"seq":3,`));
    expect(() => store.append({ type: "discard", item: "a" })).toThrow(LabelError);
    expect(read(store.eventsPath)).toContain(`${FOREIGN}\n`);
    expect(store.append({ type: "discard", item: "a" }).seq).toBe(3);
});

test("corrupt stored lines are refused with the file and line, and recover once repaired", () => {
    const store = smallStore(["a"]);
    store.append({ type: "send" });
    const good = read(store.eventsPath);
    const refusals: Array<[string, string]> = [
        ["{broken", "invalid JSON"],
        ['{"seq":2,"at":"x","type":"discard","item":"zz"}', 'item: unknown item "zz"'],
        ['{"seq":1,"at":"x","type":"send"}', "seq must be 2, got 1"],
    ];
    for (const [line, message] of refusals) {
        writeFileSync(store.eventsPath, `${good}${line}\n`);
        expect(() => store.state()).toThrow(`${store.eventsPath} line 2: ${message}`);
    }
    writeFileSync(store.eventsPath, good);
    expect(store.lastSeq()).toBe(1);
});

test("a second store sees appended data, and a file replaced or shrunk under an open store is reloaded", () => {
    const store = smallStore(["a", "b"]);
    const other = LabelStore.open(store.root, "small");
    store.append({ type: "discard", item: "a" });
    expect(other.itemState("a").discarded).toBe(true);
    const one = read(store.eventsPath);
    store.append({ type: "send" });
    expect(other.lastSeq()).toBe(2);

    // Replaced by a longer file through a rename, as git checkout does.
    const events = ["b", "a", "b"].map((item, index) =>
        JSON.stringify({ seq: index + 1, at: "2026-12-15T10:20:30Z", type: "discard", item, note: "longer" }));
    writeFileSync(`${store.eventsPath}.new`, events.join("\n") + "\n");
    renameSync(`${store.eventsPath}.new`, store.eventsPath);
    expect(other.lastSeq()).toBe(3);
    expect(other.itemState("b").discarded).toBe(true);

    // Rewritten in place: same inode, longer again.
    const rewritten = ["restore", "restore", "restore", "restore"].map((type, index) =>
        JSON.stringify({ seq: index + 1, at: "2026-12-15T10:20:30Z", type, item: "a", pad: "x".repeat(60) }));
    writeFileSync(store.eventsPath, rewritten.join("\n") + "\n");
    expect(other.itemState("b").discarded).toBe(false);

    writeFileSync(store.eventsPath, one);
    expect(other.append({ type: "send" }).seq).toBe(2);
    expect(store.itemState("a").discarded).toBe(true);
});

test("two processes storing batches and answers at once lose and repeat nothing", async () => {
    const count = 40;
    const ids = ["x", "y"].flatMap((prefix) => Array.from({ length: count }, (_, index) => `${prefix}${index}`));
    const store = smallStore(ids);
    store.createRun({ run: "r1", source: "claude" });
    store.append({ type: "activate", run: "r1" });
    const script = join(store.root, "worker.ts");
    writeFileSync(script, `
        import { LabelStore } from ${JSON.stringify(join(dirname(import.meta.path), "label-store.ts"))};
        const [root, prefix] = process.argv.slice(2);
        const store = LabelStore.open(root, "small");
        for (let index = 0; index < ${count}; index += 1) {
            const item = prefix + index;
            store.storeBatch("r1", [{ item, fields: { ok: { value: true, confidence: 1 } } }], { failed: 0, ms: 1 });
            store.append({ type: "answer", item, by: prefix, mode: "review", values: { color: "red" } });
        }
    `);
    const workers = ["x", "y"].map((prefix) =>
        Bun.spawn([process.execPath, script, store.root, prefix], { stdout: "inherit", stderr: "inherit" }));
    expect(await Promise.all(workers.map((worker) => worker.exited))).toEqual([0, 0]);

    for (const view of [store, LabelStore.open(store.root, "small")]) {
        expect(view.events().map((event) => event.seq)).toEqual(
            Array.from({ length: 2 + 4 * count }, (_, index) => index + 1),
        );
        expect(view.predictions("r1").size).toBe(2 * count);
        expect([...view.state().items.values()].every((item) => item.settled)).toBe(true);
    }
});

test("a schema change that would orphan labels is refused and leaves the task alone", () => {
    const { store } = LabelStore.create(freshRoot(), TASK, { now: FIXED });
    store.addItems(entries([carItem("a")]));
    store.append({
        type: "answer",
        item: "a",
        by: "me",
        mode: "review",
        values: { color: "red", distance: 50, tags: ["wet"], car: [{ label: "van", box: [0, 0, 1, 1] }] },
    });
    // A superseded answer stays in the log, so its option stays needed.
    store.append({ type: "answer", item: "a", by: "me", mode: "review", values: { color: "blue" } });
    const before = read(store.taskPath);
    const refusals: Array<[object, string]> = [
        [{ id: "other" }, "id cannot change"],
        [{ images: ["front", "left", "rear"] }, "images cannot change once the task has items (1)"],
        [{ fields: TASK.fields.slice(1) }, 'field "parked" cannot be removed'],
        [withField("parked", { type: "number" }), "cannot change its type from boolean to number"],
        [withField("car", { image: "left" }), 'cannot move from picture "front" to "left"'],
        [withField("color", { options: ["blue"] }), 'option "red" cannot be removed, it has human answers (1)'],
        [withField("tags", { options: ["night"] }), 'option "wet" cannot be removed'],
        [withField("car", { options: ["car"] }), 'option "van" cannot be removed'],
        [withField("distance", { max: 40 }), "min and max cannot exclude existing human answers (1)"],
    ];
    for (const [change, message] of refusals) {
        expect(() => store.updateTask((task) => ({ ...task, ...change }))).toThrow(message);
    }
    expect(read(store.taskPath)).toBe(before);
});

function withField(id: string, change: object): object {
    return { fields: TASK.fields.map((field) => (field.id === id ? { ...field, ...change } : field)) };
}

test("allowed task changes reach other stores, and a prediction of a removed option turns unlabelled", () => {
    const store = smallStore(["a"]);
    const other = LabelStore.open(store.root, "small");
    const prediction = {
        item: "a",
        fields: { ok: { value: true, confidence: 0.9 }, color: { value: "red", confidence: 0.9 } },
    };
    store.importPredictions({ run: "r1" }, entries([prediction]));
    store.append({ type: "activate", run: "r1" });
    expect(other.itemState("a").settled).toBe(true);
    store.updateTask((task) => ({
        ...task,
        title: "Renamed",
        fields: [
            task.fields[0],
            { id: "color", label: "Color", type: "choice", options: ["blue", "black"] },
            { id: "extra", label: "Extra", type: "boolean" },
        ],
    }));
    expect(other.task().title).toBe("Renamed");
    expect(other.itemState("a").fields).toEqual({
        ok: { status: "auto", value: true, confidence: 0.9 },
        color: { status: "unlabelled" },
        extra: { status: "unlabelled" },
    });
});

test("the four field states follow the threshold overrides", () => {
    const { store } = LabelStore.create(freshRoot(), TASK, { now: FIXED });
    store.addItems(entries([carItem("a")]));
    store.importPredictions({ run: "r1" }, entries([{
        item: "a",
        fields: {
            parked: { value: true, confidence: 0.8 },
            color: { value: "red", confidence: 0.7 },
            tags: { value: null, confidence: 1 },
            distance: { value: 10, confidence: 0.6 },
            car: { value: [], confidence: 0.95 },
        },
    }]));
    const statuses = () => Object.fromEntries(
        Object.entries(store.itemState("a").fields).map(([id, field]) => [id, field.status]),
    );
    expect(new Set(Object.values(statuses()))).toEqual(new Set(["unlabelled"]));

    store.append({ type: "activate", run: "r1" });
    store.append({
        type: "answer",
        item: "a",
        by: "me",
        mode: "review",
        run: "r1",
        values: { car: null, road: [{ label: "road", points: [[0, 0], [1, 0], [1, 1]], confidence: 0.3 }] },
    });
    expect(statuses()).toEqual({
        parked: "auto",
        color: "uncertain",
        tags: "uncertain",
        distance: "auto",
        car: "human",
        lane: "unlabelled",
        road: "human",
    });
    // Null is a human answer, and a confidence sent back with a shape is dropped.
    expect(store.itemState("a").fields.car).toEqual({ status: "human", value: null, mode: "review", seq: 3 });
    expect(JSON.stringify(store.itemState("a").fields.road)).not.toContain("confidence");

    // A task event moves the fields without their own threshold; `distance` keeps its 0.5.
    store.append({ type: "threshold", value: 0.65 });
    expect(statuses()).toMatchObject({ parked: "auto", color: "auto", tags: "uncertain", distance: "auto" });
    store.append({ type: "threshold", value: 0.99 });
    expect(statuses()).toMatchObject({ parked: "uncertain", distance: "auto" });
    store.append({ type: "threshold", value: 0.7, field: "distance" });
    store.append({ type: "threshold", value: 0.1, field: "parked" });
    expect(statuses()).toMatchObject({ parked: "auto", color: "uncertain", distance: "uncertain" });
    expect(store.state().thresholds).toMatchObject({ parked: 0.1, color: 0.99, distance: 0.7 });
    expect(store.state().items.get("a")).toEqual(store.itemState("a"));
});

test("a blind answer clears the pending sample and survives a later correction", () => {
    const store = smallStore(["a", "b"]);
    const full = (item: string) => ({
        item,
        fields: { ok: { value: true, confidence: 1 }, color: { value: "red", confidence: 1 } },
    });
    store.importPredictions({ run: "r1" }, entries([full("a"), full("b")]));
    store.append({ type: "activate", run: "r1" });
    expect(store.itemState("a")).toMatchObject({ settled: true, sample: null });

    store.append({ type: "sample", items: ["a"] });
    store.append({ type: "answer", item: "a", by: "me", mode: "review", values: { ok: true } });
    expect(store.itemState("a")).toMatchObject({ settled: false, sample: "pending" });

    const blind = store.append({ type: "answer", item: "a", by: "me", mode: "blind", values: { ok: false } });
    store.append({ type: "answer", item: "a", by: "me", mode: "blind", values: { ok: null } });
    const last = store.append({ type: "answer", item: "a", by: "me", mode: "review", values: { ok: true } });
    expect(store.itemState("a")).toMatchObject({
        settled: true,
        sample: "answered",
        blind: { ok: { value: false, seq: blind.seq } },
        fields: { ok: { status: "human", value: true, mode: "review", seq: last.seq } },
    });

    store.append({ type: "discard", item: "a" });
    expect(store.itemState("a")).toMatchObject({ settled: false, discarded: true });
    store.append({ type: "restore", item: "a" });
    expect(store.itemState("a").settled).toBe(true);
});

test("an invalid event is refused and not written", () => {
    const store = smallStore(["a"]);
    const answer = { type: "answer", item: "a", by: "me", mode: "review" } as const;
    expect(() => store.append({ ...answer, values: {} })).toThrow("values must not be empty");
    expect(() => store.append({ ...answer, values: { ok: "yes" } })).toThrow("values.ok must be true, false or null");
    expect(() => store.append({ ...answer, values: { nope: true } })).toThrow('values: unknown field "nope"');
    expect(() => store.append({ type: "sample", items: ["a", "z"] })).toThrow('items[1]: unknown item "z"');
    expect(() => store.append({ type: "threshold", value: 2 })).toThrow("value must be within 0..1");
    expect(() => store.append({ type: "threshold", value: 1, field: "x" })).toThrow('unknown field "x"');
    expect(read(store.eventsPath)).toBe("");
});
