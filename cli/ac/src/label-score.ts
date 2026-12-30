/**
 * Scoring of labelling runs: whether a prediction is right, how sure the blind sample makes us of that,
 * and which items a human should see next. Pure functions; the caller reads the store.
 *
 * Accuracy is measured on the first blind answers of sampled items only, because a random sample is what
 * makes it an estimate of the whole task. Discarded items never count.
 */

import { createHash } from "node:crypto";
import { isAccepted } from "./label-model.ts";
import type {
    BoxShape,
    Field,
    FieldValue,
    Item,
    ItemState,
    LabelEvent,
    Picture,
    Point,
    PointsShape,
    Prediction,
    RunInfo,
    Shape,
    Task,
    TaskState,
} from "./label-model.ts";

export interface Interval {
    low: number;
    high: number;
}

/**
 * `right` of `n` with its 95% interval; `low` and `high` are null when `n` is 0. Where several fields are
 * pooled, `n` counts answers and the interval comes from whole items, so it is wider than `n` suggests.
 */
export interface Score {
    n: number;
    right: number;
    low: number | null;
    high: number | null;
}

/**
 * `auto` covers the predictions that need no human (not null, at or above the threshold), `all` every
 * prediction. `coverage` is `auto.n / all.n`, null when nothing counts. `unsure` is how many predicted
 * fields were left out because the human answered unsure.
 */
export interface Accuracy {
    auto: Score;
    all: Score;
    coverage: number | null;
    unsure: number;
}

/**
 * `items` counts whole sampled items whose fields are all auto, and how many of those are right in every
 * field. An item with a field the human did not answer for sure cannot be judged and is left out.
 */
export interface SampleAccuracy {
    fields: Record<string, Accuracy>;
    overall: Accuracy;
    items: Score;
}

export type ProposalReason = "keep" | "raise" | "lower" | "review-all" | "too-few";

/**
 * `n`, `right` and `low` describe the answers at or above `proposed`, or every answer of the field when
 * `proposed` is null. A `proposed` other than `current` is never below the lowest confidence of the sample.
 * `review-all` means no confidence reaches the target; `too-few` means the sample is too small to show it
 * even if every answer were right.
 */
export interface ThresholdProposal {
    current: number;
    proposed: number | null;
    n: number;
    right: number;
    low: number | null;
    reason: ProposalReason;
}

export type BatchEvent = Extract<LabelEvent, { type: "batch" }>;

/** One run as `compareRuns` takes it: `batches` are the batch events of that run. */
export interface RunResults {
    info: RunInfo;
    predictions: ReadonlyMap<string, Prediction>;
    batches: readonly BatchEvent[];
}

/**
 * One run on the blind sample. `weakest` is the field with the lowest bound over all its predictions, null
 * when none was judged: `all` pools the fields, so three easy ones would hide a bad one. A field with a sure
 * human answer that the run never predicted comes before any other, with an `n` of 0.
 *
 * `shown` is the accuracy against review answers, which were given after
 * seeing a suggestion of the then active run, so it flatters and is not comparable with `all`. `sampled`
 * counts the answered sample items the run predicted, `answered` the ones per field whose blind answer the
 * run has a prediction for; `partialSample` marks a row that lacks such a prediction another run has, so its
 * numbers cannot be compared. The `Per100` figures are per 100 stored predictions, null when unknown;
 * `secondsPer100` adds up call durations, which is not wall time when calls overlap.
 */
export interface RunRow {
    info: RunInfo;
    atThreshold: Score;
    all: Score;
    weakest: { field: string; score: Score } | null;
    coverage: number | null;
    shown: Score;
    sampled: number;
    answered: Record<string, number>;
    partialSample: boolean;
    usdPer100: number | null;
    creditsPer100: number | null;
    secondsPer100: number | null;
    failed: number;
}

/** `confidence` is null for a blind entry, which must not hint at the prediction, and for unlabelled only. */
export interface QueueEntry {
    id: string;
    blind: boolean;
    confidence: number | null;
}

/** One predicted field held against a human's sure answer. */
interface Judged {
    item: string;
    field: string;
    confidence: number;
    auto: boolean;
    /** False for a predicted null, which no threshold ever lets through. */
    stated: boolean;
    right: boolean;
}

interface Judgement {
    judged: Judged[];
    /** The field id of every predicted field the human was unsure about. */
    unsure: string[];
}

type TruthOf = (item: ItemState, field: string) => FieldValue | undefined;

const Z = 1.96;
const DEFAULT_OVERLAP = 0.5;
const LINE_TOLERANCE = 0.02;
/** Float slack, so that a difference of exactly the tolerance passes (1.2 - 1.1 is above 0.1). */
const EPSILON = 1e-9;
/** Cells per side of the grid two polygons are rasterised on. */
const GRID = 256;
/** Points taken along a line, evenly by length, so that how many points drew it does not matter. */
const LINE_SAMPLES = 128;

/** The 95% Wilson score interval of `right` successes in `n` trials; null without trials. */
export function wilson(right: number, n: number): Interval | null {
    if (n === 0) {
        return null;
    }
    const p = right / n;
    const scale = 1 + Z ** 2 / n;
    const center = (p + Z ** 2 / (2 * n)) / scale;
    const half = Z * Math.sqrt(p * (1 - p) / n + Z ** 2 / (4 * n ** 2)) / scale;
    return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

/**
 * Whether `predicted` is right against the human's `truth`; a null on either side never is. Both values
 * must have been parsed for `field`. Shapes must pair one to one by label: boxes and polygons at an IoU of
 * `field.overlap` (0.5) or more, lines within `field.tolerance` of the diagonal of `picture` (only lines
 * read `picture`).
 */
export function matches(
    field: Field,
    truth: FieldValue,
    predicted: FieldValue,
    picture: Pick<Picture, "width" | "height">,
): boolean {
    if (truth === null || predicted === null) {
        return false;
    }
    switch (field.type) {
        case "boolean":
        case "choice":
            return truth === predicted;
        case "multi": {
            const chosen = new Set(truth as string[]);
            const given = predicted as string[];
            return given.length === chosen.size && given.every((option) => chosen.has(option));
        }
        case "number":
            return Math.abs((truth as number) - (predicted as number)) <= (field.tolerance ?? 0) + EPSILON;
        case "box":
            return allPaired(truth as BoxShape[], predicted as BoxShape[], (a, b) =>
                boxIou(a.box, b.box) >= (field.overlap ?? DEFAULT_OVERLAP) - EPSILON);
        case "polygon":
            return allPaired(truth as PointsShape[], predicted as PointsShape[], (a, b) =>
                polygonIou(a.points, b.points) >= (field.overlap ?? DEFAULT_OVERLAP) - EPSILON);
        case "line": {
            const limit = (field.tolerance ?? LINE_TOLERANCE) * Math.hypot(picture.width, picture.height);
            const pixels = (points: Point[]) => points.map(([x, y]): Point => [x * picture.width, y * picture.height]);
            return allPaired(truth as PointsShape[], predicted as PointsShape[], (a, b) =>
                lineDistance(pixels(a.points), pixels(b.points)) <= limit + EPSILON);
        }
    }
}

/**
 * `size` of the ids at random, the same for the same seed whatever order they come in. Each id keeps its
 * place among the others when items are added, so a sample stays mostly the same. A `size` above the count
 * returns every id.
 */
export function drawSample(itemIds: Iterable<string>, size: number, seed: string): string[] {
    return shuffled([...itemIds], seed).slice(0, size);
}

/** How one run's predictions (any run, not only the active one) fare against the blind answers. */
export function sampleAccuracy(
    state: TaskState,
    items: ReadonlyMap<string, Item>,
    predictions: ReadonlyMap<string, Prediction>,
): SampleAccuracy {
    const { judged, unsure } = judge(state, items, predictions, blindTruth);
    const byItem = new Map<string, Judged[]>();
    for (const entry of judged) {
        const entries = byItem.get(entry.item) ?? [];
        entries.push(entry);
        byItem.set(entry.item, entries);
    }
    const whole = [...byItem.values()].filter((entries) =>
        entries.length === state.task.fields.length && entries.every((entry) => entry.auto));
    return {
        fields: Object.fromEntries(state.task.fields.map((field) => [
            field.id,
            accuracy(
                judged.filter((entry) => entry.field === field.id),
                unsure.filter((id) => id === field.id).length,
                fieldScore,
            ),
        ])),
        overall: accuracy(judged, unsure.length, pooledScore),
        items: score(whole.map((entries) => entries.every((entry) => entry.right))),
    };
}

/**
 * Per field, the lowest confidence in the sample from which the Wilson lower bound of the accuracy reaches
 * the task's target. Every candidate is tried: a few answers at the top have a low bound even when all are
 * right, so stopping at the first failure would never propose anything.
 */
export function proposeThresholds(
    state: TaskState,
    items: ReadonlyMap<string, Item>,
    predictions: ReadonlyMap<string, Prediction>,
): Record<string, ThresholdProposal> {
    const { judged } = judge(state, items, predictions, blindTruth);
    return Object.fromEntries(state.task.fields.map((field) => [
        field.id,
        propose(
            judged.filter((entry) => entry.field === field.id && entry.stated),
            state.thresholds[field.id]!,
            state.task.target,
        ),
    ]));
}

/**
 * One row per run on the same blind sample, best first: by how many judgeable fields it left out entirely,
 * then by the lower bound of the weakest field it did answer, then by cost (usd, then credits), unknown last.
 */
export function compareRuns(
    state: TaskState,
    items: ReadonlyMap<string, Item>,
    runs: readonly RunResults[],
): RunRow[] {
    const sample = [...state.items.values()].filter((item) => item.sample === "answered" && !item.discarded);
    const fieldIds = state.task.fields.map((field) => field.id);
    const judgeable = fieldIds.filter((field) => sample.some((item) => (item.blind[field]?.value ?? null) !== null));
    // Per run and field, the sampled items whose blind answer the run has a prediction for.
    const covered = runs.map(({ predictions }) => fieldIds.map((field) => sample
        .filter((item) => item.blind[field] !== undefined && predictions.get(item.id)?.fields[field] !== undefined)
        .map((item) => item.id)));
    const everyCovered = fieldIds.map((_, field) => new Set(covered.flatMap((run) => run[field]!)).size);

    const ranked = runs.map(({ info, predictions, batches }, index) => {
        const { fields, overall } = sampleAccuracy(state, items, predictions);
        const scores = judgeable.map((field) => ({ field, score: fields[field]!.all }));
        const silent = scores.filter((entry) => entry.score.n === 0);
        const [lowest = null] = scores
            .filter((entry) => entry.score.n > 0)
            .sort((a, b) => a.score.low! - b.score.low!);
        const counts = covered[index]!.map((ids) => ids.length);
        const row: RunRow = {
            info,
            atThreshold: overall.auto,
            all: overall.all,
            weakest: silent[0] ?? lowest,
            coverage: overall.coverage,
            shown: pooledScore(judge(state, items, predictions, reviewTruth).judged),
            sampled: sample.filter((item) => predictions.has(item.id)).length,
            answered: Object.fromEntries(fieldIds.map((field, at) => [field, counts[at]!])),
            partialSample: counts.some((count, field) => count < everyCovered[field]!),
            usdPer100: per100(batches, (batch) => batch.usd),
            creditsPer100: per100(batches, (batch) => batch.credits),
            secondsPer100: per100(batches, (batch) => batch.ms / 1000),
            failed: batches.reduce((sum, batch) => sum + batch.failed, 0),
        };
        return { row, silent: silent.length, low: lowest?.score.low ?? -1 };
    });
    return ranked
        .sort((a, b) =>
            a.silent - b.silent
            || b.low - a.low
            || ascending(a.row.usdPer100, b.row.usdPer100)
            || ascending(a.row.creditsPer100, b.row.creditsPer100))
        .map(({ row }) => row);
}

/**
 * The items a human should see, in order. Items with a pending sample are asked blind. The others are the
 * ones with an uncertain or unlabelled field, least confident first and those with only unlabelled fields
 * last; the blind ones are spread evenly among them, at places the seed picks. Discarded items are left
 * out. Before any run is active the queue is the pending sample only: unlabelled items join once one is.
 */
export function buildQueue(state: TaskState, seed: string): QueueEntry[] {
    // 1. Split the work: a pending sample item is asked blind even when it also has uncertain fields.
    const pending: string[] = [];
    const others: QueueEntry[] = [];
    for (const item of state.items.values()) {
        if (item.discarded) {
            continue;
        }
        if (item.sample === "pending") {
            pending.push(item.id);
            continue;
        }
        const fields = Object.values(item.fields);
        const open = fields.some((field) => field.status === "uncertain" || field.status === "unlabelled");
        if (state.run !== null && open) {
            const doubts = fields.flatMap((field) => (field.status === "uncertain" ? [field.confidence] : []));
            others.push({ id: item.id, blind: false, confidence: doubts.length > 0 ? Math.min(...doubts) : null });
        }
    }
    others.sort((a, b) => ascending(a.confidence, b.confidence));

    // 2. One blind item per equal slice of the queue, so they neither cluster nor come on a fixed beat.
    const total = pending.length + others.length;
    const places = new Map<number, string>();
    for (const [index, id] of shuffled(pending, seed).entries()) {
        const start = Math.floor(index * total / pending.length);
        const size = Math.floor((index + 1) * total / pending.length) - start;
        // The tail of the hash, because the head already decided the order.
        places.set(start + Number.parseInt(hash(seed, id).slice(-8), 16) % size, id);
    }

    // 3. Fill the remaining places with the others, in their order.
    let next = 0;
    return Array.from({ length: total }, (_, place) => {
        const id = places.get(place);
        return id === undefined ? others[next++]! : { id, blind: true, confidence: null };
    });
}

/**
 * The field ids of item `id` where its first blind answer and the active run's prediction disagree.
 * `predictions` are the active run's. A field the human was unsure about, or the run left out, has nothing
 * to disagree with.
 */
export function differs(
    state: TaskState,
    id: string,
    items: ReadonlyMap<string, Item>,
    predictions: ReadonlyMap<string, Prediction>,
): string[] {
    const blind = state.items.get(id)?.blind;
    const predicted = predictions.get(id)?.fields;
    return state.task.fields
        .filter((field) => {
            const truth = blind?.[field.id]?.value ?? null;
            const value = predicted?.[field.id]?.value;
            return truth !== null && value !== undefined
                && !matches(field, truth, value, pictureOf(state.task, items.get(id)!, field));
        })
        .map((field) => field.id);
}

function blindTruth(item: ItemState, field: string): FieldValue | undefined {
    return item.sample === null ? undefined : item.blind[field]?.value;
}

function reviewTruth(item: ItemState, field: string): FieldValue | undefined {
    const state = item.fields[field];
    return state?.status === "human" && state.mode === "review" ? state.value : undefined;
}

/** Every predicted field of a kept item that `truthOf` has a human answer for. */
function judge(
    state: TaskState,
    items: ReadonlyMap<string, Item>,
    predictions: ReadonlyMap<string, Prediction>,
    truthOf: TruthOf,
): Judgement {
    const judged: Judged[] = [];
    const unsure: string[] = [];
    for (const item of state.items.values()) {
        if (item.discarded) {
            continue;
        }
        for (const field of state.task.fields) {
            const truth = truthOf(item, field.id);
            const predicted = predictions.get(item.id)?.fields[field.id];
            if (truth === undefined || predicted === undefined) {
                continue;
            }
            if (truth === null) {
                unsure.push(field.id);
                continue;
            }
            const stated = predicted.value !== null;
            judged.push({
                item: item.id,
                field: field.id,
                confidence: predicted.confidence,
                auto: isAccepted(predicted, state.thresholds[field.id]!),
                stated,
                right: matches(field, truth, predicted.value, pictureOf(state.task, items.get(item.id)!, field)),
            });
        }
    }
    return { judged, unsure };
}

/** The picture a field is judged on; a parsed item carries every picture name of its task. */
export function pictureOf(task: Task, item: Item, field: Field): Picture {
    return item.images[field.image ?? task.images[0]!]!;
}

function score(outcomes: readonly boolean[]): Score {
    const n = outcomes.length;
    const right = outcomes.filter(Boolean).length;
    const interval = wilson(right, n);
    return { n, right, low: interval?.low ?? null, high: interval?.high ?? null };
}

/** The score of one field, where every item counts once. */
function fieldScore(judged: readonly Judged[]): Score {
    return score(judged.map((entry) => entry.right));
}

/**
 * The score of several fields together. Its interval is Wilson's at the pooled share, but with the number of
 * independent items the answers are worth instead of the number of answers: (sum of k)^2 / (sum of k^2) for
 * k answers per item, which is the item count when every item has the same k. That fits when the fields of
 * an item are right or wrong together, and is wider than needed when they are less related. The relation is
 * not estimated from the sample, because a sample without a mistake shows none.
 */
function pooledScore(judged: readonly Judged[]): Score {
    const { n, right } = fieldScore(judged);
    if (n === 0) {
        return score([]);
    }
    const perItem = new Map<string, number>();
    for (const { item } of judged) {
        perItem.set(item, (perItem.get(item) ?? 0) + 1);
    }
    const squares = [...perItem.values()].reduce((sum, count) => sum + count ** 2, 0);
    const worth = n ** 2 / squares;
    const { low, high } = wilson(right / n * worth, worth)!;
    return { n, right, low, high };
}

function accuracy(
    judged: readonly Judged[],
    unsure: number,
    measure: (judged: readonly Judged[]) => Score,
): Accuracy {
    const auto = measure(judged.filter((entry) => entry.auto));
    const all = measure(judged);
    return { auto, all, coverage: all.n === 0 ? null : auto.n / all.n, unsure };
}

function propose(answers: readonly Judged[], current: number, target: number): ThresholdProposal {
    const atLeast = (confidence: number) => fieldScore(answers.filter((entry) => entry.confidence >= confidence));
    const lowest = Math.min(...answers.map((entry) => entry.confidence));
    // A cascade states 0 where two models disagreed; a threshold of 0 would accept exactly those unseen.
    const stated = answers.map((entry) => entry.confidence).filter((confidence) => confidence > 0);
    const candidates = [...new Set(stated)].sort((a, b) => a - b);
    for (const [index, candidate] of candidates.entries()) {
        const { n, right, low } = atLeast(candidate);
        if (low !== null && low >= target) {
            // A threshold of 1 accepts nothing, so a stated 1 is reached from anywhere above the next lower
            // one. When nothing lower was seen, no new threshold has evidence and the current one stays.
            const below = candidates[index - 1] ?? 0;
            const between = lowest === 1 || (current > below && current < 1) ? current : (below + 1) / 2;
            const proposed = candidate < 1 ? candidate : between;
            const reason = proposed === current ? "keep" : proposed > current ? "raise" : "lower";
            return { current, proposed, n, right, low, reason };
        }
    }
    const { n, right, low } = atLeast(0);
    const provable = (wilson(n, n)?.low ?? -1) >= target;
    return { current, proposed: null, n, right, low, reason: provable ? "review-all" : "too-few" };
}

/** The rate over the batches that state the amount; null when none of them stored a prediction. */
function per100(batches: readonly BatchEvent[], amount: (batch: BatchEvent) => number | undefined): number | null {
    let total = 0;
    let items = 0;
    for (const batch of batches) {
        const value = amount(batch);
        if (value !== undefined) {
            total += value;
            items += batch.items;
        }
    }
    return items === 0 ? null : 100 * total / items;
}

/** Ascending, unknown last. */
function ascending(a: number | null, b: number | null): number {
    if (a === null || b === null) {
        return Number(a === null) - Number(b === null);
    }
    return a - b;
}

function hash(seed: string, id: string): string {
    return createHash("sha256").update(`${seed}\0${id}`).digest("hex");
}

/** The ids ordered by their hash under `seed`, which does not depend on the order they came in. */
function shuffled(ids: readonly string[], seed: string): string[] {
    return ids
        .map((id) => ({ id, key: hash(seed, id) }))
        .sort((a, b) => a.key.localeCompare(b.key))
        .map((entry) => entry.id);
}

/**
 * Whether every truth shape pairs with its own predicted shape of the same label that is `close` to it,
 * none left over. Re-seats earlier pairs when needed, so the order of the shapes never decides.
 */
function allPaired<T extends Shape>(truth: T[], predicted: T[], close: (a: T, b: T) => boolean): boolean {
    if (truth.length !== predicted.length) {
        return false;
    }
    const fits = truth.map((a) => predicted.map((b) => a.label === b.label && close(a, b)));
    const holders = new Map<number, number>();
    const seat = (row: number, tried: Set<number>): boolean => fits[row]!.some((fit, column) => {
        if (!fit || tried.has(column)) {
            return false;
        }
        tried.add(column);
        const holder = holders.get(column);
        if (holder !== undefined && !seat(holder, tried)) {
            return false;
        }
        holders.set(column, row);
        return true;
    });
    return truth.every((_, row) => seat(row, new Set()));
}

function boxIou(a: BoxShape["box"], b: BoxShape["box"]): number {
    const width = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
    const height = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
    const shared = width * height;
    return shared / (a[2] * a[3] + b[2] * b[3] - shared);
}

/** IoU counted on a grid over both polygons' common bounding box, filled by the even-odd rule. */
function polygonIou(a: Point[], b: Point[]): number {
    const every = [...a, ...b];
    const left = Math.min(...every.map(([x]) => x));
    const top = Math.min(...every.map(([, y]) => y));
    const cellWidth = (Math.max(...every.map(([x]) => x)) - left) / GRID;
    const cellHeight = (Math.max(...every.map(([, y]) => y)) - top) / GRID;
    let shared = 0;
    let union = 0;
    for (let row = 0; row < GRID; row++) {
        const y = top + (row + 0.5) * cellHeight;
        const inA = crossings(a, y);
        const inB = crossings(b, y);
        for (let column = 0; column < GRID; column++) {
            const x = left + (column + 0.5) * cellWidth;
            const first = inA.filter((edge) => edge > x).length % 2 === 1;
            const second = inB.filter((edge) => edge > x).length % 2 === 1;
            shared += Number(first && second);
            union += Number(first || second);
        }
    }
    return union === 0 ? 0 : shared / union;
}

/** Where the polygon's edges cross the horizontal line at `y`. */
function crossings(polygon: Point[], y: number): number[] {
    return polygon.flatMap(([x1, y1], index) => {
        const [x2, y2] = polygon[(index + 1) % polygon.length]!;
        return (y1 > y) === (y2 > y) ? [] : [x1 + (y - y1) / (y2 - y1) * (x2 - x1)];
    });
}

/** The mean distance from points along either line to the other line, both directions weighed equally. */
function lineDistance(a: Point[], b: Point[]): number {
    const mean = (from: Point[], to: Point[]) =>
        along(from).reduce((sum, point) => sum + toLine(point, to), 0) / LINE_SAMPLES;
    return (mean(a, b) + mean(b, a)) / 2;
}

/** LINE_SAMPLES points spaced evenly by length along the line, both ends included. */
function along(line: Point[]): Point[] {
    const segments = line.slice(1).map((end, index) => {
        const start = line[index]!;
        return { start, end, length: Math.hypot(end[0] - start[0], end[1] - start[1]) };
    });
    const total = segments.reduce((sum, segment) => sum + segment.length, 0);
    let current = 0;
    let before = 0;
    return Array.from({ length: LINE_SAMPLES }, (_, index): Point => {
        const target = total * index / (LINE_SAMPLES - 1);
        while (current < segments.length - 1 && before + segments[current]!.length < target) {
            before += segments[current]!.length;
            current++;
        }
        const { start, end, length } = segments[current]!;
        const t = length === 0 ? 0 : (target - before) / length;
        return [start[0] + t * (end[0] - start[0]), start[1] + t * (end[1] - start[1])];
    });
}

/** The distance from `point` to the nearest segment of the line. */
function toLine([x, y]: Point, line: Point[]): number {
    let nearest = Infinity;
    for (let index = 1; index < line.length; index++) {
        const [x1, y1] = line[index - 1]!;
        const [x2, y2] = line[index]!;
        const dx = x2 - x1;
        const dy = y2 - y1;
        const squared = dx * dx + dy * dy;
        const t = squared === 0 ? 0 : Math.min(1, Math.max(0, ((x - x1) * dx + (y - y1) * dy) / squared));
        nearest = Math.min(nearest, Math.hypot(x - x1 - t * dx, y - y1 - t * dy));
    }
    return nearest;
}
