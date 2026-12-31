import { expect, test } from "bun:test";
import { applyEvent, emptyLedger, parseTask, taskState } from "./label-model.ts";
import type {
    Field,
    FieldValue,
    Item,
    LabelEventInput,
    Point,
    Prediction,
    Shape,
    Task,
    TaskState,
} from "./label-model.ts";
import {
    buildQueue,
    compareRuns,
    differs,
    drawSample,
    matches,
    proposeThresholds,
    sampleAccuracy,
    wilson,
} from "./label-score.ts";
import type { BatchEvent, RunResults } from "./label-score.ts";

const TASK = parseTask({
    version: 1,
    id: "cars",
    title: "Cars",
    lang: "en",
    guide: "",
    target: 0.8,
    fields: [
        { id: "parked", label: "Parked", type: "boolean" },
        { id: "color", label: "Color", type: "choice", options: ["red", "blue"] },
    ],
});

const PICTURE = { path: "a.png", width: 400, height: 300 };
const SEED = "seed";

function ids(count: number, prefix = "i"): string[] {
    return Array.from({ length: count }, (_, index) => `${prefix}${String(index).padStart(3, "0")}`);
}

function itemMap(list: readonly string[]): Map<string, Item> {
    return new Map(list.map((id) => [id, { id, images: { image: PICTURE }, meta: {} }]));
}

/** A prediction of `parked` and, when given, `color`, both at `confidence`. */
function predict(id: string, confidence: number, parked: boolean | null = true, color?: string): Prediction {
    return {
        item: id,
        fields: {
            parked: { value: parked, confidence },
            ...(color === undefined ? {} : { color: { value: color, confidence } }),
        },
    };
}

function byItem(predictions: readonly Prediction[]): Map<string, Prediction> {
    return new Map(predictions.map((prediction) => [prediction.item, prediction]));
}

function answer(
    item: string,
    values: Record<string, FieldValue>,
    mode: "blind" | "review" = "blind",
): LabelEventInput {
    return { type: "answer", item, by: "me", mode, values };
}

function stateOf(
    list: readonly string[],
    events: readonly LabelEventInput[],
    predictions: ReadonlyMap<string, Prediction> = new Map(),
    task: Task = TASK,
): TaskState {
    const ledger = emptyLedger();
    events.forEach((event, index) => applyEvent(ledger, { ...event, seq: index + 1, at: "2026-12-25T00:00:00Z" }));
    return taskState(task, ledger, list, predictions);
}

/** Sampled items answered `parked: true` blind, one per confidence; `wrong` indexes are predicted false. */
function sampled(confidences: readonly number[], wrong: readonly number[] = []) {
    const list = ids(confidences.length);
    const predictions = byItem(list.map((id, index) =>
        predict(id, confidences[index]!, !wrong.includes(index))));
    const events: LabelEventInput[] = [
        { type: "sample", items: list },
        ...list.map((id) => answer(id, { parked: true })),
    ];
    return { state: stateOf(list, events), items: itemMap(list), predictions };
}

function field(type: Field["type"], extra: Partial<Field> = {}): Field {
    return { id: "f", label: "F", type, ...extra };
}

function box(x: number, y: number, size = 0.2, label = "car"): Shape {
    return { label, box: [x, y, size, size] };
}

function shape(points: Point[], label = "road"): Shape {
    return { label, points };
}

const same = (f: Field, truth: FieldValue, predicted: FieldValue) => matches(f, truth, predicted, PICTURE);

test("wilson gives the known intervals", () => {
    const interval = wilson(95, 100)!;
    expect(interval.low).toBeCloseTo(0.888, 3);
    expect(interval.high).toBeCloseTo(0.978, 3);
    expect(wilson(16, 16)!.low).toBeGreaterThan(0.8);
    expect(wilson(16, 16)!.low).toBeLessThan(0.81);
    expect(wilson(15, 15)!.low).toBeLessThan(0.8);
    expect(wilson(15, 15)!.low).toBeGreaterThan(0.79);
    expect(wilson(0, 5)!.low).toBe(0);
    expect(wilson(0, 0)).toBeNull();
});

test("scalar, multi and number fields match as their type says", () => {
    expect(same(field("boolean"), true, true)).toBe(true);
    expect(same(field("boolean"), true, false)).toBe(false);
    expect(same(field("choice"), "red", "blue")).toBe(false);
    expect(same(field("multi"), ["a", "b"], ["b", "a"])).toBe(true);
    expect(same(field("multi"), ["a", "b"], ["a"])).toBe(false);
    expect(same(field("multi"), ["a"], ["a", "b"])).toBe(false);
    expect(same(field("multi"), [], [])).toBe(true);
    expect(same(field("number"), 3, 3)).toBe(true);
    expect(same(field("number"), 3, 3.1)).toBe(false);
    expect(same(field("number", { tolerance: 0.1 }), 1.1, 1.2)).toBe(true);
    expect(same(field("number", { tolerance: 0.1 }), 1.1, 1.31)).toBe(false);
    expect(same(field("boolean"), true, null)).toBe(false);
    expect(same(field("boolean"), null, null)).toBe(false);
});

test("boxes pair one to one by label and overlap, in any order", () => {
    const boxes = field("box");
    const truth = [box(0, 0), box(0.5, 0.5)];
    expect(same(boxes, truth, [box(0.51, 0.5), box(0, 0.01)])).toBe(true);
    expect(same(boxes, truth, [box(0, 0)])).toBe(false);
    expect(same(boxes, truth, [box(0, 0), box(0.5, 0.5), box(0.7, 0)])).toBe(false);
    expect(same(boxes, truth, [box(0, 0), box(0.5, 0.5, 0.2, "van")])).toBe(false);
    expect(same(boxes, truth, [box(0, 0), box(0.7, 0.7)])).toBe(false);
    expect(same(boxes, [], [])).toBe(true);
});

test("a pairing the highest overlap would block is still found", () => {
    // The first truth box overlaps the first prediction most, yet the second truth box fits only that one.
    const truth = [box(0.1, 0), box(0.14, 0)];
    const predicted = [box(0.11, 0), box(0.05, 0)];
    expect(same(field("box"), truth, predicted)).toBe(true);
    expect(same(field("box"), [...truth].reverse(), predicted)).toBe(true);
});

test("polygons match by rasterised overlap", () => {
    const polygons = field("polygon");
    const square = shape([[0, 0], [0.4, 0], [0.4, 0.4], [0, 0.4]]);
    const rotated = shape([[0.4, 0.4], [0, 0.4], [0, 0], [0.4, 0]]);
    const shifted = shape([[0.3, 0], [0.7, 0], [0.7, 0.4], [0.3, 0.4]]);
    const triangle = shape([[0, 0], [0.4, 0], [0, 0.4]]);
    expect(same(polygons, [square], [rotated])).toBe(true);
    expect(same(polygons, [square], [shifted])).toBe(false);
    // Half the square: an IoU of 0.5 is on the boundary, give or take the grid.
    expect(same(polygons, [square], [shape([[0, 0], [0.4, 0], [0.4, 0.21], [0, 0.21]])])).toBe(true);
    expect(same(polygons, [triangle], [shape([[0.4, 0.4], [0.4, 0], [0, 0.4]])])).toBe(false);
    expect(same(polygons, [square, shifted], [shifted, square])).toBe(true);
    expect(same(polygons, [square], [])).toBe(false);
});

test("a field's overlap sets how much a predicted shape must cover the true one, 0.5 without one", () => {
    // An IoU of 0.6.
    const truth = [box(0, 0)];
    const predicted = [box(0.05, 0)];
    expect(same(field("box"), truth, predicted)).toBe(true);
    expect(same(field("box", { overlap: 0.6 }), truth, predicted)).toBe(true);
    expect(same(field("box", { overlap: 0.7 }), truth, predicted)).toBe(false);
    expect(same(field("box", { overlap: 1 }), truth, truth)).toBe(true);

    // Half the square, an IoU of 0.525 on the grid.
    const square = shape([[0, 0], [0.4, 0], [0.4, 0.4], [0, 0.4]]);
    const half = shape([[0, 0], [0.4, 0], [0.4, 0.21], [0, 0.21]]);
    expect(same(field("polygon"), [square], [half])).toBe(true);
    expect(same(field("polygon", { overlap: 0.7 }), [square], [half])).toBe(false);
});

test("lines match by mean distance in picture pixels, however many points drew them", () => {
    const lines = field("line");
    const two = shape([[0, 0.5], [1, 0.5]]);
    const many = shape([[1, 0.5], [0.9, 0.5], [0.85, 0.5], [0, 0.5]]);
    expect(same(lines, [two], [many])).toBe(true);
    // The diagonal is 500 px, so the default tolerance is 10 px: 0.03 of the height is 9 px.
    expect(same(lines, [two], [shape([[0, 0.53], [1, 0.53]])])).toBe(true);
    expect(same(lines, [two], [shape([[0, 0.54], [1, 0.54]])])).toBe(false);
    // The same fraction of the width is 12 px.
    expect(same(lines, [shape([[0.5, 0], [0.5, 1]])], [shape([[0.53, 0], [0.53, 1]])])).toBe(false);
    // A short piece of a long line is far from most of it.
    expect(same(lines, [two], [shape([[0, 0.5], [0.3, 0.5]])])).toBe(false);
    expect(same(lines, [two], [two, two])).toBe(false);
});

test("a sample depends on the seed, not on the input order, and survives new items", () => {
    const list = ids(50);
    const first = drawSample(list, 10, SEED);
    expect(first).toHaveLength(10);
    expect(drawSample([...list].reverse(), 10, SEED)).toEqual(first);
    expect(drawSample(list, 10, "other")).not.toEqual(first);
    expect(drawSample(list, 99, SEED).sort()).toEqual(list);

    const kept = drawSample([...list, ...ids(5, "new")], 10, SEED).filter((id) => !id.startsWith("new"));
    expect(kept).toEqual(first.slice(0, kept.length));
});

test("accuracy counts sampled blind answers, auto and all apart", () => {
    const list = ["a", "b", "c", "d", "gone", "unsampled"];
    const predictions = byItem([
        predict("a", 0.9, true, "red"),
        predict("b", 0.9, false, "red"),
        predict("c", 0.5, true),
        predict("d", 0.9, null, "blue"),
        predict("gone", 0.9, false),
        predict("unsampled", 0.9, false),
    ]);
    const state = stateOf(list, [
        { type: "sample", items: ["a", "b", "c", "d", "gone"] },
        answer("a", { parked: true, color: "red" }),
        answer("b", { parked: true, color: null }),
        answer("c", { parked: true, color: "red" }),
        answer("d", { parked: true, color: "blue" }),
        answer("gone", { parked: true }),
        answer("unsampled", { parked: true }),
        // A later correction must not move the number.
        answer("a", { parked: false }, "review"),
        { type: "discard", item: "gone" },
    ]);
    const result = sampleAccuracy(state, itemMap(list), predictions);
    expect(result.fields.parked).toMatchObject({
        auto: { n: 2, right: 1 },
        all: { n: 4, right: 2 },
        coverage: 0.5,
        unsure: 0,
    });
    expect(result.fields.color).toMatchObject({ auto: { n: 2, right: 2 }, all: { n: 2, right: 2 }, unsure: 1 });
    expect(result.overall).toMatchObject({ auto: { n: 4, right: 3 }, all: { n: 6, right: 4 }, unsure: 1 });
    expect(result.items).toMatchObject({ n: 1, right: 1 });
});

test("the proposal is the lowest passing confidence, past a mistake at the very top", () => {
    const confidences = Array.from({ length: 40 }, (_, index) => 0.5 + index * 0.01);
    const { state, items, predictions } = sampled(confidences, [39, 0, 1, 2, 3, 4, 5, 6, 7]);
    const proposal = proposeThresholds(state, items, predictions).parked!;
    // The top candidate is 0 of 1. 31 of 33 still has a lower bound of 0.804, 31 of 34 no longer 0.8.
    expect(proposal).toMatchObject({ current: 0.8, proposed: confidences[7], n: 33, right: 31, reason: "lower" });
    expect(proposal.low).toBeGreaterThanOrEqual(0.8);
});

test("equal confidences are one candidate", () => {
    const { state, items, predictions } = sampled(Array<number>(20).fill(0.9));
    expect(proposeThresholds(state, items, predictions).parked).toMatchObject({
        proposed: 0.9,
        n: 20,
        right: 20,
        reason: "raise",
    });
    expect(proposeThresholds(state, items, predictions).color).toEqual({
        current: 0.8,
        proposed: null,
        n: 0,
        right: 0,
        low: null,
        reason: "too-few",
    });
});

test("never proposes 0, the confidence of an answer two models disagreed on", () => {
    const { state, items, predictions } = sampled(Array<number>(20).fill(0));
    expect(proposeThresholds(state, items, predictions).parked).toMatchObject({ proposed: null, n: 20 });
});

test("no passing candidate is review-all, or too-few when nothing could pass", () => {
    const bad = sampled(Array<number>(20).fill(0.9), [0, 1, 2, 3, 4, 5]);
    expect(proposeThresholds(bad.state, bad.items, bad.predictions).parked).toMatchObject({
        proposed: null,
        n: 20,
        right: 14,
        reason: "review-all",
    });
    const few = sampled(Array<number>(15).fill(0.9));
    expect(proposeThresholds(few.state, few.items, few.predictions).parked).toMatchObject({
        proposed: null,
        n: 15,
        reason: "too-few",
    });
});

test("a threshold of 1 accepts nothing, and a proposal at full confidence stays below it", () => {
    const task = parseTask({ ...TASK, threshold: 1, target: 0.8 });
    const list = ids(20);
    // Right wherever it says 1, wrong at 0.9.
    const predictions = byItem(list.map((id, index) => predict(id, index < 17 ? 1 : 0.9, index < 17)));
    const events: LabelEventInput[] = [
        { type: "sample", items: list },
        ...list.map((id) => answer(id, { parked: true })),
    ];
    const judged = sampleAccuracy(stateOf(list, events, predictions, task), itemMap(list), predictions);
    expect(judged.fields.parked!.auto.n).toBe(0);
    expect(stateOf(list, [], predictions, task).items.get("i000")!.fields.parked!.status).toBe("uncertain");

    const proposal = proposeThresholds(stateOf(list, events, predictions, parseTask({ ...TASK, target: 0.81 })),
        itemMap(list), predictions).parked!;
    expect(proposal).toMatchObject({ n: 17, right: 17, reason: "raise" });
    expect(proposal.proposed).toBeGreaterThan(0.9);
    expect(proposal.proposed).toBeLessThan(1);
});

test("a run is judged by its weakest field, which the pooled accuracy hides", () => {
    const list = ids(40);
    const state = stateOf(list, [
        { type: "sample", items: list },
        ...list.map((id) => answer(id, { parked: true, color: "red" })),
    ]);
    const run = (name: string, parked: number, color: number): RunResults => ({
        info: { run: name, source: "claude", seq: 1, at: "" },
        predictions: byItem(list.map((id, index) => predict(id, 0.9, index < parked, index < color ? "red" : "blue"))),
        batches: [],
    });
    const rows = compareRuns(state, itemMap(list), [run("uneven", 40, 28), run("even", 33, 33)]);
    expect(rows.map((row) => row.info.run)).toEqual(["even", "uneven"]);
    expect(rows[1]).toMatchObject({ all: { right: 68 }, weakest: { field: "color", score: { n: 40, right: 28 } } });
});

test("runs are ordered by accuracy then cost, and a run missing items is flagged", () => {
    const list = ids(20);
    const all = byItem(list.map((id) => predict(id, 0.9)));
    const half = byItem(list.slice(0, 10).map((id) => predict(id, 0.9)));
    const state = stateOf(list, [
        { type: "sample", items: list },
        ...list.map((id) => answer(id, { parked: true })),
        answer("i000", { color: "red" }, "review"),
    ]);
    const batch = (cost: Partial<BatchEvent>): BatchEvent => ({
        type: "batch",
        run: "r",
        seq: 1,
        at: "",
        items: 20,
        failed: 0,
        ms: 4000,
        ...cost,
    });
    const run = (name: string, predictions: RunResults["predictions"], batches: BatchEvent[]): RunResults => ({
        info: { run: name, source: "claude", seq: 1, at: "" },
        predictions,
        batches,
    });
    const rows = compareRuns(state, itemMap(list), [
        run("half", half, []),
        run("dear", all, [batch({ usd: 2 })]),
        run("cheap", all, [batch({ usd: 1, failed: 3 }), batch({ items: 0, usd: 0.2 })]),
    ]);
    expect(rows.map((row) => row.info.run)).toEqual(["cheap", "dear", "half"]);
    expect(rows[0]).toMatchObject({
        all: { n: 20, right: 20 },
        coverage: 1,
        sampled: 20,
        partialSample: false,
        usdPer100: 6,
        creditsPer100: null,
        secondsPer100: 40,
        failed: 3,
        shown: { n: 0, low: null },
    });
    expect(rows[2]).toMatchObject({ sampled: 10, partialSample: true, usdPer100: null, secondsPer100: null });

    const colored = byItem(list.map((id) => predict(id, 0.9, true, "red")));
    const [row] = compareRuns(state, itemMap(list), [run("colored", colored, [])]);
    expect(row).toMatchObject({ shown: { n: 1, right: 1 } });
});

test("at full confidence alone no lower threshold is proposed", () => {
    const { state, items, predictions } = sampled(Array<number>(20).fill(1));
    const proposed = (threshold: number) =>
        proposeThresholds({ ...state, thresholds: { ...state.thresholds, parked: threshold } }, items, predictions)
            .parked;
    expect(proposed(1)).toMatchObject({ proposed: 1, n: 20, right: 20, reason: "keep" });
    expect(proposed(0.8)).toMatchObject({ proposed: 0.8, reason: "keep" });

    // Zeros were seen, so a value between them and 1 is backed on both sides.
    const mixed = sampled([...Array<number>(5).fill(0), ...Array<number>(20).fill(1)], [0, 1, 2, 3, 4]);
    mixed.state.thresholds.parked = 1;
    expect(proposeThresholds(mixed.state, mixed.items, mixed.predictions).parked).toMatchObject({
        proposed: 0.5,
        n: 20,
        right: 20,
        reason: "lower",
    });
});

test("a run without answers for a field ranks last and is flagged, whatever its other fields show", () => {
    const list = ids(20);
    const state = stateOf(list, [
        { type: "sample", items: list },
        ...list.map((id) => answer(id, { parked: true, color: "red" })),
    ]);
    const run = (name: string, predictions: readonly Prediction[]): RunResults => ({
        info: { run: name, source: "claude", seq: 1, at: "" },
        predictions: byItem(predictions),
        batches: [],
    });
    const rows = compareRuns(state, itemMap(list), [
        run("silent", list.map((id) => predict(id, 0.9))),
        run("gaps", list.map((id, index) => predict(id, 0.9, true, index < 18 ? "red" : undefined))),
        run("full", list.map((id, index) => predict(id, 0.9, true, index < 10 ? "red" : "blue"))),
    ]);
    expect(rows.map((row) => [row.info.run, row.partialSample, row.answered])).toEqual([
        ["gaps", true, { parked: 20, color: 18 }],
        ["full", false, { parked: 20, color: 20 }],
        ["silent", true, { parked: 20, color: 0 }],
    ]);
    expect(rows[2]).toMatchObject({ sampled: 20, weakest: { field: "color", score: { n: 0, low: null } } });
});

test("a field the human was never sure about does not decide the order", () => {
    const list = ids(20);
    const state = stateOf(list, [
        { type: "sample", items: list },
        ...list.map((id) => answer(id, { parked: true, color: null })),
    ]);
    const [row] = compareRuns(state, itemMap(list), [{
        info: { run: "r", source: "claude", seq: 1, at: "" },
        predictions: byItem(list.map((id) => predict(id, 0.9))),
        batches: [],
    }]);
    expect(row).toMatchObject({ partialSample: false, weakest: { field: "parked" } });
});

const RELATED = parseTask({
    ...TASK,
    fields: ["a", "b", "c", "d"].map((id) => ({ id, label: id, type: "boolean" })),
});

/** The four fields of every item answered true and predicted alike, right on the items `right` picks. */
function related(count: number) {
    const list = ids(count);
    const alike = (value: boolean) => Object.fromEntries(RELATED.fields.map(({ id }) => [id, value]));
    const state = stateOf(list, [
        { type: "sample", items: list },
        ...list.map((id) => answer(id, alike(true))),
    ], new Map(), RELATED);
    const items = itemMap(list);
    return (right: (index: number) => boolean) => sampleAccuracy(state, items, byItem(list.map((item, index) => {
        const answered = { value: right(index), confidence: 0.9 };
        return { item, fields: Object.fromEntries(RELATED.fields.map(({ id }) => [id, answered])) };
    })));
}

test("the pooled interval counts items, not fields, and keeps a width at 100% right", () => {
    const { overall, fields } = related(20)(() => true);
    expect(overall.all).toEqual({ n: 80, right: 80, ...wilson(20, 20)! });
    expect(overall.auto).toEqual(overall.all);
    expect(fields.a!.all).toEqual({ n: 20, right: 20, ...wilson(20, 20)! });

    // One item more wrong never raises the lower bound.
    const lows = [0, 1, 2, 3].map((wrong) => related(20)((index) => index >= wrong).overall.all.low!);
    expect(lows).toEqual([...lows].sort((a, b) => b - a));
});

test("the pooled 95% interval covers the truth about 95% of the time for four fields that move together", () => {
    // A fixed linear congruential generator (Numerical Recipes), so that the test never flickers.
    let seed = 20261225;
    const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 2 ** 32;
    };
    const trials = 2_000;
    const measure = related(60);
    for (const truth of [0.8, 0.9]) {
        let covered = 0;
        for (let trial = 0; trial < trials; trial++) {
            const { low, high } = measure(() => random() < truth).overall.all;
            covered += Number(low! <= truth && truth <= high!);
        }
        expect(covered / trials).toBeGreaterThan(0.93);
        expect(covered / trials).toBeLessThan(0.98);
    }
});

test("before a run the queue is the pending sample only", () => {
    const state = stateOf(["a", "b", "c"], [{ type: "sample", items: ["b"] }]);
    expect(buildQueue(state, SEED)).toEqual([{ id: "b", blind: true, confidence: null }]);
});

test("the queue runs least confident first, unlabelled last, with blind items spread among them", () => {
    const list = ["sure", "low", "mid", "none", "gone", "done", ...ids(3, "s")];
    const predictions = byItem([
        predict("sure", 0.9, true, "red"),
        predict("low", 0.2, true, "red"),
        predict("mid", 0.6, true, "red"),
        predict("s000", 0.1),
        predict("gone", 0.1),
    ]);
    const state = stateOf(list, [
        { type: "run", run: "r", source: "import" },
        { type: "activate", run: "r" },
        { type: "sample", items: [...ids(3, "s"), "gone", "done"] },
        { type: "discard", item: "gone" },
        answer("done", { parked: true, color: "red" }),
    ], predictions);
    const queue = buildQueue(state, SEED);
    expect(queue.filter((entry) => !entry.blind)).toEqual([
        { id: "low", blind: false, confidence: 0.2 },
        { id: "mid", blind: false, confidence: 0.6 },
        { id: "none", blind: false, confidence: null },
    ]);
    // Three blind among six: one in each pair.
    expect([0, 2, 4].map((start) => queue.slice(start, start + 2).filter((entry) => entry.blind).length))
        .toEqual([1, 1, 1]);
    expect(queue.filter((entry) => entry.blind).map((entry) => entry.id).sort()).toEqual(ids(3, "s"));
    expect(buildQueue(state, SEED)).toEqual(queue);
});

test("differs lists the fields whose blind answer the prediction misses", () => {
    const list = ["a"];
    const state = stateOf(list, [{ type: "sample", items: list }, answer("a", { parked: true, color: "blue" })]);
    expect(differs(state, "a", itemMap(list), byItem([predict("a", 0.9, true, "red")]))).toEqual(["color"]);
    expect(differs(state, "a", itemMap(list), byItem([predict("a", 0.9, null)]))).toEqual(["parked"]);
    expect(differs(state, "a", itemMap(list), new Map())).toEqual([]);
    const unsure = stateOf(list, [answer("a", { parked: null })]);
    expect(differs(unsure, "a", itemMap(list), byItem([predict("a", 0.9)]))).toEqual([]);
});
