import { createHash, randomBytes } from "node:crypto";
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { isErrno } from "./hub-files.ts";
import { ImageSizeError, readImageSize } from "./image-size.ts";
import { isShapeType, LabelError, parseJson, within } from "./label-model.ts";
import type {
    Field,
    FieldType,
    FieldValue,
    Item,
    ItemState,
    Shape,
    Task,
    TaskState,
} from "./label-model.ts";
import type { LabelStore } from "./label-store.ts";
import { isRefusedPath } from "./review-model.ts";

export const EXPORT_FORMATS = [
    "metadata",
    "classes",
    "yolo",
    "coco",
] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const SPLIT_NAMES = [
    "train",
    "val",
    "test",
] as const;
export type SplitName = (typeof SPLIT_NAMES)[number];

/** Shares of the items, each 0..1, adding up to 1. */
export type SplitRatios = Record<SplitName, number>;

export interface ExportOptions {
    format: ExportFormat;
    out: string;
    /** The field of the classes, yolo and coco formats; needed only when several could be meant. */
    field?: string;
    /** The picture of the classes format; needed only when the task has several. */
    image?: string;
    split?: SplitRatios;
    /** An item meta key whose equal values stay in one split. */
    groupBy?: string;
    /** With `groupBy` naming a time, the length of the time block that stays in one split. */
    blockMinutes?: number;
    /**
     * Values of `groupBy` whose items are the test split, and no others are; the rest share train and val in
     * the proportion of `split`.
     */
    holdOut?: readonly string[];
    seed?: string;
    /** Leaves out every value the model was trusted with. */
    onlyHuman?: boolean;
    /** Lets items of the blind sample into train, where they no longer measure a model trained on it. */
    trainOnSample?: boolean;
    replace?: boolean;
    /** The caller's accuracy report, written to dataset.json as is. */
    quality: unknown;
}

/**
 * Why something is not in the dataset. All count items, except `modelAccepted`, which counts the field
 * values `onlyHuman` dropped (the same number in the single-field formats). `heldOut` are blind sample items
 * that belong to train.
 */
export type LeftOutReason =
    | "discarded"
    | "pending"
    | "unlabelled"
    | "uncertain"
    | "unsure"
    | "modelAccepted"
    | "heldOut";

export interface ExportReport {
    format: ExportFormat;
    /** The real absolute path of the dataset. */
    out: string;
    items: number;
    pictures: number;
    splits: Record<SplitName, number>;
    /** Field id to value (or shape label) to how often it was written; `(unsure)` stands for null. */
    values: Record<string, Record<string, number>>;
    /** Written field values by who gave them. */
    sources: { human: number; model: number };
    leftOut: Record<LeftOutReason, number>;
    /** Pictures whose EXIF orientation is not 1: the labels are upright, so a reader must honour it. */
    exifRotated: number;
    warnings: string[];
}

const GENERATOR = "ac label";
const MARKER = "dataset.json";
const DEFAULT_SPLIT: SplitRatios = {
    train: 0.8,
    val: 0.1,
    test: 0.1,
};
const PICTURE_EXTENSIONS = [
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
];
const FIELD_TYPES_OF: Record<Exclude<ExportFormat, "metadata">, readonly FieldType[]> = {
    classes: [
        "boolean",
        "choice",
    ],
    yolo: [
        "box",
        "polygon",
    ],
    coco: [
        "box",
        "polygon",
    ],
};
/** How many of the existing values the refusal of an unknown held-out value names. */
const LISTED_VALUES = 20;
/** Longest class directory name in code points; four bytes each still fit a file name. */
const CLASS_NAME_LENGTH = 60;
/** Words Hugging Face reads as a split when they stand alone in a folder name, whatever split the folder is in. */
const SPLIT_WORD =
    /(?<![^ ._-])(train|training|val|valid|validation|dev|test|testing|eval|evaluation)(?=$|[ ._\-0-9])/gi;
/** The year 5138 in seconds; a larger number is a time in milliseconds. */
const LATEST_SECONDS = 1e11;

interface Label {
    value: FieldValue;
    source: "human" | "model";
    confidence?: number;
}

interface PictureFile {
    /** The picture name in the task. */
    name: string;
    /** The file name inside the dataset. */
    file: string;
    /** The resolved source file. */
    real: string;
    width: number;
    height: number;
}

interface Row {
    item: Item;
    split: SplitName;
    labels: Map<string, Label>;
    pictures: PictureFile[];
}

interface Selection {
    /** The one field of the single-field formats. */
    field: Field | undefined;
    fields: readonly Field[];
    pictures: readonly string[];
}

interface Settings {
    split: SplitRatios;
    seed: string;
    onlyHuman: boolean;
    trainOnSample: boolean;
    holdOut: ReadonlySet<string> | undefined;
}

interface ClassDirectory {
    value: string;
    directory: string;
}

/**
 * Writes the settled items of the store's task as a dataset directory: `metadata` (Hugging Face image
 * folder), `classes` (one directory per class), `yolo` (Ultralytics) or `coco`. Each item lands in the split
 * its group key hashes to, so exporting again after adding items moves no old item. A blind sample item that
 * lands in train is left out: the sample is what a model trained on this dataset is measured with next. With
 * `holdOut` the named groups are the test split, the rest hash into train or val, and such a sample item goes
 * to val instead.
 *
 * The dataset is built beside `out` and renamed into place, so a failure leaves `out` as it was. Throws
 * LabelError when the options do not fit the task, a picture is missing, changed or outside the project,
 * or `out` may not be written: the project root or above, `.ac`, a directory holding source pictures, or a
 * non-empty one that is not an earlier dataset named by `replace`.
 */
export function exportDataset(store: LabelStore, options: ExportOptions): ExportReport {
    // 1. Everything that can be refused is checked before anything is written.
    const state = store.state();
    const items = store.items();
    const settings = resolveSettings(options);
    const selection = select(state.task, options);
    if (settings.holdOut !== undefined) {
        assertHeldOutExist(items.values(), options.groupBy!, settings.holdOut);
    }
    const realRoot = realpathSync.native(store.root);
    const out = realTarget(resolve(options.out));
    assertOutLocation(realRoot, out, items.values());
    assertReplaceable(out, options.replace === true);
    const collected = collectRows(realRoot, state, items, selection, settings, options);
    const { rows } = collected;
    if (rows.length === 0) {
        throw new LabelError("no item is settled, so there is nothing to export; see `ac label status`");
    }
    const columns = options.format === "metadata" ? metadataColumns(state.task, rows) : undefined;
    const report = summarize(options.format, out, settings, {
        ...collected,
        warnings: [
            ...collected.warnings,
            ...(columns?.warnings ?? []),
            ...(options.format === "classes" ? emptyClasses(selection.field!, rows) : []),
        ],
    });

    // 2. Build beside the target and swap, so the target is never half a dataset.
    writeSwapped(out, options.replace === true, (dir) => {
        const classes = writeLayout(dir, options.format, selection, rows, columns);
        const { out: _out, format, ...counts } = report;
        writeJson(join(dir, MARKER), {
            generator: GENERATOR,
            format,
            created: new Date().toISOString(),
            task: state.task,
            run: state.run,
            thresholds: state.thresholds,
            quality: options.quality,
            options: {
                field: selection.field?.id,
                image: selection.field === undefined ? undefined : selection.pictures[0],
                split: settings.split,
                groupBy: options.groupBy,
                blockMinutes: options.blockMinutes,
                holdOut: settings.holdOut === undefined ? undefined : [...settings.holdOut],
                seed: settings.seed,
                onlyHuman: settings.onlyHuman,
                trainOnSample: settings.trainOnSample,
            },
            ...counts,
            classes,
            jsonColumns: columns === undefined ? undefined : [...columns.json, ...JSON_EXTRAS],
        });
    });
    return report;
}

function resolveSettings(options: ExportOptions): Settings {
    const split = options.split ?? DEFAULT_SPLIT;
    const ratios = SPLIT_NAMES.map((name) => split[name]);
    const sum = ratios.reduce((total, ratio) => total + ratio, 0);
    if (!ratios.every((ratio) => ratio >= 0 && ratio <= 1) || !(Math.abs(sum - 1) < 1e-9)) {
        throw new LabelError(`split ratios must each be within 0..1 and add up to 1, got ${ratios.join("/")}`);
    }
    if (options.blockMinutes !== undefined) {
        if (options.groupBy === undefined) {
            throw new LabelError("blockMinutes needs groupBy to name the time value");
        }
        if (!(Number.isFinite(options.blockMinutes) && options.blockMinutes > 0)) {
            throw new LabelError(`blockMinutes must be a positive number, got ${options.blockMinutes}`);
        }
    }
    const holdOut = options.holdOut?.length ? new Set(options.holdOut) : undefined;
    if (holdOut !== undefined) {
        if (options.groupBy === undefined) {
            throw new LabelError("holdOut needs groupBy to name the value it holds out");
        }
        if (options.blockMinutes !== undefined) {
            throw new LabelError("holdOut cannot go with blockMinutes, which groups by time block and not by value");
        }
        if (split.train + split.val === 0) {
            throw new LabelError("holdOut needs a train or val share in split for the items it does not hold out");
        }
    }
    return {
        split,
        seed: options.seed ?? "1",
        onlyHuman: options.onlyHuman === true,
        trainOnSample: options.trainOnSample === true,
        holdOut,
    };
}

/** A mistyped value would otherwise hold out nothing, and leave the items it meant in train. */
function assertHeldOutExist(items: Iterable<Item>, groupBy: string, holdOut: ReadonlySet<string>): void {
    const values = new Set<string>();
    for (const item of items) {
        const value = metaValue(item, groupBy);
        if (value !== undefined) {
            values.add(String(value));
        }
    }
    const unknown = [...holdOut].find((value) => !values.has(value));
    if (unknown === undefined) {
        return;
    }
    const listed = [...values].sort().slice(0, LISTED_VALUES).map((value) => JSON.stringify(value)).join(", ");
    const more = values.size > LISTED_VALUES ? ` and ${values.size - LISTED_VALUES} more` : "";
    throw new LabelError(
        `no item has "${groupBy}" ${JSON.stringify(unknown)}; the values are ${listed || "none"}${more}`,
    );
}

/** The fields and pictures the format writes. */
function select(task: Task, options: ExportOptions): Selection {
    const { format } = options;
    if (format === "metadata") {
        // Hugging Face reads any `*_file_name` column as a picture; the `_` keys no field id can spell.
        const taken = task.fields.find((field) => field.id === "file_name" || field.id.endsWith("_file_name"));
        if (taken !== undefined) {
            throw new LabelError(
                `field "${taken.id}" collides with the picture keys of metadata.jsonl; export another format`,
            );
        }
        return {
            field: undefined,
            fields: task.fields,
            pictures: task.images,
        };
    }
    const field = pickField(task, format, options.field);
    let picture: string;
    if (isShapeType(field.type)) {
        // parseTask gives every shape field a picture.
        picture = field.image!;
    } else {
        picture = pickOne("picture", "image", task.images, options.image);
    }
    return {
        field,
        fields: [field],
        pictures: [picture],
    };
}

function pickField(task: Task, format: Exclude<ExportFormat, "metadata">, name: string | undefined): Field {
    const types = FIELD_TYPES_OF[format];
    const wanted = `${format} needs a ${types.join(" or ")} field`;
    const lines = "lines only export in the metadata format";
    const named = name === undefined ? undefined : task.fields.find((field) => field.id === name);
    if (name !== undefined && named === undefined) {
        throw new LabelError(`unknown field ${JSON.stringify(name)}`);
    }
    if (named !== undefined) {
        if (!types.includes(named.type)) {
            const why = named.type === "line" && format !== "classes" ? lines : wanted;
            throw new LabelError(`field "${named.id}" is a ${named.type} field; ${why}`);
        }
        return named;
    }
    const candidates = task.fields.filter((field) => types.includes(field.type));
    if (candidates.length === 0) {
        const hasLine = format !== "classes" && task.fields.some((field) => field.type === "line");
        throw new LabelError(hasLine ? `${wanted}; ${lines}` : `${wanted}, the task has none`);
    }
    const id = pickOne("field", "field", candidates.map((field) => field.id), undefined);
    return candidates.find((field) => field.id === id)!;
}

function pickOne(kind: string, option: string, candidates: readonly string[], chosen: string | undefined): string {
    if (chosen !== undefined) {
        if (!candidates.includes(chosen)) {
            throw new LabelError(`unknown ${kind} ${JSON.stringify(chosen)}, expected ${candidates.join(", ")}`);
        }
        return chosen;
    }
    const [only, ...others] = candidates;
    if (only === undefined || others.length > 0) {
        throw new LabelError(`several ${kind}s fit (${candidates.join(", ")}); name one with --${option}`);
    }
    return only;
}

interface Collected {
    rows: Row[];
    leftOut: Record<LeftOutReason, number>;
    exifRotated: number;
    warnings: string[];
}

/** The items to write with their labels, split and checked pictures, and the count of what stays out. */
function collectRows(
    realRoot: string,
    state: TaskState,
    items: ReadonlyMap<string, Item>,
    selection: Selection,
    settings: Settings,
    options: ExportOptions,
): Collected {
    const rows: Row[] = [];
    const leftOut: Record<LeftOutReason, number> = {
        discarded: 0,
        pending: 0,
        unlabelled: 0,
        uncertain: 0,
        unsure: 0,
        modelAccepted: 0,
        heldOut: 0,
    };
    const files = new Set<string>();
    const trainKeys = new Set<string>();
    const heldKeys: string[] = [];
    let exifRotated = 0;
    for (const [id, itemState] of state.items) {
        if (!itemState.settled) {
            leftOut[unsettledReason(itemState)] += 1;
            continue;
        }
        const labels = new Map<string, Label>();
        for (const field of selection.fields) {
            const answer = itemState.fields[field.id]!;
            if (answer.status === "human") {
                labels.set(field.id, { value: answer.value, source: "human" });
            } else if (answer.status === "auto" && settings.onlyHuman) {
                leftOut.modelAccepted += 1;
            } else if (answer.status === "auto") {
                labels.set(field.id, { value: answer.value, source: "model", confidence: answer.confidence });
            }
        }
        if (labels.size === 0) {
            continue;
        }
        // A directory, a label file or an annotation cannot say "unsure"; an empty one would claim "none".
        if (selection.field !== undefined && labels.get(selection.field.id)?.value === null) {
            leftOut.unsure += 1;
            continue;
        }

        const item = items.get(id)!;
        const key = groupKey(item, options.groupBy, options.blockMinutes);
        let split = splitOf(settings, key);
        // Left out rather than moved to test, where it would leak what its group teaches in train. With
        // holdOut, test is the named groups and nothing else, so it goes to val.
        if (split === "train" && itemState.sample !== null && !settings.trainOnSample) {
            heldKeys.push(key);
            if (settings.holdOut === undefined) {
                leftOut.heldOut += 1;
                continue;
            }
            split = "val";
        }
        if (split === "train") {
            trainKeys.add(key);
        }
        const pictures = selection.pictures.map((name) => {
            const { real, orientation } = checkPicture(realRoot, item, name);
            const { path, width, height } = item.images[name]!;
            const extension = extname(path).toLowerCase();
            if (!PICTURE_EXTENSIONS.includes(extension)) {
                throw new LabelError(`item "${id}": ${path} must end in ${PICTURE_EXTENSIONS.join(", ")}`);
            }
            const stem = selection.pictures.length > 1 ? `${id}__${name}` : id;
            const file = `${stem}${extension}`;
            // Ids and picture names may both hold "__", so two items can spell one name.
            if (files.has(file)) {
                throw new LabelError(`item "${id}": the file name ${file} is taken by another item`);
            }
            files.add(file);
            exifRotated += orientation === 1 ? 0 : 1;
            return { name, file, real, width, height };
        });
        rows.push({ item, split, labels, pictures });
    }
    const close = heldKeys.filter((key) => trainKeys.has(key)).length;
    const warnings = close === 0 ? [] : [
        `${close} blind sample items share a "${options.groupBy}" with training items, so \`ac label compare\` `
            + "flatters a model trained on this dataset; trust its result on the test split",
    ];
    const chosenOn = settings.holdOut === undefined ? 0 : rows.filter(({ item, split }) => (
        split === "val" && state.items.get(item.id)!.sample !== null
    )).length;
    if (chosenOn > 0) {
        warnings.push(`${chosenOn} blind sample items are in val, where a training picks its best epoch, so `
            + "`ac label compare` flatters that model too; trust its result on the test split");
    }
    return { rows, leftOut, exifRotated, warnings };
}

function unsettledReason(state: ItemState): LeftOutReason {
    if (state.discarded) {
        return "discarded";
    }
    if (state.sample === "pending") {
        return "pending";
    }
    return Object.values(state.fields).some((field) => field.status === "unlabelled") ? "unlabelled" : "uncertain";
}

/** Resolves a source picture, refusing one that leaves the project or is no longer what was labelled. */
export function checkPicture(realRoot: string, item: Item, name: string): { real: string; orientation: number } {
    const { path, width, height } = item.images[name]!;
    const where = `item "${item.id}": picture ${path}`;
    let real: string;
    try {
        real = realpathSync.native(join(realRoot, path));
    } catch (error) {
        if (isErrno(error, "ENOENT") || isErrno(error, "ENOTDIR")) {
            throw new LabelError(`${where} is missing`);
        }
        throw error;
    }
    // The store checked the path as written; a symlink on the way can still lead anywhere.
    if (!real.startsWith(realRoot + sep) || isRefusedPath(relative(realRoot, real).split(sep))) {
        throw new LabelError(`${where} resolves outside the project or into its private files`);
    }
    try {
        const size = readImageSize(real);
        if (size.width !== width || size.height !== height) {
            throw new LabelError(
                `${where} changed since it was added: ${width}x${height} then, ${size.width}x${size.height} now`,
            );
        }
        return { real, orientation: size.orientation };
    } catch (error) {
        if (error instanceof ImageSizeError) {
            throw new LabelError(`item "${item.id}": ${error.message}`);
        }
        throw error;
    }
}

/** The meta value `key` of an item; undefined when it has none to group by. */
function metaValue(item: Item, key: string): string | number | boolean | undefined {
    const value = Object.hasOwn(item.meta, key) ? item.meta[key] : undefined;
    return value === null || value === "" ? undefined : value;
}

function groupKey(item: Item, groupBy: string | undefined, blockMinutes: number | undefined): string {
    if (groupBy === undefined) {
        return item.id;
    }
    const value = metaValue(item, groupBy);
    if (value === undefined) {
        throw new LabelError(`item "${item.id}" has no meta "${groupBy}", which groupBy needs`);
    }
    if (blockMinutes === undefined) {
        return String(value);
    }
    const seconds = typeof value === "number" ? value : typeof value === "string" ? timeSeconds(value) : NaN;
    if (Math.abs(seconds) >= LATEST_SECONDS) {
        throw new LabelError(`item "${item.id}": meta "${groupBy}" is ${seconds}, which looks like milliseconds; `
            + "blockMinutes needs seconds since the epoch, or an ISO time");
    }
    if (Number.isNaN(seconds)) {
        throw new LabelError(
            `item "${item.id}": meta "${groupBy}" is not a time (ISO, YYYY-MM-DD HH:MM:SS or seconds)`,
        );
    }
    return String(Math.floor(seconds / (blockMinutes * 60)));
}

/** Seconds since the epoch of an ISO or `YYYY-MM-DD HH:MM:SS` text, read as UTC without a zone; else NaN. */
function timeSeconds(text: string): number {
    const match = /^(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)(Z|[+-]\d\d:?\d\d)?)?$/.exec(text);
    if (match === null) {
        return NaN;
    }
    const [, date, time = "00:00", zone = "Z"] = match;
    return Date.parse(`${date}T${time}${zone.replace(/^([+-]\d\d)(\d\d)$/, "$1:$2")}`) / 1000;
}

function splitOf({ split, seed, holdOut }: Settings, key: string): SplitName {
    if (holdOut?.has(key)) {
        return "test";
    }
    const point = createHash("sha256").update(`${seed}\0${key}`).digest().readUInt32BE(0) / 2 ** 32;
    if (holdOut !== undefined) {
        return point < split.train / (split.train + split.val) ? "train" : "val";
    }
    if (point < split.train) {
        return "train";
    }
    // Without the second test, a rounding error in the sum could put an item into a test split of 0.
    return point < split.train + split.val || split.test === 0 ? "val" : "test";
}

function summarize(
    format: ExportFormat,
    out: string,
    { split, holdOut }: Settings,
    { rows, leftOut, exifRotated, warnings }: Collected,
): ExportReport {
    const splits: Record<SplitName, number> = {
        train: 0,
        val: 0,
        test: 0,
    };
    const sources = {
        human: 0,
        model: 0,
    };
    // Maps, because an option may be spelled like an Object.prototype member.
    const values = new Map<string, Map<string, number>>();
    for (const row of rows) {
        splits[row.split] += 1;
        for (const [field, label] of row.labels) {
            sources[label.source] += 1;
            const counts = values.get(field) ?? new Map<string, number>();
            values.set(field, counts);
            for (const name of valueNames(label.value)) {
                counts.set(name, (counts.get(name) ?? 0) + 1);
            }
        }
    }
    return {
        format,
        out,
        items: rows.length,
        pictures: rows.reduce((total, row) => total + row.pictures.length, 0),
        splits,
        values: Object.fromEntries([...values].map(([field, counts]) => [field, Object.fromEntries(counts)])),
        sources,
        leftOut,
        exifRotated,
        warnings: [
            ...SPLIT_NAMES
                // Held-out groups make up test, whatever share the split gives it.
                .filter((name) => (name === "test" && holdOut !== undefined ? true : split[name] > 0))
                .filter((name) => splits[name] === 0)
                .map((name) => `the ${name} split is empty`),
            ...warnings,
        ],
    };
}

function valueNames(value: FieldValue): string[] {
    if (value === null) {
        return ["(unsure)"];
    }
    if (typeof value === "boolean") {
        return [value ? "yes" : "no"];
    }
    if (Array.isArray(value)) {
        return value.map((entry) => (typeof entry === "string" ? entry : entry.label));
    }
    return [String(value)];
}

/** Writes the pictures and labels of the format into `dir`; returns the class directories of `classes`. */
function writeLayout(
    dir: string,
    format: ExportFormat,
    selection: Selection,
    rows: readonly Row[],
    columns: MetadataColumns | undefined,
): ClassDirectory[] | undefined {
    switch (format) {
        case "metadata":
            writeMetadata(dir, selection.fields, rows, columns!);
            return undefined;
        case "classes":
            return writeClasses(dir, selection.field!, rows);
        case "yolo":
            writeYolo(dir, selection.field!, rows);
            return undefined;
        case "coco":
            writeCoco(dir, selection.field!, rows);
            return undefined;
    }
}

/** The columns of metadata.jsonl beside the labels whose keys differ from row to row. */
const JSON_EXTRAS = [
    "_source",
    "_confidence",
    "_meta",
] as const;

interface MetadataColumns {
    /** The key that holds the file name of each picture. */
    pictures: Map<string, string>;
    /** The fields written as JSON text. */
    json: Set<string>;
    warnings: string[];
}

/**
 * How metadata.jsonl spells its columns. Hugging Face reads the type of a column off the values of each split
 * on its own and refuses the dataset when two splits differ, so a list, which may be empty in all of one
 * split, is always JSON text, and so is a field that one split holds no value of. A reader also names a
 * picture column after its key without `_file_name`, where a field of that name would overwrite it.
 */
function metadataColumns(task: Task, rows: readonly Row[]): MetadataColumns {
    const warnings: string[] = [];
    const taken = new Set(task.fields.map((field) => field.id));
    const only = task.images.length === 1;
    const pictures = new Map(task.images.map((name) => {
        const wanted = only ? "image" : name;
        let column = wanted;
        while (taken.has(column)) {
            column += "_image";
        }
        taken.add(column);
        if (column !== wanted) {
            warnings.push(`picture "${name}" is the column "${column}", because a field has its name`);
        }
        return [name, only && column === "image" ? "file_name" : `${column}_file_name`];
    }));

    const json = new Set<string>();
    const used = SPLIT_NAMES.filter((split) => rows.some((row) => row.split === split));
    for (const field of task.fields) {
        const silent = used.filter((split) =>
            !rows.some((row) => row.split === split && (row.labels.get(field.id)?.value ?? null) !== null));
        if (field.type === "multi" || isShapeType(field.type)) {
            json.add(field.id);
        } else if (silent.length > 0 && silent.length < used.length) {
            json.add(field.id);
            const where = `${silent.join(" and ")} ${silent.length === 1 ? "split has" : "splits have"}`;
            warnings.push(`column "${field.id}" holds JSON text, because the ${where} no value that shows its type`);
        }
    }
    return { pictures, json, warnings };
}

function writeMetadata(
    dir: string,
    fields: readonly Field[],
    rows: readonly Row[],
    columns: MetadataColumns,
): void {
    for (const split of SPLIT_NAMES) {
        const lines: string[] = [];
        for (const row of rows.filter((candidate) => candidate.split === split)) {
            copyPictures(join(dir, split), row);
            const labels = [...row.labels];
            const cells: [string, string][] = [
                ...row.pictures.map(({ name, file }): [string, string] =>
                    [columns.pictures.get(name)!, JSON.stringify(file)]),
                ...fields.map(({ id }): [string, string] => {
                    const value = withoutShapeConfidence(row.labels.get(id)?.value ?? null);
                    return [id, columns.json.has(id) ? jsonText(value) : scalar(value)];
                }),
                ["_item", JSON.stringify(row.item.id)],
                ["_source", jsonText(Object.fromEntries(labels.map(([field, label]) => [field, label.source])))],
                ["_confidence", jsonText(Object.fromEntries(
                    labels.flatMap(([field, label]) =>
                        label.confidence === undefined ? [] : [[field, label.confidence]]),
                ))],
                ["_meta", jsonText(row.item.meta)],
            ];
            lines.push(`{${cells.map(([key, cell]) => `${JSON.stringify(key)}:${cell}`).join(",")}}\n`);
        }
        if (lines.length > 0) {
            writeFileSync(join(dir, split, "metadata.jsonl"), lines.join(""), "utf8");
        }
    }
}

function jsonText(value: unknown): string {
    return JSON.stringify(JSON.stringify(value));
}

/** The JSON of a plain value, with a whole number spelled as a fraction: a reader takes 2 for another type than 2.5. */
function scalar(value: unknown): string {
    const text = JSON.stringify(value);
    return typeof value === "number" && Number.isInteger(value) && !text.includes("e") ? `${text}.0` : text;
}

/** A shape's own confidence is dropped: the row states one per field, and a human shape has none. */
function withoutShapeConfidence(value: FieldValue): unknown {
    if (!Array.isArray(value)) {
        return value;
    }
    return value.map((entry: string | Shape) => {
        if (typeof entry === "string") {
            return entry;
        }
        const { confidence: _confidence, ...shape } = entry;
        return shape;
    });
}

function classNames(field: Field): readonly string[] {
    return field.type === "boolean" ? ["yes", "no"] : field.options!;
}

/** A warning per split whose folder of some class stays empty, which torchvision refuses unless told otherwise. */
function emptyClasses(field: Field, rows: readonly Row[]): string[] {
    return SPLIT_NAMES.flatMap((split) => {
        const inSplit = rows.filter((row) => row.split === split);
        const present = new Set(inSplit.flatMap((row) => valueNames(row.labels.get(field.id)!.value)));
        const missing = classNames(field).filter((name) => !present.has(name));
        return inSplit.length === 0 || missing.length === 0
            ? []
            : [`${split} has no picture of ${missing.join(", ")}; torchvision's ImageFolder needs allow_empty=True`];
    });
}

function writeClasses(dir: string, field: Field, rows: readonly Row[]): ClassDirectory[] {
    const classes = classDirectories(classNames(field));
    const directories = new Map(classes.map((entry) => [entry.value, entry.directory]));
    for (const split of SPLIT_NAMES) {
        const inSplit = rows.filter((row) => row.split === split);
        if (inSplit.length === 0) {
            continue;
        }
        // Readers number classes by directory listing, so every split needs the same set.
        for (const { directory } of classes) {
            mkdirSync(join(dir, split, directory), { recursive: true });
        }
        for (const row of inSplit) {
            const [value] = valueNames(row.labels.get(field.id)!.value);
            copyPictures(join(dir, split, directories.get(value!)!), row);
        }
    }
    return classes;
}

/** Option texts are free, so each becomes a safe directory name, distinct even where case is folded. */
function classDirectories(values: readonly string[]): ClassDirectory[] {
    const taken = new Set<string>();
    return values.map((value) => {
        const cleaned = value.normalize("NFC").replace(/[\p{Cc}\p{Cs}/\\:*?"<>|]/gu, "_");
        const named = cleaned.replace(SPLIT_WORD, "$1class");
        const base = [...named].slice(0, CLASS_NAME_LENGTH).join("").trim().replace(/^\.|\.$/g, "_") || "_";
        let directory = base;
        for (let next = 2; taken.has(directory.toUpperCase().toLowerCase()); next += 1) {
            directory = `${base}_${next}`;
        }
        taken.add(directory.toUpperCase().toLowerCase());
        return { value, directory };
    });
}

function writeYolo(dir: string, field: Field, rows: readonly Row[]): void {
    const names = field.options!;
    for (const split of SPLIT_NAMES) {
        mkdirSync(join(dir, "images", split), { recursive: true });
        mkdirSync(join(dir, "labels", split), { recursive: true });
    }
    for (const row of rows) {
        copyPictures(join(dir, "images", row.split), row);
        const lines = shapesOf(row, field).map((shape) => {
            const numbers = "box" in shape
                ? [
                    shape.box[0] + shape.box[2] / 2,
                    shape.box[1] + shape.box[3] / 2,
                    shape.box[2],
                    shape.box[3],
                ]
                : shape.points.flat();
            return [names.indexOf(shape.label), ...numbers.map((number) => number.toFixed(6))].join(" ") + "\n";
        });
        // Written even without shapes: an empty file tells the trainer the picture holds none.
        writeFileSync(join(dir, "labels", row.split, `${row.item.id}.txt`), lines.join(""), "utf8");
    }
    // No `path`: Ultralytics then takes the folder of data.yaml, while `path: .` means its working directory.
    const yaml = [
        ...SPLIT_NAMES.map((split) => `${split}: images/${split}`),
        "names:",
        ...names.map((name, index) => `  ${index}: ${yamlString(name)}`),
    ];
    writeFileSync(join(dir, "data.yaml"), yaml.join("\n") + "\n", "utf8");
}

/** A JSON string is a YAML double-quoted one, except for characters YAML refuses or folds when raw. */
function yamlString(text: string): string {
    return JSON.stringify(text).replace(
        /[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g,
        (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
}

function writeCoco(dir: string, field: Field, rows: readonly Row[]): void {
    const names = field.options!;
    const categories = names.map((name, index) => ({ id: index + 1, name }));
    mkdirSync(join(dir, "annotations"));
    let imageId = 0;
    let annotationId = 0;
    for (const split of SPLIT_NAMES) {
        mkdirSync(join(dir, "images", split), { recursive: true });
        const images: unknown[] = [];
        const annotations: unknown[] = [];
        for (const row of rows.filter((candidate) => candidate.split === split)) {
            copyPictures(join(dir, "images", split), row);
            const { file, width, height } = row.pictures[0]!;
            imageId += 1;
            images.push({ id: imageId, width, height, file_name: file });
            for (const shape of shapesOf(row, field)) {
                annotationId += 1;
                annotations.push({
                    id: annotationId,
                    image_id: imageId,
                    category_id: names.indexOf(shape.label) + 1,
                    ...cocoGeometry(shape, width, height),
                    iscrowd: 0,
                });
            }
        }
        writeJson(join(dir, "annotations", `instances_${split}.json`), {
            // pycocotools before 2.0.11 fails on results without it.
            info: {},
            images,
            annotations,
            categories,
        });
    }
}

/** Pixel geometry of one shape; a polygon's area comes from the shoelace formula. */
function cocoGeometry(
    shape: Shape,
    width: number,
    height: number,
): { bbox: number[]; segmentation: number[][]; area: number } {
    const round = (number: number): number => Math.round(number * 100) / 100;
    if ("box" in shape) {
        const [x, y, boxWidth, boxHeight] = shape.box;
        return {
            bbox: [x * width, y * height, boxWidth * width, boxHeight * height].map(round),
            segmentation: [],
            area: round(boxWidth * width * boxHeight * height),
        };
    }
    const points = shape.points.map(([x, y]) => [x * width, y * height] as const);
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    const doubled = points.reduce((sum, [x, y], index) => {
        const [nextX, nextY] = points[(index + 1) % points.length]!;
        return sum + x * nextY - nextX * y;
    }, 0);
    return {
        bbox: [left, top, Math.max(...xs) - left, Math.max(...ys) - top].map(round),
        segmentation: [points.flat().map(round)],
        area: round(Math.abs(doubled) / 2),
    };
}

/** The shapes of a row's shape field; a settled, not unsure value of one is always a shape list. */
function shapesOf(row: Row, field: Field): Shape[] {
    return row.labels.get(field.id)!.value as Shape[];
}

function copyPictures(dir: string, row: Row): void {
    mkdirSync(dir, { recursive: true });
    for (const picture of row.pictures) {
        copyFileSync(picture.real, join(dir, picture.file));
    }
}

function writeJson(path: string, value: unknown): void {
    writeFileSync(path, JSON.stringify(value, null, 2) + "\n", "utf8");
}

/** Refuses a target whose replacement could take project files or the labelling data with it. */
function assertOutLocation(realRoot: string, out: string, items: Iterable<Item>): void {
    if (isWithin(out, realRoot)) {
        throw new LabelError(`${out} is the project root or contains it; export into a directory of its own`);
    }
    // By name too: a file system that folds case takes `.AC` for `.ac`.
    const inDotAc = relative(realRoot, out).split(sep)[0]?.toLowerCase() === ".ac";
    if (inDotAc || isWithin(realTarget(join(realRoot, ".ac")), out)) {
        throw new LabelError(`${out} is inside ${join(realRoot, ".ac")}; export somewhere else`);
    }
    for (const item of items) {
        for (const picture of Object.values(item.images)) {
            const written = join(realRoot, picture.path);
            if (isWithin(out, written) || isWithin(out, realTarget(written))) {
                throw new LabelError(`${out} holds the source picture ${picture.path}; export somewhere else`);
            }
        }
    }
}

/** Allows a missing or empty directory, and with `replace` an earlier dataset. */
function assertReplaceable(out: string, replace: boolean): void {
    const stat = statSync(out, { throwIfNoEntry: false });
    if (stat === undefined) {
        return;
    }
    if (!stat.isDirectory()) {
        throw new LabelError(`${out} is not a directory`);
    }
    if (readdirSync(out).length === 0) {
        return;
    }
    if (!replace) {
        throw new LabelError(`${out} is not empty; pass --replace to overwrite an earlier dataset`);
    }
    const marker = join(out, MARKER);
    const dataset = existsSync(marker)
        ? within(marker, () => parseJson(readFileSync(marker, "utf8")) as { generator?: unknown } | null)
        : null;
    if (dataset?.generator !== GENERATOR) {
        throw new LabelError(`${out} holds no ${MARKER} written by ${GENERATOR}; it is left alone`);
    }
}

/**
 * Lets `write` fill a sibling directory and renames it to `out`. The old `out` is moved aside first and
 * deleted last, so a crash at any point leaves the old or the new dataset on disk.
 */
function writeSwapped(out: string, replace: boolean, write: (dir: string) => void): void {
    mkdirSync(dirname(out), { recursive: true });
    const unique = `${out}.${process.pid}-${randomBytes(4).toString("hex")}`;
    const temporary = `${unique}.tmp`;
    const aside = `${unique}.old`;
    mkdirSync(temporary);
    try {
        write(temporary);
        // Again, because the directory may have gained files while the pictures were copied.
        assertReplaceable(out, replace);
        const earlier = existsSync(out);
        if (earlier) {
            renameSync(out, aside);
        }
        try {
            renameSync(temporary, out);
        } catch (error) {
            if (earlier) {
                renameSync(aside, out);
            }
            throw error;
        }
        if (earlier) {
            rmSync(aside, { force: true, recursive: true });
        }
    } finally {
        rmSync(temporary, { force: true, recursive: true });
    }
}

/** Whether `path` is `dir` or lies below it. */
function isWithin(dir: string, path: string): boolean {
    return path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

/** The real path of `path`, resolving its deepest existing ancestor when the path itself does not exist. */
function realTarget(path: string): string {
    const missing: string[] = [];
    let current = path;
    for (;;) {
        try {
            return join(realpathSync.native(current), ...missing);
        } catch (error) {
            if (!isErrno(error, "ENOENT") && !isErrno(error, "ENOTDIR")) {
                throw error;
            }
        }
        missing.unshift(basename(current));
        current = dirname(current);
    }
}
