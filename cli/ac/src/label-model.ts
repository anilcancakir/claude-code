import { HubError } from "./hub-files.ts";
import { ID_PATTERN, isRefusedPath, LANGS } from "./review-model.ts";
import type { Lang } from "./review-model.ts";

export const FIELD_TYPES = [
    "boolean",
    "choice",
    "multi",
    "number",
    "box",
    "line",
    "polygon",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** Who produced a run's predictions: a file brought in, or a model asked by the labelling runner. */
export const RUN_SOURCES = [
    "import",
    "claude",
    "kiro",
] as const;
export type RunSource = (typeof RUN_SOURCES)[number];

/** `blind` answers were given without seeing the prediction, so only they measure accuracy. */
export const ANSWER_MODES = [
    "review",
    "blind",
] as const;
export type AnswerMode = (typeof ANSWER_MODES)[number];

export const LABEL_EVENT_TYPES = [
    "answer",
    "discard",
    "restore",
    "sample",
    "unsample",
    "threshold",
    "run",
    "activate",
    "batch",
    "send",
    "export",
] as const;
export type LabelEventType = (typeof LABEL_EVENT_TYPES)[number];

/**
 * One thing to label. `options` holds the answers of a choice or multi field and the shape labels of a
 * box, line or polygon field. `image` is always set on a parsed shape field. `threshold` is the
 * confidence from which a prediction needs no human, overriding the task's.
 */
export interface Field {
    id: string;
    label: string;
    type: FieldType;
    options?: string[];
    unit?: string;
    min?: number;
    max?: number;
    tolerance?: number;
    /** The IoU from which a box or polygon prediction counts as the true shape. */
    overlap?: number;
    image?: string;
    threshold?: number;
}

/** The `task.json` document. `guide` is the labelling convention both the model and the human read. */
export interface Task {
    version: 1;
    id: string;
    title: string;
    lang: Lang;
    guide: string;
    threshold: number;
    /** The accuracy the blind sample must show, 0..1. */
    target: number;
    /** The picture names every item carries. */
    images: string[];
    fields: Field[];
}

/** `path` is project-relative; `width` and `height` are the pixels of the upright picture. */
export interface Picture {
    path: string;
    width: number;
    height: number;
}

export type MetaValue = string | number | boolean | null;

/** `images` holds exactly the picture names of the task. */
export interface Item {
    id: string;
    images: Record<string, Picture>;
    meta: Record<string, MetaValue>;
}

export type Point = [x: number, y: number];

/** `box` is the top-left corner, then the size; all coordinates are fractions of the upright picture. */
export interface BoxShape {
    label: string;
    box: [x: number, y: number, width: number, height: number];
    confidence?: number;
}

/** A line (at least 2 points) or a polygon (at least 3, not repeating the first). */
export interface PointsShape {
    label: string;
    points: Point[];
    confidence?: number;
}

export type Shape = BoxShape | PointsShape;

/** boolean, choice (string), multi (string[]), number or shapes; null means unsure. */
export type FieldValue = boolean | string | number | string[] | Shape[] | null;

export interface PredictedField {
    value: FieldValue;
    confidence: number;
}

/** What one run says about one item; a field it leaves out is unlabelled. */
export interface Prediction {
    item: string;
    fields: Record<string, PredictedField>;
}

/** `per` is how many pictures one model call carries at most. */
export interface RunInput {
    run: string;
    source: RunSource;
    model?: string;
    per?: number;
}

/**
 * An event as a caller describes it; the store assigns `seq` and `at`. In a `batch`, `items` counts the
 * predictions stored and `failed` the items asked for without a usable line.
 */
export type LabelEventInput =
    | {
        type: "answer";
        item: string;
        by: string;
        mode: AnswerMode;
        run?: string;
        values: Record<string, FieldValue>;
    }
    | { type: "discard"; item: string; note?: string }
    | { type: "restore"; item: string }
    | { type: "sample"; items: string[] }
    /** Takes items out of the blind sample; one that has a blind answer already stays in. */
    | { type: "unsample"; items: string[] }
    | { type: "threshold"; value: number; field?: string }
    | ({ type: "run" } & RunInput)
    | { type: "activate"; run: string }
    | {
        type: "batch";
        run: string;
        items: number;
        failed: number;
        usd?: number;
        credits?: number;
        ms: number;
    }
    | { type: "send" }
    /** A dataset went out with `train` items to train on; a sample drawn later could hold some of them. */
    | { type: "export"; train: number };

/** One line of `events.jsonl`; `seq` is the 1-based line number, `at` ISO-8601 UTC at seconds precision. */
export type LabelEvent = LabelEventInput & { seq: number; at: string };

/** An untrusted value and the place an error names, such as `labels.jsonl line 12` or `labels.json[3]`. */
export interface Entry {
    where: string;
    value: unknown;
}

/** Membership test, so a caller passes the Map or Set it already holds. */
export interface Known {
    has(id: string): boolean;
}

/** What an event may refer to. */
export interface EventContext {
    task: Task;
    items: Known;
    runs: Known;
}

export interface RunInfo extends RunInput {
    seq: number;
    at: string;
}

export interface HumanAnswer {
    value: FieldValue;
    mode: AnswerMode;
    seq: number;
}

export interface BlindAnswer {
    value: FieldValue;
    seq: number;
}

export type FieldState =
    | ({ status: "human" } & HumanAnswer)
    | { status: "auto"; value: FieldValue; confidence: number }
    | { status: "uncertain"; value: FieldValue; confidence: number }
    | { status: "unlabelled" };

/**
 * Where one item stands. `sample` is null for an item never sampled, and leaves `pending` with its first
 * blind answer. `blind` keeps the first blind answer per field whatever a later correction says, because
 * accuracy is measured on it. `settled` means nobody has to look at the item any more.
 */
export interface ItemState {
    id: string;
    discarded: boolean;
    sample: "pending" | "answered" | null;
    settled: boolean;
    fields: Record<string, FieldState>;
    blind: Record<string, BlindAnswer>;
}

/**
 * `thresholds` holds the effective threshold per field id; `run` is the active run. `trained` says whether a
 * dataset with training items was ever exported.
 */
export interface TaskState {
    task: Task;
    run: string | null;
    trained: boolean;
    thresholds: Record<string, number>;
    lastSeq: number;
    items: Map<string, ItemState>;
}

interface ItemLedger {
    discarded: boolean;
    sampled: boolean;
    human: Map<string, HumanAnswer>;
    blind: Map<string, BlindAnswer>;
}

/** Everything the event log says, accumulated so that a new event costs its own size, not the log's. */
export interface Ledger {
    lastSeq: number;
    run: string | null;
    trained: boolean;
    runs: Map<string, RunInfo>;
    threshold: number | null;
    fieldThresholds: Map<string, number>;
    items: Map<string, ItemLedger>;
}

/** A user-facing labelling failure; the message names the file line or array index and the field. */
export class LabelError extends HubError {
    override name = "LabelError";
}

/**
 * A well-formed value that the field's current options or range do not admit. Kept apart from
 * corruption because a task change may legitimately leave such values in stored predictions.
 */
class SchemaMismatchError extends LabelError {}

const DEFAULT_THRESHOLD = 0.8;

/** How far a coordinate may leave the picture through rounding before it is refused. */
const ROUNDING = 1e-6;

/** Whether the field's values are shapes drawn on a picture. */
export function isShapeType(type: FieldType): type is "box" | "line" | "polygon" {
    return type === "box" || type === "line" || type === "polygon";
}

/** Runs `parse`, prefixing the message of a LabelError with the place the value came from. */
export function within<T>(where: string, parse: () => T): T {
    try {
        return parse();
    } catch (error) {
        if (error instanceof LabelError) {
            throw new LabelError(`${where}: ${error.message}`);
        }
        throw error;
    }
}

/**
 * Splits an import file into entries: a JSON array, or JSON Lines with blank lines skipped. Throws
 * LabelError naming `source` and the line that is not JSON.
 */
export function parseEntries(text: string, source: string): Entry[] {
    if (text.trimStart().startsWith("[")) {
        const values = within(source, () => parseJson(text)) as unknown[];
        return values.map((value, index) => ({ where: `${source}[${index}]`, value }));
    }
    const entries: Entry[] = [];
    for (const [index, line] of text.split("\n").entries()) {
        if (line.trim() !== "") {
            const where = `${source} line ${index + 1}`;
            entries.push({ where, value: within(where, () => parseJson(line)) });
        }
    }
    return entries;
}

/** JSON.parse with a LabelError for malformed input. */
export function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch (error) {
        if (error instanceof SyntaxError) {
            throw new LabelError(`invalid JSON (${error.message})`);
        }
        throw error;
    }
}

/**
 * Validates an untrusted task document and returns a copy with the defaults filled in, holding only the
 * known fields. Throws LabelError naming the field, for example `fields[2].options is required`.
 */
export function parseTask(value: unknown): Task {
    const task = record(value, "");
    if (task.version !== 1) {
        throw new LabelError("version must be 1");
    }
    const threshold = optional(task.threshold, "threshold", fraction) ?? DEFAULT_THRESHOLD;
    const images = optional(task.images, "images", (raw, where) => list(raw, where, parseKey)) ?? ["image"];
    unique(images, "images");
    notEmptyList(images, "images");
    const fields = list(task.fields, "fields", (raw, where) => parseField(raw, where, images));
    unique(fields.map((field) => field.id), "fields");
    notEmptyList(fields, "fields");
    return {
        version: 1,
        id: parseLabelId(task.id, "id"),
        title: nonEmpty(task.title, "title"),
        lang: oneOf(task.lang, LANGS, "lang"),
        guide: string(task.guide, "guide"),
        threshold,
        target: optional(task.target, "target", fraction) ?? threshold,
        images,
        fields,
    };
}

/**
 * Throws LabelError when replacing `before` by `after` would orphan stored labels: another id, a removed
 * or retyped field, a shape field moved to another picture, other pictures once items exist, or an
 * option or range that a human answer in `events` (superseded ones included, they stay in the log) needs.
 */
export function assertTaskChange(
    before: Task,
    after: Task,
    events: readonly LabelEvent[],
    itemCount: number,
): void {
    if (after.id !== before.id) {
        throw new LabelError(`id cannot change from "${before.id}" to "${after.id}"`);
    }
    const samePictures = after.images.length === before.images.length
        && after.images.every((name) => before.images.includes(name));
    if (itemCount > 0 && !samePictures) {
        throw new LabelError(`images cannot change once the task has items (${itemCount})`);
    }
    for (const old of before.fields) {
        const next = after.fields.find((field) => field.id === old.id);
        if (next === undefined) {
            throw new LabelError(`field "${old.id}" cannot be removed`);
        }
        if (next.type !== old.type) {
            throw new LabelError(
                `field "${old.id}" cannot change its type from ${old.type} to ${next.type}; add a new field instead`,
            );
        }
        if (isShapeType(old.type) && next.image !== old.image) {
            throw new LabelError(`field "${old.id}" cannot move from picture "${old.image}" to "${next.image}"`);
        }
        const answers = humanValues(events, old.id);
        for (const option of old.options ?? []) {
            const count = next.options?.includes(option) ? 0 : answers.filter((value) => uses(value, option)).length;
            if (count > 0) {
                throw new LabelError(
                    `field "${old.id}": option ${quote(option)} cannot be removed, it has human answers (${count})`,
                );
            }
        }
        const outside = answers.filter((value) => typeof value === "number" && !inRange(next, value)).length;
        if (outside > 0) {
            throw new LabelError(
                `field "${old.id}": min and max cannot exclude existing human answers (${outside})`,
            );
        }
    }
}

/** Validates one item against the task's pictures; `meta` defaults to empty. */
export function parseLabelItem(value: unknown, task: Task): Item {
    const item = record(value, "");
    const id = parseLabelId(item.id, "id");
    const pictures = record(item.images, "images");
    const unknown = Object.keys(pictures).find((name) => !task.images.includes(name));
    if (unknown !== undefined) {
        throw new LabelError(`images: unknown picture ${quote(unknown)}, the task has ${task.images.join(", ")}`);
    }
    return {
        id,
        images: Object.fromEntries(
            task.images.map((name) => [name, parsePicture(pictures[name], `images.${name}`)]),
        ),
        meta: optional(item.meta, "meta", parseMeta) ?? {},
    };
}

/**
 * Validates one prediction for one of `items`. With `dropMismatched`, a field whose value the current
 * options or range no longer admit is left out instead of refused: a stored prediction is immutable, and
 * the task may have lost an option since.
 */
export function parsePrediction(
    value: unknown,
    task: Task,
    items: Known,
    opts: { dropMismatched?: boolean } = {},
): Prediction {
    const prediction = record(value, "");
    const item = knownId(prediction.item, items, "item", "item");
    const fields: Record<string, PredictedField> = {};
    for (const [id, raw] of Object.entries(record(prediction.fields, "fields"))) {
        const field = knownField(task, id, "fields");
        try {
            fields[id] = parsePredictedField(raw, field, `fields.${id}`);
        } catch (error) {
            if (!(opts.dropMismatched && error instanceof SchemaMismatchError)) {
                throw error;
            }
        }
    }
    return { item, fields };
}

/**
 * Checks one prediction out of a model reply without throwing on a bad one, so a runner keeps the good
 * lines and asks again for the rest. `items` is what the reply may speak about, usually the batch.
 */
export function checkPrediction(
    value: unknown,
    task: Task,
    items: Known,
): { ok: true; prediction: Prediction } | { ok: false; reason: string } {
    try {
        return { ok: true, prediction: parsePrediction(value, task, items) };
    } catch (error) {
        if (error instanceof LabelError) {
            return { ok: false, reason: error.message };
        }
        throw error;
    }
}

/** Validates one event, including that every item, run, field and option it names exists. */
export function parseEvent(value: unknown, context: EventContext): LabelEvent {
    const event = record(value, "");
    return {
        seq: whole(event.seq, "seq", 1),
        at: nonEmpty(event.at, "at"),
        ...parseEventBody(event, context),
    };
}

export function emptyLedger(): Ledger {
    return {
        lastSeq: 0,
        run: null,
        trained: false,
        runs: new Map(),
        threshold: null,
        fieldThresholds: new Map(),
        items: new Map(),
    };
}

/** Folds the next validated event into `ledger`, in place. */
export function applyEvent(ledger: Ledger, event: LabelEvent): void {
    ledger.lastSeq = event.seq;
    switch (event.type) {
        case "answer": {
            const entry = ledgerItem(ledger, event.item);
            for (const [field, value] of Object.entries(event.values)) {
                entry.human.set(field, { value, mode: event.mode, seq: event.seq });
                if (event.mode === "blind" && !entry.blind.has(field)) {
                    entry.blind.set(field, { value, seq: event.seq });
                }
            }
            return;
        }
        case "discard":
            ledgerItem(ledger, event.item).discarded = true;
            return;
        case "restore":
            ledgerItem(ledger, event.item).discarded = false;
            return;
        case "sample":
            for (const item of event.items) {
                ledgerItem(ledger, item).sampled = true;
            }
            return;
        case "unsample":
            for (const item of event.items) {
                const entry = ledgerItem(ledger, item);
                entry.sampled &&= entry.blind.size > 0;
            }
            return;
        case "threshold":
            if (event.field === undefined) {
                ledger.threshold = event.value;
            } else {
                ledger.fieldThresholds.set(event.field, event.value);
            }
            return;
        case "run": {
            const { type: _type, ...info } = event;
            ledger.runs.set(event.run, info);
            return;
        }
        case "activate":
            ledger.run = event.run;
            return;
        case "export":
            ledger.trained ||= event.train > 0;
            return;
        case "batch":
        case "send":
            return;
    }
}

/**
 * The confidence from which a prediction of `field` stands without a human. A field threshold beats the
 * task's, and for each the latest event beats task.json.
 */
export function fieldThreshold(task: Task, ledger: Ledger, field: Field): number {
    return ledger.fieldThresholds.get(field.id) ?? field.threshold ?? ledger.threshold ?? task.threshold;
}

/** Whether a prediction stands without a human. A threshold of 1 lets none through, not even a stated 1. */
export function isAccepted(predicted: PredictedField, threshold: number): boolean {
    return predicted.value !== null && threshold < 1 && predicted.confidence >= threshold;
}

/** The state of one item, from the ledger and the active run's prediction for it. */
export function itemState(task: Task, ledger: Ledger, id: string, prediction: Prediction | undefined): ItemState {
    const entry = ledger.items.get(id);
    const fields: Record<string, FieldState> = {};
    let labelled = true;
    for (const field of task.fields) {
        const state = fieldState(entry?.human.get(field.id), prediction?.fields[field.id], () =>
            fieldThreshold(task, ledger, field));
        fields[field.id] = state;
        labelled &&= state.status === "human" || state.status === "auto";
    }
    const blind = Object.fromEntries(entry?.blind ?? []);
    const discarded = entry?.discarded ?? false;
    const sample = !entry?.sampled ? null : entry.blind.size > 0 ? "answered" : "pending";
    return {
        id,
        discarded,
        sample,
        settled: labelled && !discarded && sample !== "pending",
        fields,
        blind,
    };
}

/** The state of the whole task, items in their stored order. `predictions` are the active run's. */
export function taskState(
    task: Task,
    ledger: Ledger,
    items: Iterable<string>,
    predictions: ReadonlyMap<string, Prediction>,
): TaskState {
    const states = new Map<string, ItemState>();
    for (const id of items) {
        states.set(id, itemState(task, ledger, id, predictions.get(id)));
    }
    return {
        task,
        run: ledger.run,
        thresholds: Object.fromEntries(
            task.fields.map((field) => [field.id, fieldThreshold(task, ledger, field)]),
        ),
        lastSeq: ledger.lastSeq,
        trained: ledger.trained,
        items: states,
    };
}

/** Throws LabelError unless `value` is a valid id, which also makes it a safe path segment. */
export function parseLabelId(value: unknown, path: string): string {
    const text = string(value, path);
    if (!ID_PATTERN.test(text)) {
        throw new LabelError(`${path} ${quote(text)} must match ${ID_PATTERN.source}`);
    }
    return text;
}

function fieldState(
    human: HumanAnswer | undefined,
    predicted: PredictedField | undefined,
    threshold: () => number,
): FieldState {
    if (human !== undefined) {
        return { status: "human", ...human };
    }
    if (predicted === undefined) {
        return { status: "unlabelled" };
    }
    return { status: isAccepted(predicted, threshold()) ? "auto" : "uncertain", ...predicted };
}

function ledgerItem(ledger: Ledger, id: string): ItemLedger {
    let entry = ledger.items.get(id);
    if (entry === undefined) {
        entry = {
            discarded: false,
            sampled: false,
            human: new Map(),
            blind: new Map(),
        };
        ledger.items.set(id, entry);
    }
    return entry;
}

function humanValues(events: readonly LabelEvent[], field: string): FieldValue[] {
    return events.flatMap((event) => {
        const value = event.type === "answer" ? event.values[field] : undefined;
        return value === undefined ? [] : [value];
    });
}

function uses(value: FieldValue, option: string): boolean {
    if (Array.isArray(value)) {
        return value.some((entry) => (typeof entry === "string" ? entry : entry.label) === option);
    }
    return value === option;
}

function parseField(value: unknown, path: string, images: readonly string[]): Field {
    const field = record(value, path);
    const type = oneOf(field.type, FIELD_TYPES, `${path}.type`);
    const parsed: Field = {
        id: parseKey(field.id, `${path}.id`),
        label: nonEmpty(field.label, `${path}.label`),
        type,
        options: optional(field.options, `${path}.options`, (raw, where) => list(raw, where, nonEmpty)),
        unit: optional(field.unit, `${path}.unit`, string),
        min: optional(field.min, `${path}.min`, finite),
        max: optional(field.max, `${path}.max`, finite),
        tolerance: optional(field.tolerance, `${path}.tolerance`, nonNegative),
        overlap: optional(field.overlap, `${path}.overlap`, positiveFraction),
        image: optional(field.image, `${path}.image`, string),
        threshold: optional(field.threshold, `${path}.threshold`, fraction),
    };
    if (type === "boolean" || type === "number") {
        if (parsed.options !== undefined) {
            throw new LabelError(`${path}.options does not apply to a ${type} field`);
        }
    } else {
        if (parsed.options === undefined) {
            throw new LabelError(`${path}.options is required for a ${type} field`);
        }
        notEmptyList(parsed.options, `${path}.options`);
        unique(parsed.options, `${path}.options`);
    }
    if (parsed.min !== undefined && parsed.max !== undefined && parsed.min > parsed.max) {
        throw new LabelError(`${path}.min must not exceed max`);
    }
    if (parsed.image !== undefined && !images.includes(parsed.image)) {
        throw new LabelError(
            `${path}.image: unknown picture ${quote(parsed.image)}, the task has ${images.join(", ")}`,
        );
    }
    if (isShapeType(type) && parsed.image === undefined) {
        if (images.length > 1) {
            throw new LabelError(`${path}.image is required for a ${type} field when the task has several pictures`);
        }
        parsed.image = images[0];
    }
    return parsed;
}

function parsePicture(value: unknown, path: string): Picture {
    if (value === undefined) {
        throw new LabelError(`${path} is missing`);
    }
    const picture = record(value, path);
    return {
        path: projectPath(picture.path, `${path}.path`),
        width: whole(picture.width, `${path}.width`, 1),
        height: whole(picture.height, `${path}.height`, 1),
    };
}

function parseMeta(value: unknown, path: string): Record<string, MetaValue> {
    const meta = record(value, path);
    for (const [key, entry] of Object.entries(meta)) {
        const scalar = entry === null
            || typeof entry === "string"
            || typeof entry === "boolean"
            || (typeof entry === "number" && Number.isFinite(entry));
        if (!scalar) {
            throw new LabelError(`${path}: ${quote(key)} must be a string, a number, a boolean or null`);
        }
    }
    return { ...(meta as Record<string, MetaValue>) };
}

function parsePredictedField(value: unknown, field: Field, path: string): PredictedField {
    const predicted = record(value, path);
    // Checked before the value, so that a dropped mismatch never hides a corrupt confidence.
    const stated = optional(predicted.confidence, `${path}.confidence`, fraction);
    const parsed = parseValue(predicted.value, field, `${path}.value`);
    const confidence = stated ?? lowestConfidence(parsed);
    if (confidence === undefined) {
        const why = isShapeType(field.type) ? " unless every one of its shapes states one" : "";
        throw new LabelError(`${path}.confidence is required${why}`);
    }
    return { value: parsed, confidence };
}

/** The lowest shape confidence; undefined for other values, no shapes, or a shape that states none. */
function lowestConfidence(value: FieldValue): number | undefined {
    if (!Array.isArray(value) || value.length === 0) {
        return undefined;
    }
    let lowest = 1;
    for (const shape of value) {
        if (typeof shape === "string" || shape.confidence === undefined) {
            return undefined;
        }
        lowest = Math.min(lowest, shape.confidence);
    }
    return lowest;
}

function parseValue(value: unknown, field: Field, path: string): FieldValue {
    if (value === null) {
        return null;
    }
    switch (field.type) {
        case "boolean":
            if (typeof value !== "boolean") {
                throw new LabelError(`${path} must be true, false or null`);
            }
            return value;
        case "choice":
            return parseFieldOption(value, field, path);
        case "multi": {
            const chosen = list(value, path, (raw, where) => parseFieldOption(raw, field, where));
            unique(chosen, path);
            return chosen;
        }
        case "number": {
            const number = finite(value, path);
            if (!inRange(field, number)) {
                throw new SchemaMismatchError(
                    `${path} must be within ${field.min ?? "-inf"}..${field.max ?? "inf"}, got ${number}`,
                );
            }
            return number;
        }
        case "box":
        case "line":
        case "polygon":
            return list(value, path, (raw, where) => parseShape(raw, field, where));
    }
}

function parseFieldOption(value: unknown, field: Field, path: string): string {
    const option = string(value, path);
    if (!field.options?.includes(option)) {
        throw new SchemaMismatchError(
            `${path}: unknown option ${quote(option)}, expected ${field.options?.join(", ")}`,
        );
    }
    return option;
}

function inRange(field: Field, value: number): boolean {
    return value >= (field.min ?? -Infinity) && value <= (field.max ?? Infinity);
}

function parseShape(value: unknown, field: Field, path: string): Shape {
    const shape = record(value, path);
    // Geometry and confidence come before the label: only a sound shape may count as a mismatch.
    const confidence = optional(shape.confidence, `${path}.confidence`, fraction);
    const geometry = field.type === "box"
        ? { box: parseBox(shape.box, `${path}.box`) }
        : { points: parsePoints(shape.points, `${path}.points`, field.type === "polygon" ? 3 : 2) };
    const parsed: Shape = { label: parseFieldOption(shape.label, field, `${path}.label`), ...geometry };
    if (confidence !== undefined) {
        parsed.confidence = confidence;
    }
    return parsed;
}

function parseBox(value: unknown, path: string): BoxShape["box"] {
    const [left, top, width, height, ...rest] = list(value, path, finite);
    if (
        left === undefined || top === undefined || width === undefined || height === undefined || rest.length > 0
    ) {
        throw new LabelError(`${path} must be [x, y, width, height]`);
    }
    const x = coordinate(left, `${path}[0]`);
    const y = coordinate(top, `${path}[1]`);
    if (left + width > 1 + ROUNDING || top + height > 1 + ROUNDING) {
        throw new LabelError(`${path} must lie inside the picture (0..1)`);
    }
    const box: BoxShape["box"] = [x, y, Math.min(width, 1 - x), Math.min(height, 1 - y)];
    if (box[2] <= 0 || box[3] <= 0) {
        throw new LabelError(`${path} must have a positive width and height`);
    }
    return box;
}

function parsePoints(value: unknown, path: string, least: number): Point[] {
    const points = list(value, path, (raw, where): Point => {
        const [x, y, ...rest] = list(raw, where, finite);
        if (x === undefined || y === undefined || rest.length > 0) {
            throw new LabelError(`${where} must be [x, y]`);
        }
        return [coordinate(x, `${where}[0]`), coordinate(y, `${where}[1]`)];
    });
    if (points.length < least) {
        throw new LabelError(`${path} must hold at least ${least} points`);
    }
    return points;
}

function coordinate(value: number, path: string): number {
    if (value < -ROUNDING || value > 1 + ROUNDING) {
        throw new LabelError(`${path} must lie inside the picture (0..1), got ${value}`);
    }
    return Math.min(1, Math.max(0, value));
}

function parseEventBody(event: Record<string, unknown>, context: EventContext): LabelEventInput {
    const type = oneOf(event.type, LABEL_EVENT_TYPES, "type");
    switch (type) {
        case "answer":
            return {
                type,
                item: knownId(event.item, context.items, "item", "item"),
                by: nonEmpty(event.by, "by"),
                mode: oneOf(event.mode, ANSWER_MODES, "mode"),
                run: optional(event.run, "run", (raw, where) => knownId(raw, context.runs, "run", where)),
                values: parseAnswerValues(event.values, context.task),
            };
        case "discard":
            return {
                type,
                item: knownId(event.item, context.items, "item", "item"),
                note: optional(event.note, "note", string),
            };
        case "restore":
            return { type, item: knownId(event.item, context.items, "item", "item") };
        case "sample":
        case "unsample": {
            const items = list(event.items, "items", (raw, where) => knownId(raw, context.items, "item", where));
            notEmptyList(items, "items");
            unique(items, "items");
            return { type, items };
        }
        case "threshold":
            return {
                type,
                value: fraction(event.value, "value"),
                field: optional(event.field, "field", (raw, where) =>
                    knownField(context.task, string(raw, where), where).id),
            };
        case "run": {
            const run = parseLabelId(event.run, "run");
            if (context.runs.has(run)) {
                throw new LabelError(`run "${run}" already exists`);
            }
            return {
                type,
                run,
                source: oneOf(event.source, RUN_SOURCES, "source"),
                model: optional(event.model, "model", nonEmpty),
                per: optional(event.per, "per", (raw, where) => whole(raw, where, 1)),
            };
        }
        case "activate":
            return { type, run: knownId(event.run, context.runs, "run", "run") };
        case "batch":
            return {
                type,
                run: knownId(event.run, context.runs, "run", "run"),
                items: whole(event.items, "items", 0),
                failed: whole(event.failed, "failed", 0),
                usd: optional(event.usd, "usd", nonNegative),
                credits: optional(event.credits, "credits", nonNegative),
                ms: nonNegative(event.ms, "ms"),
            };
        case "send":
            return { type };
        case "export":
            return { type, train: whole(event.train, "train", 0) };
    }
}

/** A human's values: `null` is an answer, and a confidence copied from a prediction is dropped. */
function parseAnswerValues(value: unknown, task: Task): Record<string, FieldValue> {
    const values: Record<string, FieldValue> = {};
    const entries = Object.entries(record(value, "values"));
    notEmptyList(entries, "values");
    for (const [id, raw] of entries) {
        const parsed = parseValue(raw, knownField(task, id, "values"), `values.${id}`);
        if (Array.isArray(parsed)) {
            for (const entry of parsed) {
                if (typeof entry !== "string") {
                    delete entry.confidence;
                }
            }
        }
        values[id] = parsed;
    }
    return values;
}

function knownField(task: Task, id: string, path: string): Field {
    const field = task.fields.find((candidate) => candidate.id === id);
    if (field === undefined) {
        throw new LabelError(`${path}: unknown field ${quote(id)}`);
    }
    return field;
}

function knownId(value: unknown, known: Known, kind: "item" | "run", path: string): string {
    const id = parseLabelId(value, path);
    if (!known.has(id)) {
        throw new LabelError(`${path}: unknown ${kind} "${id}"`);
    }
    return id;
}

/**
 * A field id or picture name. These key plain objects here and in the browser, where a lookup of
 * "constructor" (the one Object.prototype member the id pattern admits) finds a function when absent.
 */
function parseKey(value: unknown, path: string): string {
    const key = parseLabelId(value, path);
    if (key === "constructor") {
        throw new LabelError(`${path} "constructor" is reserved`);
    }
    return key;
}

/** A normalized forward-slash path that stays inside the project and out of its private files. */
function projectPath(value: unknown, path: string): string {
    const text = nonEmpty(value, path);
    const segments = text.split("/");
    if (text.startsWith("/") || text.includes("\\") || /^[A-Za-z]:/.test(text) || segments.includes("..")) {
        throw new LabelError(`${path} ${quote(text)} must be a project-relative path inside the project`);
    }
    // A lone surrogate survives JSON.parse but makes encodeURIComponent throw in a picture URL.
    if (/\p{Cs}/u.test(text)) {
        throw new LabelError(`${path} must be valid Unicode text`);
    }
    if (isRefusedPath(segments)) {
        throw new LabelError(
            `${path} ${quote(text)} must be normalized and outside .git, .ac (except .ac/design) and .env files`,
        );
    }
    return text;
}

/** Untrusted text for a message: escaped, and short enough that a runaway reply does not flood it. */
function quote(text: string): string {
    return JSON.stringify(text.length > 80 ? `${text.slice(0, 80)}...` : text);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
    const found = allowed.find((candidate) => candidate === value);
    if (found === undefined) {
        throw new LabelError(`${path} must be one of ${allowed.join(", ")}`);
    }
    return found;
}

function record(value: unknown, path: string): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new LabelError(path === "" ? "must be an object" : `${path} must be an object`);
    }
    return value as Record<string, unknown>;
}

function list<T>(value: unknown, path: string, parse: (entry: unknown, path: string) => T): T[] {
    if (!Array.isArray(value)) {
        throw new LabelError(`${path} must be an array`);
    }
    return value.map((entry, index) => parse(entry, `${path}[${index}]`));
}

function notEmptyList(entries: readonly unknown[], path: string): void {
    if (entries.length === 0) {
        throw new LabelError(`${path} must not be empty`);
    }
}

function unique(entries: readonly string[], path: string): void {
    const seen = new Set<string>();
    for (const [index, entry] of entries.entries()) {
        if (seen.has(entry)) {
            throw new LabelError(`${path}[${index}] duplicates ${quote(entry)}`);
        }
        seen.add(entry);
    }
}

function optional<T>(value: unknown, path: string, parse: (raw: unknown, path: string) => T): T | undefined {
    return value === undefined ? undefined : parse(value, path);
}

function string(value: unknown, path: string): string {
    if (typeof value !== "string") {
        throw new LabelError(`${path} must be a string`);
    }
    return value;
}

function nonEmpty(value: unknown, path: string): string {
    const text = string(value, path);
    if (text.trim() === "") {
        throw new LabelError(`${path} must not be empty`);
    }
    return text;
}

function finite(value: unknown, path: string): number {
    if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new LabelError(`${path} must be a number`);
    }
    return value;
}

function nonNegative(value: unknown, path: string): number {
    const number = finite(value, path);
    if (number < 0) {
        throw new LabelError(`${path} must be >= 0`);
    }
    return number;
}

/** A share that 0 is not one of: an IoU of 0 would count any shape as the true one. */
function positiveFraction(value: unknown, path: string): number {
    const number = finite(value, path);
    if (number <= 0 || number > 1) {
        throw new LabelError(`${path} must be above 0 and at most 1, got ${number}`);
    }
    return number;
}

function whole(value: unknown, path: string, least: number): number {
    const number = finite(value, path);
    if (!Number.isInteger(number) || number < least) {
        throw new LabelError(`${path} must be a whole number >= ${least}`);
    }
    return number;
}

function fraction(value: unknown, path: string): number {
    const number = finite(value, path);
    if (number < 0 || number > 1) {
        throw new LabelError(`${path} must be within 0..1, got ${number}`);
    }
    return number;
}
