import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Command } from "commander";
import { HubError, isErrno } from "./hub-files.ts";
import { openBrowser, relaunchServe, sleep, waitForServer } from "./hub-serve.ts";
import { ImageSizeError, readImageSize } from "./image-size.ts";
import { EXPORT_FORMATS, exportDataset, SPLIT_NAMES } from "./label-export.ts";
import type { ExportReport, SplitRatios } from "./label-export.ts";
import {
    isShapeType,
    LabelError,
    parseEntries,
    parseEvent,
    parseJson,
    parseLabelId,
    within,
} from "./label-model.ts";
import type {
    AnswerMode,
    Entry,
    EventContext,
    FieldState,
    FieldValue,
    Item,
    ItemState,
    Picture,
    Task,
    TaskState,
} from "./label-model.ts";
import { buildQueue, compareRuns, drawSample, proposeThresholds, sampleAccuracy } from "./label-score.ts";
import type { CascadeModel, CascadePlan, CascadeReport } from "./label-cascade.ts";
import type { LabelRunPlan, LabelRunReport, RunCost } from "./label-run.ts";
import type { BatchEvent, RunRow, Score, ThresholdProposal } from "./label-score.ts";
import { LabelStore } from "./label-store.ts";
import type { AppendInput } from "./label-store.ts";
import { ID_PATTERN, isRefusedPath } from "./review-model.ts";

/** Below this many sampled items the sample is too small to say anything about accuracy. */
const MIN_SAMPLE = 30;
const DEFAULT_SAMPLE = 100;
/** How many failed items the end of a run names. */
const MAX_FAILED_IDS = 10;
const DEFAULT_WATCH_INTERVAL_MS = 500;
const DEFAULT_PARALLEL = "4";
const DEFAULT_TIMEOUT_SECONDS = "600";
const DEFAULT_AUDIT = "10%";
const DEFAULT_RUNNER = "claude";
/** The exit code of a run that a signal ended. SIGHUP too: the CLIs are not in the closed terminal's group. */
const SIGNAL_EXIT = {
    SIGHUP: 129,
    SIGINT: 130,
    SIGTERM: 143,
} as const;
type StopSignal = keyof typeof SIGNAL_EXIT;
const PICTURE_EXTENSIONS: readonly string[] = [
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
];
const BLIND_NOTE = "blind, answer first";

interface DirOpts {
    readonly dir: string;
}

interface JsonOpts extends DirOpts {
    readonly json?: boolean;
}

interface AddOpts extends DirOpts {
    readonly images?: string;
    readonly items?: string;
}

interface SampleOpts extends DirOpts {
    readonly size: string;
    readonly seed?: string;
}

interface PredictOpts extends DirOpts {
    readonly run: string;
    readonly from: string;
    readonly model?: string;
    readonly pixels?: boolean;
    readonly activate?: boolean;
}

interface RunOpts extends DirOpts {
    readonly runner: string;
    readonly model: string;
    readonly per?: string;
    readonly parallel: string;
    readonly sample?: boolean;
    readonly limit?: string;
    readonly run?: string;
    readonly maxUsd?: string;
    readonly timeout: string;
    readonly seed?: string;
    readonly activate?: boolean;
    readonly dryRun?: boolean;
}

interface CascadeOpts extends Omit<RunOpts, "model" | "per" | "limit"> {
    readonly models?: string;
    readonly audit: string;
}

interface AnswerOpts extends DirOpts {
    readonly set: string[];
    readonly from?: string;
    readonly by: string;
}

interface ExportOpts extends DirOpts {
    readonly format: string;
    readonly out: string;
    readonly field?: string;
    readonly image?: string;
    readonly split?: string;
    readonly groupBy?: string;
    readonly blockMinutes?: string;
    readonly holdOut: string[];
    readonly seed?: string;
    readonly onlyHuman?: boolean;
    readonly trainOnSample?: boolean;
    readonly replace?: boolean;
}

interface ServeOpts extends DirOpts {
    readonly port?: string;
    readonly open?: boolean;
    readonly detach?: boolean;
}

interface WatchOpts extends DirOpts {
    readonly untilSend?: boolean;
    readonly interval: string;
}

/** What `watch` remembers of one task between two polls. */
interface Watched {
    readonly store: LabelStore;
    rev: string;
    /** The last event seq reported. */
    after: number;
    /** Whether the queue held anything at the last poll. */
    queued: boolean;
    /** The items answered since the previous `send`, or since the watch started. */
    readonly sinceSend: Set<string>;
    readonly sinceStart: Set<string>;
}

/** What `show` prints of one field; `blind` hides what the model said about a pending sample item. */
type ShownField =
    | { status: "blind"; note: string }
    | { status: "unlabelled" }
    | { status: "human"; source: "human"; mode: AnswerMode; value: FieldValue }
    | { status: "auto" | "uncertain"; source: "model"; confidence: number; value: FieldValue };

/** Registers `ac label` and its subcommands on `program`. HubError failures print to stderr and exit 1. */
export function registerLabelCommands(program: Command): void {
    const label = program
        .command("label")
        .description(
            "A project-scoped image labelling hub in <project>/.ac/label/: a model labels with a confidence, "
                + "the user answers the doubtful items and a blind sample, and `label export` writes a dataset.",
        );
    const sub = (spec: string, description: string): Command => label
        .command(spec)
        .description(description)
        .option("--dir <path>", "Project root holding .ac/label/.", process.cwd());

    sub("init <task>", "Create a task from a task document, or apply the document as a change to it.")
        .requiredOption("--from <task.json>", "The task document.")
        .action(guarded(runInit));

    sub("add <task>", "Add items from pictures, or from an items file.")
        .option("--images <dir or glob>", "A directory or a quoted glob of pictures (one-picture tasks only).")
        .option("--items <file>", "A .jsonl or .json file of items; its picture paths are relative to the root.")
        .action(guarded(runAdd));

    sub("sample <task>", "Draw the blind sample that measures the model, or change its size. Draw it before the first "
        + "review: it can shrink later, but not grow once an item outside it is answered or an export had "
        + "training items.")
        .option("--size <n>", "How many items the sample holds.", String(DEFAULT_SAMPLE))
        .option("--seed <text>", "Draw seed (default: the task id).")
        .action(guarded(runSample));

    sub("predict <task>", "Import the predictions of an outside model as a run.")
        .requiredOption("--run <name>", "Run id.")
        .requiredOption("--from <file>", "Predictions as JSON Lines or a JSON array.")
        .option("--model <name>", "The model that made them.")
        .option("--pixels", "Shape coordinates are pixels of the upright picture, not fractions.")
        .option("--activate", "Make this run the active one (the first run is activated anyway).")
        .action(guarded(runPredict));

    sub("run <task>", "Let Claude Code or the Kiro CLI label the items; the same command again resumes the run.")
        .option("--runner <claude|kiro>", "The CLI that asks the model.", DEFAULT_RUNNER)
        .requiredOption("--model <name>", "The model, as that CLI names it.")
        .option("--per <n>", "Pictures per prompt (default: 5, or 1 with a box, line or polygon field).")
        .option("--parallel <n>", "Calls at the same time.", DEFAULT_PARALLEL)
        .option("--sample", "Only the blind sample, as a pilot to compare models with.")
        .option("--limit <n>", "Only the first n items still missing, as a pilot.")
        .option("--run <name>", "Run id (default: made from the runner, the model and --per).")
        .option("--max-usd <x>", "Start no batch once the run has cost this much (claude only).")
        .option("--timeout <seconds>", "Longest time one call may take.", DEFAULT_TIMEOUT_SECONDS)
        .option("--seed <text>", "Decides the order of the items (default: the task id).")
        .option("--activate", "Make this run the active one (without an active run, the first over the whole task, so "
            + "neither --sample nor --limit, is activated anyway).")
        .option("--dry-run", "Print the plan and the first prompt; ask nothing and write nothing.")
        .action(guarded(runRun));

    sub("cascade <task>", "Let a cheap model label everything and stronger ones only what it is unsure about; the same "
        + "command again resumes it.")
        .option("--runner <claude|kiro>", "The CLI that asks the models.", DEFAULT_RUNNER)
        .option("--models <list>", "Models from cheap to strong with their pictures per prompt, such as "
            + "haiku:10,sonnet:5,opus:5 (default: haiku,sonnet,opus; for kiro claude-haiku-5.5,auto,auto).")
        .option("--audit <share>", "Share of the items an earlier model was sure about that the last model checks "
            + "at random; a disagreement goes to the user.", DEFAULT_AUDIT)
        .option("--parallel <n>", "Calls at the same time.", DEFAULT_PARALLEL)
        .option("--sample", "Only the blind sample, as a pilot to compare with other runs.")
        .option("--run <name>", "Run id of the result; a named cascade shares no step with others and asks anew "
            + "(default: made from the settings).")
        .option("--max-usd <x>", "Start no batch once the steps have cost this much together (claude only).")
        .option("--timeout <seconds>", "Longest time one call may take.", DEFAULT_TIMEOUT_SECONDS)
        .option("--seed <text>", "Decides the order of the items and which are audited (default: the task id).")
        .option("--activate", "Make the result the active run (it is anyway when the task has none).")
        .option("--dry-run", "Print the plan and the first prompt; ask nothing and write nothing.")
        .action(guarded(runCascade));

    sub("activate <task> <run>", "Make a run the active one.")
        .action(guarded((task: string, run: string, opts: DirOpts): void => {
            openStore(opts, task).append({ type: "activate", run });
            print(`active run: ${run}`);
        }));

    sub("list", "List the tasks of the project.")
        .option("--json", "Print as JSON.")
        .action(guarded(runList));

    sub("status <task>", "Show the progress, accuracy and threshold proposals of a task.")
        .option("--json", "Print as JSON.")
        .action(guarded(runStatus));

    sub("threshold <task> <value>", "Set the confidence from which a prediction needs no human (0..1 or 80%); "
        + "1 sends every prediction to review.")
        .option("--field <id>", "Only for this field.")
        .action(guarded(runThreshold));

    sub("show <task> <item>", "Show one item; the model stays hidden while it is a pending blind sample.")
        .option("--json", "Print as JSON.")
        .action(guarded(runShow));

    sub("answer <task> [item]", "Record the user's answer for one item, or for many from a file.")
        .option("--set <field=json>", "A value (repeatable); text that is not JSON is a string.", collect, [])
        .option("--from <file>", "Lines of {\"item\", \"values\"} instead of an item and --set.")
        .option("--by <name>", "Who answered.", "user")
        .action(guarded(runAnswer));

    sub("discard <task> <item>", "Leave an item out of the dataset.")
        .option("--note <value>", "Why.")
        .action(guarded((task: string, item: string, opts: DirOpts & { note?: string }): void => {
            openStore(opts, task).append({ type: "discard", item, note: opts.note });
            print(`discarded ${item}`);
        }));

    sub("restore <task> <item>", "Take a discarded item back.")
        .action(guarded((task: string, item: string, opts: DirOpts): void => {
            openStore(opts, task).append({ type: "restore", item });
            print(`restored ${item}`);
        }));

    sub("compare <task>", "Compare the runs on the answered blind sample.")
        .option("--json", "Print as JSON.")
        .action(guarded(runCompare));

    sub("export <task>", "Write the settled items as a training dataset.")
        .requiredOption("--format <value>", EXPORT_FORMATS.join("|"))
        .requiredOption("--out <dir>", "Dataset directory.")
        .option("--field <id>", "The field of the classes, yolo and coco formats.")
        .option("--image <name>", "The picture of the classes format.")
        .option("--split <train/val/test>", "Percentages adding to 100 or shares adding to 1, such as 80/10/10.")
        .option("--group-by <key>", "Item meta key whose equal values stay in one split.")
        .option("--block-minutes <n>", "With --group-by naming a time, the length of the block kept together.")
        .option("--hold-out <value>", "With --group-by, the items with this value are the test split and no others "
            + "are; the rest share train and val as --split says (repeatable).", collect, [])
        .option("--seed <text>", "Split seed.")
        .option("--only-human", "Leave out every value the model was trusted with.")
        .option("--train-on-sample", "Let blind sample items into train; they can then not measure the new model.")
        .option("--replace", "Overwrite an earlier dataset at --out.")
        .action(guarded(runExport));

    sub("serve", "Serve the labelling hub over HTTP; the first free port of 8766..8799 unless --port.")
        .option("--port <n>", "Port to listen on (0 picks a free one).")
        .option("--open", "Open the browser at the URL.")
        .option("--detach", "Start the server in the background, print its URL and pid, and exit.")
        .action(guarded(runServe));

    sub("watch [task]", "Tail the user's progress, one line per send or emptied queue; run it under Monitor.")
        .option("--until-send", "Exit 0 right after the first SENT line.")
        .option("--interval <ms>", "Poll interval.", String(DEFAULT_WATCH_INTERVAL_MS))
        .action(guarded(runWatch));
}

function runInit(task: string, opts: DirOpts & { from: string }): void {
    const root = resolve(opts.dir);
    parseLabelId(task, "task");
    const document = taskDocument(task, within(opts.from, () => parseJson(readText(opts.from))), opts.from);
    const exists = LabelStore.list(root).includes(task);
    let gitignore = null;
    let store: LabelStore;
    if (exists) {
        store = LabelStore.open(root, task);
        within(opts.from, () => store.updateTask(() => document));
    } else {
        ({ store, gitignore } = within(opts.from, () => LabelStore.create(root, document)));
    }
    const action = exists ? "updated" : "created";
    print(`label task ready: ${store.dir} (${action}; gitignore ${gitignore ?? "unchanged"})`);
}

/** Fills the id and version a task document may leave out; anything not an object is left for the store to refuse. */
function taskDocument(task: string, value: unknown, from: string): unknown {
    if (!isRecord(value)) {
        return value;
    }
    if (value.id !== undefined && value.id !== task) {
        throw new LabelError(`${from}: id ${JSON.stringify(value.id)} differs from the task "${task}"`);
    }
    return { ...value, id: task, version: value.version ?? 1 };
}

async function runAdd(task: string, opts: AddOpts): Promise<void> {
    if ((opts.images === undefined) === (opts.items === undefined)) {
        throw new LabelError("pass exactly one of --images and --items");
    }
    const store = openStore(opts, task);
    const entries = opts.images === undefined
        ? fileEntries(store, opts.items!)
        : await pictureEntries(store, opts.images);
    const added = store.addItems(entries);
    print(`added ${added.length} items (total ${store.items().size})`);
}

/** One item per picture of a directory or a glob, the id made from the file name. */
async function pictureEntries(store: LabelStore, pattern: string): Promise<Entry[]> {
    const { images } = store.task();
    const [picture] = images;
    if (images.length > 1) {
        throw new LabelError(`--images needs a task with one picture, this one has ${images.join(", ")}; use --items`);
    }
    const files = await expandPictures(pattern);
    if (files.length === 0) {
        throw new LabelError(`no pictures found at ${pattern}`);
    }
    const taken = new Map<string, string>();
    return files.map((file): Entry => {
        const id = basename(file, extname(file)).toLowerCase().replace(/[^a-z0-9._-]/gu, "-");
        if (!ID_PATTERN.test(id)) {
            const rule = `must match ${ID_PATTERN.source}`;
            throw new LabelError(`${file}: the item id "${id}" made from the file name ${rule}`);
        }
        const other = taken.get(id);
        if (other !== undefined) {
            throw new LabelError(`${other} and ${file} both give the item id "${id}"`);
        }
        taken.set(id, file);
        const measured = within(`item "${id}"`, () => measure(store.root, process.cwd(), file));
        return { where: file, value: { id, images: { [picture!]: measured } } };
    });
}

async function expandPictures(pattern: string): Promise<string[]> {
    const directory = resolve(pattern);
    if (statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
        return readdirSync(directory)
            .filter((name) => PICTURE_EXTENSIONS.includes(extname(name).toLowerCase()))
            .map((name) => join(directory, name))
            .filter(isFile)
            .sort();
    }
    // Looked up when needed: a static named import would fail the whole CLI on a Node without it.
    const { globSync } = await import("node:fs");
    return globSync(pattern).map((match) => resolve(match)).filter(isFile).sort();
}

/** The items of a JSON or JSON Lines file, with the picture sizes read from the files themselves. */
function fileEntries(store: LabelStore, from: string): Entry[] {
    const task = store.task();
    return parseEntries(readText(from), from).map(({ where, value }) => within(where, (): Entry => {
        if (!isRecord(value)) {
            throw new LabelError("must be an object");
        }
        const images = within(`item ${JSON.stringify(value.id)}`, () => Object.fromEntries(
            Object.entries(givenPictures(task, value)).map(([name, raw]) => {
                const path = isRecord(raw) ? raw.path : raw;
                if (typeof path !== "string") {
                    throw new LabelError(`images.${name} must be a path or {"path": ...}`);
                }
                return [name, measure(store.root, store.root, path)];
            }),
        ));
        return { where, value: { id: value.id, images, meta: value.meta } };
    }));
}

/** `images` of an item line, or its `image` shorthand on a task with one picture. */
function givenPictures(task: Task, line: Record<string, unknown>): Record<string, unknown> {
    if (line.image !== undefined) {
        if (line.images !== undefined || task.images.length > 1) {
            throw new LabelError("\"image\" is only for a task with one picture and cannot join \"images\"");
        }
        return { [task.images[0]!]: line.image };
    }
    if (!isRecord(line.images)) {
        throw new LabelError("images must be an object");
    }
    return line.images;
}

/** The project-relative path and upright size of one picture; `base` is what a relative `path` starts from. */
function measure(root: string, base: string, path: string): Picture {
    const absolute = resolve(base, path);
    const leaves = (way: string): boolean => way === "" || way.startsWith("..") || isAbsolute(way);
    const written = relative(resolve(root), absolute);
    if (!isFile(absolute)) {
        throw new LabelError(leaves(written)
            ? `picture ${path} must be inside the project ${root}`
            : `picture not found: ${path}`);
    }
    const real = relative(realpathSync.native(root), realpathSync.native(absolute));
    // The project root itself may be reached through a symlink, as /tmp is on macOS.
    const inside = leaves(written) ? real : written;
    if (leaves(inside)) {
        throw new LabelError(`picture ${path} must be inside the project ${root}`);
    }
    if (leaves(real)) {
        throw new LabelError(`picture ${path}: a symlink takes it out of the project ${root}; copy it inside`);
    }
    if (isRefusedPath(real.split(sep)) && !isRefusedPath(inside.split(sep))) {
        throw new LabelError(`picture ${path}: a symlink takes it into the private files of the project`);
    }
    try {
        const { width, height } = readImageSize(absolute);
        return { path: inside.split(sep).join("/"), width, height };
    } catch (error) {
        if (error instanceof ImageSizeError) {
            throw new LabelError(error.message);
        }
        throw error;
    }
}

function runSample(task: string, opts: SampleOpts): void {
    const store = openStore(opts, task);
    const size = parseInteger(opts.size, "--size", 1);
    const state = store.state();
    const live = [...state.items.values()].filter((item) => !item.discarded);
    if (live.length === 0) {
        throw new LabelError(`task "${task}" has no items to sample`);
    }
    const sampled = new Set(live.filter((item) => item.sample !== null).map((item) => item.id));
    const refusal = size > sampled.size && live.length > sampled.size ? sampleRefusal(store, state) : null;
    if (refusal !== null) {
        throw new LabelError(`the blind sample can only shrink now: ${refusal}. Measure new pictures in a new task `
            + "(`ac label init <task> --from <task.json>`) and draw its sample before the first review");
    }
    // The draw keeps each id's place as items are added, so only the ids not sampled yet fill the gap.
    const seen = new Set(live.filter(isSeen).map((item) => item.id));
    const candidates = live.map((item) => item.id).filter((id) => !seen.has(id));
    const fresh = drawSample(candidates, size, opts.seed ?? task)
        .filter((id) => !sampled.has(id))
        .slice(0, Math.max(0, size - sampled.size));
    if (fresh.length > 0) {
        store.append({ type: "sample", items: fresh });
    }
    // The first items of the draw stay, so that which ones go has nothing to do with what is in them.
    const pending = drawSample(
        live.filter((item) => item.sample === "pending").map((item) => item.id),
        live.length,
        opts.seed ?? task,
    );
    const released = pending.slice(Math.max(0, pending.length - Math.max(0, sampled.size - size)));
    if (released.length > 0) {
        store.append({ type: "unsample", items: released });
    }
    const total = sampled.size + fresh.length - released.length;
    const change = released.length > 0 ? `released ${released.length}` : `new ${fresh.length}`;
    print(`sample: sampled ${total}, ${change}, total ${store.items().size} items`);
    if (total > size) {
        print(`${total} items are answered already and stay in the sample`);
    }
    if (total < size && seen.size > 0) {
        print(`left out: ${seen.size} items answered already, which cannot measure the model blind`);
    }
    if (total < MIN_SAMPLE) {
        print(`warning: a sample of ${total} is too small to measure accuracy (${MIN_SAMPLE} or more)`);
    }
}

/** Whether a person answered the item outside the blind sample. */
function isSeen(item: ItemState): boolean {
    return !item.discarded && item.sample === null
        && Object.values(item.fields).some((field) => field.status === "human");
}

/**
 * Why no item can be drawn that measures a model fairly, or null. An answer without a run, such as one brought
 * in from a file before the first run, was not picked by a model's doubt, so it only takes out its own item.
 */
function sampleRefusal(store: LabelStore, state: TaskState): string | null {
    const seen = [...state.items.values()].filter(isSeen).map((item) => item.id);
    const inReview = new Set(store.events().flatMap((event) =>
        (event.type === "answer" && event.run !== undefined ? [event.item] : [])));
    const reviewed = seen.filter((id) => inReview.has(id)).length;
    if (reviewed > 0) {
        return `${reviewed} items outside it are answered already, and since review takes the doubtful ones first, `
            + "mostly easy ones are left to draw and the measured accuracy would be too high";
    }
    const live = [...state.items.values()].filter((item) => !item.discarded);
    if (seen.length > 0 && live.every((item) => item.sample !== null || isSeen(item))) {
        return "every item outside it is answered already, so none is left that could measure the model blind";
    }
    return state.trained
        ? "a dataset with training items was exported, so a model may have trained on what is left to draw"
        : null;
}

function runPredict(task: string, opts: PredictOpts): void {
    const store = openStore(opts, task);
    let entries = parseEntries(readText(opts.from), opts.from);
    if (opts.pixels === true) {
        const { fields } = store.task();
        const items = store.items();
        entries = entries.map(({ where, value }) => ({ where, value: toFractions(value, fields, items) }));
    }
    const first = store.runs().size === 0;
    store.importPredictions({ run: opts.run, model: opts.model }, entries);
    const activate = opts.activate === true || first;
    if (activate) {
        store.append({ type: "activate", run: opts.run });
    }

    const predictions = store.predictions(opts.run);
    const live = [...store.state().items.values()].filter((item) => !item.discarded);
    const unlabelled = live.filter((item) =>
        !store.task().fields.every((field) => predictions.get(item.id)?.fields[field.id] !== undefined));
    print(`imported run ${opts.run}: ${entries.length} items, ${unlabelled.length} left unlabelled`);
    if (activate) {
        print(`active run: ${opts.run}${opts.activate === true ? "" : " (the task's first run)"}`);
    } else {
        print(`not active; \`ac label activate ${task} ${opts.run}\` makes it active`);
    }
}

async function runRun(task: string, opts: RunOpts): Promise<void> {
    // Loaded here because only this command needs it, and every `ac` hook call loads this file.
    const { executeLabelRun, LABEL_RUNNERS, planLabelRun, prepareCall, runCost } = await import("./label-run.ts");
    // 1. Everything that can be refused, before a model is asked.
    const store = openStore(opts, task);
    const runner = LABEL_RUNNERS.find((candidate) => candidate === opts.runner);
    if (runner === undefined) {
        throw new LabelError(`--runner must be one of ${LABEL_RUNNERS.join(", ")}`);
    }
    const plan = planLabelRun(store, {
        runner,
        model: opts.model,
        per: opts.per === undefined ? undefined : parseInteger(opts.per, "--per", 1),
        parallel: parseInteger(opts.parallel, "--parallel", 1),
        sample: opts.sample,
        limit: opts.limit === undefined ? undefined : parseInteger(opts.limit, "--limit", 1),
        run: opts.run === undefined ? undefined : parseLabelId(opts.run, "--run"),
        maxUsd: opts.maxUsd === undefined ? undefined : parseDollars(opts.maxUsd),
        timeoutMs: parseInteger(opts.timeout, "--timeout", 1) * 1000,
        seed: opts.seed,
    });
    print(planWords(plan));
    for (const warning of plan.warnings) {
        print(`warning: ${warning}`);
    }
    if (opts.dryRun === true) {
        const [first] = plan.batches;
        if (first !== undefined) {
            const known = store.items();
            const items = first.map((id) => ({ item: known.get(id)!, paths: plan.paths.get(id)! }));
            const { command, prompt } = prepareCall(plan, store.task(), items);
            print(`command, with the prompt on stdin: ${command.map(shellWord).join(" ")}\n`);
            print(prompt);
        }
        return;
    }

    // 2. The run, then the summary and the activation that belongs to it.
    await stoppable(async (signal) => {
        const report = await executeLabelRun(store, plan, {
            signal,
            onBatch: ({ done, total, failed }) =>
                print(`${done}/${total} items, failed ${failed}, cost ${costWords(runCost(store, plan.run))}`),
        });
        const pilot = opts.sample === true || opts.limit !== undefined;
        print(runLines(store, plan, report, runCost(store, plan.run), pilot).join("\n"));
        if (!signal.aborted) {
            print(finishRun(store, plan, report, pilot, opts).join("\n"));
        }
        return report.failed.length > 0 || report.stopped === "failures" ? 1 : 0;
    });
}

/**
 * Runs `work` and exits with the code it returns, or with the signal's when one came. A signal ends the work
 * in order: the model CLIs die first, then what is complete is stored.
 */
async function stoppable(work: (signal: AbortSignal) => Promise<number>): Promise<void> {
    const stop = new AbortController();
    let signalCode: number | undefined;
    const onSignal = (signal: StopSignal): void => {
        // The second one means now; the exit still kills the running CLIs.
        if (signalCode !== undefined) {
            process.exit(SIGNAL_EXIT[signal]);
        }
        signalCode = SIGNAL_EXIT[signal];
        stop.abort();
    };
    const signals = Object.keys(SIGNAL_EXIT) as StopSignal[];
    signals.forEach((signal) => process.on(signal, onSignal));
    try {
        const code = await work(stop.signal);
        process.exitCode = signalCode ?? code;
    } finally {
        signals.forEach((signal) => process.off(signal, onSignal));
    }
}

async function runCascade(task: string, opts: CascadeOpts): Promise<void> {
    const { LABEL_RUNNERS, prepareCall, runCost } = await import("./label-run.ts");
    const { CASCADE_MODELS, cascadeCost, executeCascade, planCascade } = await import("./label-cascade.ts");
    // 1. Everything that can be refused, for every step, before a model is asked.
    const store = openStore(opts, task);
    const runner = LABEL_RUNNERS.find((candidate) => candidate === opts.runner);
    if (runner === undefined) {
        throw new LabelError(`--runner must be one of ${LABEL_RUNNERS.join(", ")}`);
    }
    const plan = planCascade(store, {
        runner,
        models: opts.models === undefined ? CASCADE_MODELS[runner] : parseModels(opts.models),
        audit: parseShare(opts.audit, "--audit"),
        parallel: parseInteger(opts.parallel, "--parallel", 1),
        sample: opts.sample,
        run: opts.run === undefined ? undefined : parseLabelId(opts.run, "--run"),
        maxUsd: opts.maxUsd === undefined ? undefined : parseDollars(opts.maxUsd),
        timeoutMs: parseInteger(opts.timeout, "--timeout", 1) * 1000,
        seed: opts.seed,
    });
    print(`cascade ${plan.run}: ${plan.items.length} items, ${runner} ${plan.words}`);
    if (plan.items.length === 0) {
        print("nothing left to label");
    }
    for (const warning of plan.steps[0]!.warnings) {
        print(`warning: ${warning}`);
    }
    if (opts.dryRun === true) {
        const [first] = plan.steps[0]!.batches;
        if (first !== undefined) {
            const known = store.items();
            const step = plan.steps[0]!;
            const items = first.map((id) => ({ item: known.get(id)!, paths: step.paths.get(id)! }));
            print(prepareCall(step, store.task(), items).prompt);
        }
        return;
    }

    // 2. The steps, then what each one came to.
    await stoppable(async (signal) => {
        const report = await executeCascade(store, plan, {
            signal,
            onStep: (step) => print(planWords(step)),
            onBatch: ({ done, total, failed }, step) => print(`${step.model}: ${done}/${total} items, `
                + `failed ${failed}, cost ${costWords(runCost(store, step.run))}`),
        });
        print(cascadeLines(store, plan, report, cascadeCost(store, plan)).join("\n"));
        if (report.stopped !== null) {
            return 1;
        }

        // 3. The activation: asked for, or a task's first result.
        if (!store.runs().has(plan.run)) {
            return plan.items.length === 0 ? 0 : 1;
        }
        const first = store.state().run === null && opts.sample !== true;
        if ((opts.activate === true || first) && store.state().run !== plan.run) {
            store.append({ type: "activate", run: plan.run });
        }
        const state = store.state();
        const waiting = buildQueue(state, task).length;
        print(state.run === plan.run
            ? `active run: ${plan.run}, ${waiting} items wait for the user`
            : `not active; \`ac label activate ${task} ${plan.run}\` makes it active`);
        return report.retry.length > 0 ? 1 : 0;
    });
}

function cascadeLines(store: LabelStore, plan: CascadePlan, report: CascadeReport, cost: RunCost): string[] {
    const { steps, audit, failed, retry, unchecked, stopped, lastFailure } = report;
    const strongest = plan.steps.at(-1)!.model;
    const reasons = {
        failures: `stopped: ${plan.options.runner} failed several times in a row`,
        budget: `stopped: the cascade has reached --max-usd ${plan.options.maxUsd}`,
        signal: "stopped by a signal; what was complete is stored",
    };
    return [
        ...steps.map((step, index) => `step ${index + 1}, ${step.model}: ${step.asked} items, ${step.open} `
            + (index === plan.steps.length - 1 ? "still open" : "passed on")),
        ...(audit === null ? [] : [
            `audit, ${strongest}: audited ${audit.checked} of ${audit.sure} sure items, ${audit.disagreed} disagreed`,
        ]),
        ...(lastFailure === null ? [] : [`last failed call: ${lastFailure}`]),
        ...(stopped === null
            ? [`labelled ${report.labelled}, failed ${failed.length + retry.length}`]
            : [reasons[stopped], "the same command goes on where it stopped"]),
        ...(failed.length === 0 ? [] : [`no model answered ${failed.length} items: ${idWords(failed)}`]),
        ...(unchecked.length === 0 ? [] : [
            `${strongest} failed twice on ${unchecked.length} items: ${idWords(unchecked)}`,
            "the earlier answer of those waits for the user, at confidence 0",
        ]),
        ...(retry.length === 0 ? [] : [
            `${retry.length} items got no answer yet: ${idWords(retry)}`,
            "the same command asks for those again",
        ]),
        ...(failed.length + retry.length === 0 ? [] : [takeOutWords(store.id)]),
        `cost of the steps so far: ${costWords(cost)}`,
    ];
}

/** The first ids and how many more there are. */
function idWords(ids: readonly string[]): string {
    const more = ids.length > MAX_FAILED_IDS ? ` and ${ids.length - MAX_FAILED_IDS} more` : "";
    return ids.slice(0, MAX_FAILED_IDS).join(", ") + more;
}

function takeOutWords(task: string): string {
    return `an answer in the page settles such an item, \`ac label discard ${task} <id>\` takes it out`;
}

/** `haiku:10,sonnet,opus:5` as models with their pictures per prompt. */
function parseModels(value: string): CascadeModel[] {
    return value.split(",").map((entry) => {
        const [model = "", per, ...rest] = entry.trim().split(":");
        if (model === "" || rest.length > 0) {
            throw new LabelError(`--models must look like haiku:10,sonnet:5,opus, got "${value}"`);
        }
        return { model, per: per === undefined ? undefined : parseInteger(per, `--models ${model}`, 1) };
    });
}

function planWords(plan: LabelRunPlan): string {
    const asked = plan.batches.flat().length;
    const pictures = plan.batchSize * plan.picturesPerItem;
    return `run ${plan.run}: ${asked} of ${plan.selected} items to label in ${plan.batches.length} batches of up to `
        + `${pictures} pictures, ${plan.runner} ${plan.model}, ${plan.parallel} at a time`;
}

function runLines(
    store: LabelStore,
    plan: LabelRunPlan,
    report: LabelRunReport,
    total: RunCost,
    pilot: boolean,
): string[] {
    const { failed, stopped, lastFailure } = report;
    const shown = failed.length === 0 ? "" : `: ${idWords(failed)}`;
    const session = costWords(report);
    const whole = costWords(total);
    const predictions = store.predictions(plan.run);
    const remaining = [...store.state().items.values()]
        .filter((item) => !item.discarded && !predictions.has(item.id)).length;
    const reasons = {
        failures: `stopped: ${plan.runner} failed several times in a row`,
        budget: `stopped: the run has reached --max-usd ${plan.maxUsd}`,
        signal: "stopped by a signal; what was complete is stored",
    };
    return [
        ...(stopped === null ? [] : [reasons[stopped]]),
        ...(lastFailure === null ? [] : [`last failed call: ${lastFailure}`]),
        `labelled ${report.labelled}, failed ${failed.length}${shown}`
            + (report.untouched > 0 ? `, not asked ${report.untouched}` : ""),
        ...(failed.length === 0 ? [] : [takeOutWords(store.id)]),
        `cost ${session}${whole === session ? "" : ` (the run so far: ${whole})`}, ${report.seconds.toFixed(1)} s`,
        ...(!pilot || remaining === 0 ? [] : [
            `the remaining ${remaining} items at this run's rate: about `
                + costWords(scaleCost(total, remaining / predictions.size)),
        ]),
    ];
}

/** Activates the run when it is due, and says what comes next. */
function finishRun(
    store: LabelStore,
    plan: LabelRunPlan,
    report: LabelRunReport,
    pilot: boolean,
    opts: RunOpts,
): string[] {
    const task = store.id;
    const predictions = store.predictions(plan.run);
    // An active run is never replaced: the log does not tell one the user chose from one that became active by itself.
    const first = !pilot && report.stopped === null && store.state().run === null;
    const due = first || (opts.activate === true && report.stopped !== "failures");
    if (due && store.state().run !== plan.run && predictions.size > 0) {
        store.append({ type: "activate", run: plan.run });
    }

    const state = store.state();
    const live = [...state.items.values()].filter((item) => !item.discarded);
    const again = [
        `ac label run ${task} --runner ${plan.runner} --model ${shellWord(plan.model)} --per ${plan.per}`,
        ...(opts.run === undefined ? [] : [`--run ${opts.run}`]),
        ...(opts.seed === undefined ? [] : [`--seed ${shellWord(opts.seed)}`]),
        ...(opts.parallel === DEFAULT_PARALLEL ? [] : [`--parallel ${plan.parallel}`]),
        ...(opts.timeout === DEFAULT_TIMEOUT_SECONDS ? [] : [`--timeout ${plan.timeoutMs / 1000}`]),
        ...(plan.maxUsd === undefined ? [] : [`--max-usd ${plan.maxUsd}`]),
    ].join(" ");
    let next: string | null;
    if (opts.sample === true && report.stopped === null && report.failed.length === 0) {
        next = `ac label compare ${task}, or label the rest with \`${again}\``;
    } else if (live.some((item) => !predictions.has(item.id))) {
        next = report.stopped === "budget" ? `raise --max-usd to go on: ${again}` : again;
    } else {
        const sampled = live.filter((item) => item.sample !== null).length;
        const settled = live.filter((item) => item.settled).length;
        next = nextStep(store, state, sampled, buildQueue(state, task).length, settled);
    }
    const standing = state.run === plan.run
        ? `active run: ${plan.run}${first && opts.activate !== true ? " (the task's first full run)" : ""}`
        : `not active; \`ac label activate ${task} ${plan.run}\` makes it active`;
    return [
        ...(predictions.size === 0 ? [] : [standing]),
        ...(next === null ? [] : [`next: ${next}`]),
    ];
}

function costWords({ usd, credits }: RunCost): string {
    const amounts = [
        ...(usd === null ? [] : [`$${usd.toFixed(4)}`]),
        ...(credits === null ? [] : [`${credits.toFixed(4)} credits`]),
    ];
    return amounts.join(" and ") || "unknown";
}

function scaleCost({ usd, credits }: RunCost, factor: number): RunCost {
    const scale = (amount: number | null) => (amount === null || !Number.isFinite(factor) ? null : amount * factor);
    return { usd: scale(usd), credits: scale(credits) };
}

function parseDollars(value: string): number {
    const number = Number(value);
    if (value.trim() === "" || !Number.isFinite(number) || number <= 0) {
        throw new LabelError(`--max-usd must be a number above 0, got "${value}"`);
    }
    return number;
}

/** `text` as one word of a command line that can be pasted into a shell. */
function shellWord(text: string): string {
    return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}

/**
 * Turns the pixel shapes of one prediction line into fractions of the picture each field lives on. Whatever
 * is not a well-formed shape passes through unchanged for the store to refuse.
 */
function toFractions(value: unknown, fields: Task["fields"], items: ReadonlyMap<string, Item>): unknown {
    if (!isRecord(value) || typeof value.item !== "string" || !isRecord(value.fields)) {
        return value;
    }
    const item = items.get(value.item);
    if (item === undefined) {
        return value;
    }
    const converted = Object.entries(value.fields).map(([id, predicted]) => {
        const field = fields.find((candidate) => candidate.id === id);
        if (!field || !isShapeType(field.type) || !isRecord(predicted) || !Array.isArray(predicted.value)) {
            return [id, predicted];
        }
        const picture = item.images[field.image!]!;
        return [id, { ...predicted, value: predicted.value.map((shape) => scaleShape(shape, picture)) }];
    });
    return { ...value, fields: Object.fromEntries(converted) };
}

function scaleShape(shape: unknown, { width, height }: Picture): unknown {
    if (!isRecord(shape)) {
        return shape;
    }
    const scaled = { ...shape };
    if (isNumbers(shape.box, 4)) {
        const [x, y, boxWidth, boxHeight] = shape.box as [number, number, number, number];
        scaled.box = [x / width, y / height, boxWidth / width, boxHeight / height];
    }
    if (Array.isArray(shape.points) && shape.points.every((point) => isNumbers(point, 2))) {
        scaled.points = (shape.points as [number, number][]).map(([x, y]) => [x / width, y / height]);
    }
    return scaled;
}

function isNumbers(value: unknown, length: number): value is number[] {
    return Array.isArray(value) && value.length === length && value.every((entry) => Number.isFinite(entry));
}

function runList(opts: JsonOpts): void {
    const root = resolve(opts.dir);
    const tasks = LabelStore.list(root).map((id) => {
        const store = LabelStore.open(root, id);
        const state = store.state();
        return {
            id,
            title: state.task.title,
            items: state.items.size,
            queue: buildQueue(state, id).length,
            settled: [...state.items.values()].filter((item) => item.settled).length,
            run: state.run,
        };
    });
    if (opts.json === true) {
        print(JSON.stringify(tasks, null, 2));
        return;
    }
    if (tasks.length === 0) {
        print(`no label tasks in ${join(root, ".ac", "label")}`);
    }
    for (const task of tasks) {
        print(`${task.id}  ${task.title}  items ${task.items}, queue ${task.queue}, settled ${task.settled}, `
            + `run ${task.run ?? "none"}`);
    }
}

function runStatus(task: string, opts: JsonOpts): void {
    const summary = statusSummary(openStore(opts, task));
    if (opts.json === true) {
        print(JSON.stringify(summary, null, 2));
        return;
    }
    const { sample } = summary;
    print(`task ${summary.task}: ${summary.title}`);
    print(`items ${summary.items}, settled ${summary.settled}, needs review ${summary.needsReview}, `
        + `unlabelled ${summary.unlabelled}, discarded ${summary.discarded}, queue ${summary.queue}`);
    print(`sample: ${sample.answered} answered, ${sample.pending} pending`);
    print(`active run: ${summary.run ?? "none"}`);
    for (const [id, field] of Object.entries(summary.fields)) {
        print(`field ${id} (threshold ${field.threshold}): human ${field.human}, auto ${field.auto}, `
            + `uncertain ${field.uncertain}, unlabelled ${field.unlabelled}`
            + (sample.pending === 0 ? "" : `, blind ${sample.pending}`));
        if (summary.run === null) {
            continue;
        }
        print(`  auto-accepted answers right on the blind sample: `
            + (field.accepted.n === 0 ? "no answered sample yet" : formatScore(field.accepted)));
        print(`  proposal: ${proposalWords(field.proposal, summary.target)}`);
    }
    if (summary.next !== null) {
        print(`next: ${summary.next}`);
    }
}

/** The numbers of `status`: totals that leave pending sample items out, as one item alone would show through. */
function statusSummary(store: LabelStore) {
    const state = store.state();
    const items = store.items();
    const predictions = state.run === null ? new Map() : store.predictions(state.run);
    const all = [...state.items.values()];
    const live = all.filter((item) => !item.discarded);
    const open = live.filter((item) => item.sample !== "pending");
    const accuracy = sampleAccuracy(state, items, predictions);
    const proposals = proposeThresholds(state, items, predictions);
    const queue = buildQueue(state, state.task.id);
    const settled = all.filter((item) => item.settled).length;
    const having = (status: FieldState["status"]) =>
        open.filter((item) => Object.values(item.fields).some((field) => field.status === status)).length;
    const sample = {
        answered: live.filter((item) => item.sample === "answered").length,
        pending: live.filter((item) => item.sample === "pending").length,
    };

    return {
        task: state.task.id,
        title: state.task.title,
        items: state.items.size,
        settled,
        needsReview: having("uncertain"),
        unlabelled: having("unlabelled"),
        discarded: all.length - live.length,
        queue: queue.length,
        sample,
        run: state.run,
        target: state.task.target,
        fields: Object.fromEntries(state.task.fields.map((field) => {
            const count = (status: FieldState["status"]) =>
                open.filter((item) => item.fields[field.id]!.status === status).length;
            return [field.id, {
                threshold: state.thresholds[field.id]!,
                human: count("human"),
                auto: count("auto"),
                uncertain: count("uncertain"),
                unlabelled: count("unlabelled"),
                accepted: accuracy.fields[field.id]!.auto,
                proposal: proposals[field.id]!,
            }];
        })),
        next: nextStep(store, state, sample.answered + sample.pending, queue.length, settled),
    };
}

function nextStep(store: LabelStore, state: TaskState, sampled: number, queue: number, settled: number): string | null {
    const { id } = state.task;
    if (state.items.size === 0) {
        return `ac label add ${id} --images <dir>`;
    }
    if (state.run === null) {
        // The fullest run, the newest of equals: the oldest is usually a pilot on the sample.
        const [run] = [...store.runs().keys()].reverse()
            .sort((a, b) => store.predictions(b).size - store.predictions(a).size);
        return run === undefined
            ? `ac label run ${id} --model <name>`
            : `ac label activate ${id} ${run}`;
    }
    if (sampled === 0 && sampleRefusal(store, state) === null) {
        return `ac label sample ${id}`;
    }
    if (queue > 0) {
        return `ac label serve --open, or ac label answer ${id} <item> --set <field>=<value> `
            + `(${queue} items wait for the user)`;
    }
    return settled > 0 ? `ac label export ${id} --format metadata --out <dir>` : null;
}

function proposalWords(proposal: ThresholdProposal, target: number): string {
    const { current, proposed, right, n, reason } = proposal;
    const seen = `(${right}/${n} right)`;
    switch (reason) {
        case "keep":
            return `keep ${current}: from this confidence the blind sample shows the target ${target} ${seen}`;
        case "raise":
        case "lower":
            return `${reason} to ${proposed}: from this confidence the blind sample shows the target ${target} ${seen}`;
        case "review-all":
            return `no confidence reaches the target ${target} ${seen}; set 1 to review every item`;
        case "too-few":
            return `the blind sample is too small to show the target ${target} ${seen}`;
    }
}

function runThreshold(task: string, value: string, opts: DirOpts & { field?: string }): void {
    const store = openStore(opts, task);
    const threshold = parseThreshold(value);
    const before = buildQueue(store.state(), task).length;
    store.append({ type: "threshold", value: threshold, field: opts.field });
    const after = buildQueue(store.state(), task).length;
    print(`threshold ${threshold} for ${opts.field === undefined ? "the task" : `field ${opts.field}`}`);
    print(`queue: ${before} -> ${after}`);
    if (opts.field !== undefined) {
        return;
    }
    const events = store.events();
    const { thresholds } = store.state();
    for (const field of store.task().fields) {
        const own = field.threshold !== undefined
            || events.some((event) => event.type === "threshold" && event.field === field.id);
        if (own) {
            print(`field ${field.id} keeps its own threshold ${thresholds[field.id]}; `
                + `change it with --field ${field.id}`);
        }
    }
}

function parseThreshold(value: string): number {
    const percent = value.endsWith("%");
    const text = percent ? value.slice(0, -1) : value;
    const number = Number(text);
    if (text.trim() === "" || !Number.isFinite(number)) {
        throw new LabelError(`threshold must be a number 0..1 or a percentage, got "${value}"`);
    }
    return percent ? number / 100 : number;
}

function parseShare(value: string, flag: string): number {
    const share = within(flag, () => parseThreshold(value));
    if (share < 0 || share > 1) {
        throw new LabelError(`${flag} must be 0..1 or 0%..100%, got "${value}"`);
    }
    return share;
}

function runShow(task: string, id: string, opts: JsonOpts): void {
    const store = openStore(opts, task);
    const state = store.itemState(id);
    const item = store.items().get(id)!;
    const blind = state.sample === "pending";
    const fields = Object.fromEntries(store.task().fields.map((field): [string, ShownField] => [
        field.id,
        shownField(state.fields[field.id]!, blind),
    ]));
    const shown = {
        id,
        images: item.images,
        meta: item.meta,
        discarded: state.discarded,
        sample: state.sample,
        settled: state.settled,
        fields,
    };
    if (opts.json === true) {
        print(JSON.stringify(shown, null, 2));
        return;
    }
    print(`item ${id} (${state.discarded ? "discarded" : state.settled ? "settled" : "open"}`
        + `${state.sample === null ? "" : `, sample ${state.sample}`})`);
    for (const [name, picture] of Object.entries(item.images)) {
        print(`picture ${name}: ${picture.path} ${picture.width}x${picture.height}`);
    }
    for (const [key, value] of Object.entries(item.meta)) {
        print(`meta ${key}: ${String(value)}`);
    }
    for (const [name, field] of Object.entries(fields)) {
        print(`${name}: ${fieldWords(field)}`);
    }
}

function shownField(field: FieldState, blind: boolean): ShownField {
    if (field.status === "human") {
        return { status: "human", source: "human", mode: field.mode, value: field.value };
    }
    if (blind) {
        return { status: "blind", note: BLIND_NOTE };
    }
    if (field.status === "unlabelled") {
        return { status: "unlabelled" };
    }
    return { status: field.status, source: "model", confidence: field.confidence, value: field.value };
}

function fieldWords(field: ShownField): string {
    switch (field.status) {
        case "blind":
            return field.note;
        case "unlabelled":
            return "unlabelled";
        case "human":
            return `human (${field.mode}): ${valueWords(field.value)}`;
        case "auto":
        case "uncertain":
            return `${field.status}, model confidence ${field.confidence}: ${valueWords(field.value)}`;
    }
}

function valueWords(value: FieldValue): string {
    return value === null ? "unsure" : JSON.stringify(value);
}

function runAnswer(task: string, item: string | undefined, opts: AnswerOpts): void {
    if ((opts.set.length === 0) === (opts.from === undefined)) {
        throw new LabelError("pass exactly one of --set and --from");
    }
    if ((opts.from === undefined) !== (item !== undefined)) {
        throw new LabelError("--set needs an item; --from names its items in the file and takes none");
    }
    const store = openStore(opts, task);
    const state = store.state();
    const context: EventContext = {
        task: state.task,
        items: store.items(),
        runs: store.runs(),
    };
    // Consumed line by line: the second answer of one file for an item is no longer blind.
    const pending = new Set([...state.items.values()].filter((entry) => entry.sample === "pending").map((e) => e.id));
    const prepare = (itemId: unknown, values: unknown): AppendInput => {
        const mode: AnswerMode = typeof itemId === "string" && pending.delete(itemId) ? "blind" : "review";
        const input = {
            type: "answer",
            item: itemId as string,
            by: opts.by,
            mode,
            run: state.run ?? undefined,
            values: values as Record<string, FieldValue>,
        } as const;
        parseEvent({ ...input, seq: 1, at: new Date().toISOString() }, context);
        const missing = state.task.fields.filter((field) => !Object.hasOwn(input.values, field.id));
        if (mode === "blind" && missing.length > 0) {
            throw new LabelError(`item "${input.item}" is a blind sample item, so the answer needs every field; `
                + `missing: ${missing.map((field) => field.id).join(", ")}`);
        }
        return input;
    };
    // Every line is checked before the first one is appended, so that a bad file writes nothing.
    const inputs = opts.from === undefined
        ? [prepare(item, Object.fromEntries(opts.set.map((raw) => parseSet(raw, state.task))))]
        : parseEntries(readText(opts.from), opts.from).map(({ where, value }) => within(where, () => {
            if (!isRecord(value)) {
                throw new LabelError("must be an object");
            }
            return prepare(value.item, value.values);
        }));
    for (const input of inputs) {
        store.append(input);
    }
    const blind = inputs.filter((input) => input.type === "answer" && input.mode === "blind").length;
    print(opts.from === undefined
        ? `answered ${item} (${blind > 0 ? "blind" : "review"})`
        : `answered ${inputs.length} items (${blind} blind)`);
}

/** One `--set field=value`; `unsure` is null unless the field has an option of that name. */
function parseSet(raw: string, task: Task): [string, unknown] {
    const [id, text] = splitPair(raw, "--set", "field=value");
    const field = task.fields.find((candidate) => candidate.id === id);
    // An option may read as JSON, such as "2" or "true".
    if (field?.type === "choice" && field.options!.includes(text)) {
        return [id, text];
    }
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch (error) {
        if (!(error instanceof SyntaxError)) {
            throw error;
        }
        value = text;
    }
    return [id, value === "unsure" && !field?.options?.includes("unsure") ? null : value];
}

function runCompare(task: string, opts: JsonOpts): void {
    const store = openStore(opts, task);
    const state = store.state();
    const batches = store.events().filter((event): event is BatchEvent => event.type === "batch");
    const rows = compareRuns(state, store.items(), [...store.runs().values()].map((info) => ({
        info,
        predictions: store.predictions(info.run),
        batches: batches.filter((batch) => batch.run === info.run),
    })));
    const answered = [...state.items.values()].filter((item) => item.sample === "answered" && !item.discarded).length;
    if (opts.json === true) {
        print(JSON.stringify({ sample: answered, runs: rows }, null, 2));
        return;
    }
    if (rows.length === 0) {
        print(`no runs yet; import one with \`ac label predict ${task} --run <name> --from <file>\``);
        return;
    }
    if (answered === 0) {
        const draw = `draw one with \`ac label sample ${task}\``;
        print(`no answered blind sample yet, so there is nothing to compare; ${draw}`);
        return;
    }
    print(table(compareCells(rows)).join("\n"));
    if (rows.some((row) => row.partialSample)) {
        print("* partial sample: this run lacks sample answers another run has, so its figures "
            + "are not comparable");
    }
}

function compareCells(rows: readonly RunRow[]): string[][] {
    const amount = (value: number | null, digits: number) => (value === null ? "-" : value.toFixed(digits));
    return [
        [
            "run",
            "model",
            "per",
            "sample accuracy",
            "weakest field",
            "at threshold",
            "accepted",
            "$/100",
            "credits/100",
            "s/100",
            "failed",
        ],
        ...rows.map((row) => [
            row.partialSample ? `${row.info.run} *` : row.info.run,
            row.info.model ?? "-",
            row.info.per?.toString() ?? "-",
            formatScore(row.all),
            row.weakest === null ? "-" : `${row.weakest.field} ${formatScore(row.weakest.score)}`,
            formatScore(row.atThreshold),
            row.coverage === null ? "-" : percent(row.coverage),
            amount(row.usdPer100, 3),
            amount(row.creditsPer100, 2),
            amount(row.secondsPer100, 1),
            String(row.failed),
        ]),
    ];
}

function table(cells: readonly string[][]): string[] {
    const widths = cells[0]!.map((_, column) => Math.max(...cells.map((row) => row[column]!.length)));
    return cells.map((row) => row.map((cell, column) => cell.padEnd(widths[column]!)).join("  ").trimEnd());
}

function formatScore({ n, right, low, high }: Score): string {
    return n === 0 ? "-" : `${right}/${n} (${percent(low!)}..${percent(high!)})`;
}

function percent(share: number): string {
    return `${Math.round(share * 100)}%`;
}

function runExport(task: string, opts: ExportOpts): void {
    const store = openStore(opts, task);
    const format = EXPORT_FORMATS.find((candidate) => candidate === opts.format);
    if (format === undefined) {
        throw new LabelError(`--format must be one of ${EXPORT_FORMATS.join(", ")}`);
    }
    const report = exportDataset(store, {
        format,
        out: opts.out,
        field: opts.field,
        image: opts.image,
        split: opts.split === undefined ? undefined : parseSplit(opts.split),
        groupBy: opts.groupBy,
        blockMinutes: opts.blockMinutes === undefined ? undefined : Number(opts.blockMinutes),
        holdOut: opts.holdOut,
        seed: opts.seed,
        onlyHuman: opts.onlyHuman,
        trainOnSample: opts.trainOnSample,
        replace: opts.replace,
        quality: quality(store),
    });
    print(reportLines(report).join("\n"));
    try {
        store.append({ type: "export", train: report.splits.train });
    } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        throw new LabelError(`the dataset is written to ${report.out}, but the task has no record of it (${why}); `
            + "run the same export again with --replace, or a later blind sample may hold what a model trained on");
    }
}

/** The accuracy report written into the dataset; null without an active run and an answered sample. */
function quality(store: LabelStore): unknown {
    const state = store.state();
    const answered = [...state.items.values()].some((item) => item.sample === "answered" && !item.discarded);
    return state.run === null || !answered
        ? null
        : sampleAccuracy(state, store.items(), store.predictions(state.run));
}

function parseSplit(value: string): SplitRatios {
    const parts = value.split("/");
    const numbers = parts.map((part) => (part.trim() === "" ? NaN : Number(part)));
    const sum = numbers.reduce((total, number) => total + number, 0);
    // Either shares or percentages; dividing by the sum leaves no float error for the exporter to refuse.
    const whole = Math.abs(sum - 1) < 1e-6 || Math.abs(sum - 100) < 1e-6;
    if (numbers.length !== SPLIT_NAMES.length || !numbers.every((number) => number >= 0) || !whole) {
        throw new LabelError(`--split must be train/val/test adding to 100 or 1, got "${value}"`);
    }
    const [train, val, test] = numbers.map((number) => number / sum) as [number, number, number];
    return { train, val, test };
}

function reportLines(report: ExportReport): string[] {
    const counts = (record: Record<string, number>) => Object.entries(record)
        .map(([name, count]) => `${name} ${count}`)
        .join(", ");
    const leftOut = Object.fromEntries(Object.entries(report.leftOut).filter(([, count]) => count > 0));
    return [
        `exported ${report.items} items (${report.pictures} pictures) as ${report.format} to ${report.out}`,
        `splits: ${counts(report.splits)}`,
        ...Object.entries(report.values).map(([field, values]) => `values of ${field}: ${counts(values)}`),
        `sources: ${counts(report.sources)}`,
        `left out: ${counts(leftOut) || "none"}`,
        ...(report.leftOut.heldOut === 0 ? [] : [
            "heldOut are blind sample items kept out of train, so that they can measure the model you train on this; "
                + "--train-on-sample puts them in",
        ]),
        ...report.warnings.map((warning) => `warning: ${warning}`),
        ...(report.exifRotated === 0 ? [] : [
            `${report.exifRotated} pictures are EXIF-rotated: labels are upright, so a reader must apply it`,
        ]),
    ];
}

async function runServe(opts: ServeOpts): Promise<void> {
    const root = resolve(opts.dir);
    // Loaded here so the HTTP server costs nothing on the other `ac` invocations (hooks run many).
    const { assertLabelTasks, readLabelServerInfo, startLabelServer } = await import("./label-server.ts");
    // Before any relaunch: a detached server has no way to say why it refused to start.
    assertLabelTasks(root);
    const running = readLabelServerInfo(root);
    if (running !== undefined) {
        print(`ALREADY url=${running.url} pid=${running.pid}`);
        return;
    }
    const port = opts.port === undefined ? undefined : parseInteger(opts.port, "--port", 0);
    if (opts.detach === true) {
        relaunchServe("label", root, port);
        const started = await waitForServer("label", () => readLabelServerInfo(root));
        print(`SERVE url=${started.url} pid=${started.pid} root=${root}`);
        if (opts.open === true) {
            openBrowser(started.url);
        }
        return;
    }
    const server = await startLabelServer({ root, port });
    print(`SERVE url=${server.url} pid=${process.pid} root=${root}`);
    if (opts.open === true) {
        openBrowser(server.url);
    }
    const stop = (): void => {
        void server.close().then(() => process.exit(0));
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
}

async function runWatch(task: string | undefined, opts: WatchOpts): Promise<void> {
    const root = resolve(opts.dir);
    const interval = parseInteger(opts.interval, "--interval", 1);
    const { labelRevision, readLabelServerInfo } = await import("./label-server.ts");
    const taskIds = (): string[] => (task === undefined ? LabelStore.list(root) : [task]);
    // Before the first line, so that whatever the user does after it is reported.
    const watched = new Map(taskIds().map((id) => [id, watchTask(openStore(opts, id), false)]));
    print(`WATCH label=${join(root, ".ac", "label")} url=${readLabelServerInfo(root)?.url ?? "none"}`);
    for (;;) {
        for (const id of taskIds()) {
            let entry = watched.get(id);
            if (entry === undefined) {
                entry = watchTask(openStore(opts, id), true);
                watched.set(id, entry);
            }
            // Taken before the task is read, so that a write in between is read again at the next poll.
            const rev = labelRevision(entry.store);
            if (rev === entry.rev) {
                continue;
            }
            entry.rev = rev;
            const { notes, sent } = pollTask(entry);
            notes.forEach(print);
            if (opts.untilSend === true && sent.length > 0) {
                print(sent[0]!);
                return;
            }
            sent.forEach(print);
        }
        await sleep(interval);
    }
}

/** A task created while the watch runs reports everything in its log; the others only what comes next. */
function watchTask(store: LabelStore, created: boolean): Watched {
    const state = store.state();
    return {
        store,
        rev: "",
        after: created ? 0 : state.lastSeq,
        queued: !created && buildQueue(state, store.id).length > 0,
        sinceSend: new Set(),
        sinceStart: new Set(),
    };
}

/** What happened to one task since the last poll: `notes` come before the `sent` lines. */
function pollTask(entry: Watched): { notes: string[]; sent: string[] } {
    const { store } = entry;
    const state = store.state();
    const notes: string[] = [];
    const sent: string[] = [];
    // A checkout, reset or stash can shorten the committed log under a running watch.
    if (state.lastSeq < entry.after) {
        notes.push(`RESET ${store.id} (events.jsonl shrank below seq ${entry.after}; watching from its new end)`);
        entry.after = state.lastSeq;
    }
    const events = store.events(entry.after).slice(0, state.lastSeq - entry.after);
    entry.after = state.lastSeq;
    const queue = buildQueue(state, store.id).length;
    let worked = false;
    for (const event of events) {
        if (event.type === "answer") {
            entry.sinceSend.add(event.item);
            entry.sinceStart.add(event.item);
        }
        worked ||= event.type === "answer" || event.type === "discard";
        if (event.type === "send") {
            sent.push(`SENT ${store.id}: answered ${entry.sinceSend.size}, left ${queue}`);
            entry.sinceSend.clear();
        }
    }
    if (entry.queued && worked && queue === 0) {
        notes.push(`DONE ${store.id}: queue empty, answered ${entry.sinceStart.size} since the watch started`);
    }
    entry.queued = queue > 0;
    return { notes, sent };
}

/** Wraps an action so a HubError prints one line to stderr and sets exit code 1; anything else propagates. */
function guarded<A extends unknown[]>(action: (...args: A) => void | Promise<void>): (...args: A) => Promise<void> {
    return async (...args: A): Promise<void> => {
        try {
            await action(...args);
        } catch (error) {
            if (!(error instanceof HubError)) {
                throw error;
            }
            // A JSON parser message can quote a multi-line input.
            process.stderr.write(`${error.message.replace(/\s*[\r\n]+\s*/g, " ")}\n`);
            process.exitCode = 1;
        }
    };
}

function print(text: string): void {
    process.stdout.write(`${text}\n`);
}

function openStore(opts: DirOpts, task: string): LabelStore {
    return LabelStore.open(resolve(opts.dir), task);
}

function collect(value: string, previous: string[]): string[] {
    return [...previous, value];
}

function parseInteger(value: string, flag: string, min: number): number {
    const number = Number(value);
    if (value.trim() === "" || !Number.isInteger(number) || number < min) {
        throw new LabelError(`${flag} must be an integer >= ${min}, got "${value}"`);
    }
    return number;
}

/** Splits `left=right` on its first `=`; the left side must not be empty. */
function splitPair(raw: string, flag: string, shape: string): [string, string] {
    const index = raw.indexOf("=");
    if (index < 1) {
        throw new LabelError(`${flag} must look like ${shape}, got "${raw}"`);
    }
    return [raw.slice(0, index), raw.slice(index + 1)];
}

function readText(path: string): string {
    try {
        return readFileSync(resolve(path), "utf8");
    } catch (error) {
        if (isErrno(error, "ENOENT") || isErrno(error, "EISDIR")) {
            throw new LabelError(`file not found: ${path}`);
        }
        throw error;
    }
}

function isFile(path: string): boolean {
    return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
