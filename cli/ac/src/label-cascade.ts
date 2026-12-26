import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isAccepted, LabelError } from "./label-model.ts";
import type { Item, PredictedField, Prediction, Task, TaskState } from "./label-model.ts";
import { defaultPer, defaultRunId, executeLabelRun, planLabelRun, runCost } from "./label-run.ts";
import type { LabelRunOptions, LabelRunPlan, LabelRunProgress, LabelRunReport, LabelRunner } from "./label-run.ts";
import { drawSample, matches, pictureOf } from "./label-score.ts";
import type { LabelStore } from "./label-store.ts";

/** From the cheapest model to the one that has the last word; Kiro's `auto` picks a model by itself. */
export const CASCADE_MODELS: Record<LabelRunner, readonly CascadeModel[]> = {
    claude: [
        { model: "haiku" },
        { model: "sonnet" },
        { model: "opus" },
    ],
    kiro: [
        { model: "claude-haiku-5.5" },
        { model: "auto" },
        { model: "auto" },
    ],
};

/** `per` is the pictures per prompt; the default of a plain run when left out. */
export interface CascadeModel {
    model: string;
    per?: number;
}

export interface CascadeOptions
    extends Omit<LabelRunOptions, "model" | "per" | "limit" | "items" | "known" | "prove"> {
    models: readonly CascadeModel[];
    /** The share, 0..1, of the items an earlier model was sure about that the last model checks. */
    audit: number;
}

/** A checked cascade; making one writes and spawns nothing. */
export interface CascadePlan {
    /** The run that gets the result. */
    run: string;
    /** The models, thresholds and audit share in words; two cascades with equal words may share a run. */
    words: string;
    options: CascadeOptions;
    /** The items the result does not hold yet, without those the user has answered in review. */
    items: string[];
    /** One plan per model, over all of `items`: what it would ask if no earlier model were sure. */
    steps: LabelRunPlan[];
}

export interface CascadeStep {
    model: string;
    /** Items the step was asked because nobody before it was sure; `open` of them it was not sure about either. */
    asked: number;
    open: number;
}

/** `stopped` null means every step ended and the result is stored; otherwise nothing of it is. */
export interface CascadeReport {
    steps: CascadeStep[];
    /** Of the `sure` items, how many the last model gave an answer for and how many it answered differently. */
    audit: { sure: number; checked: number; disagreed: number } | null;
    labelled: number;
    /** Items no model gave a usable answer for; the user has to, and no repeat asks for them again. */
    failed: string[];
    /** Items the result leaves out because nothing says that they are at fault; a repeat asks for them again. */
    retry: string[];
    /** Items the last model's calls failed on for a second time; the user gets them with the earlier answer. */
    unchecked: string[];
    stopped: LabelRunReport["stopped"];
    lastFailure: string | null;
}

/**
 * Checks everything any step could be refused for, so that no early model is paid for a cascade a later one
 * cannot finish. Throws LabelError like `planLabelRun`, and when the result run exists with other settings.
 */
export function planCascade(store: LabelStore, options: CascadeOptions): CascadePlan {
    const { runner, models, audit } = options;
    if (models.length < 2) {
        throw new LabelError("a cascade needs two or more models; use `ac label run` for one");
    }
    if (runner === "kiro" && options.maxUsd !== undefined) {
        throw new LabelError("--max-usd does not work with kiro, which reports credits and no dollars; "
            + "try the cascade on the blind sample with --sample");
    }
    const task = store.task();
    const state = store.state();
    assertThresholds(task.id, state.thresholds);
    const live = [...state.items.values()].filter((item) =>
        !item.discarded && (options.sample !== true || item.sample !== null));
    if (live.length === 0) {
        throw new LabelError(options.sample === true && state.items.size > 0
            ? `no blind sample yet; draw one with \`ac label sample ${task.id}\``
            : `task "${task.id}" has no items to label`);
    }

    // 1. The words that tell this cascade from every other one, and a name made from them.
    const limits = [...new Set(Object.values(state.thresholds))].sort((a, b) => a - b);
    const limitWords = limits.length === 1
        ? String(limits[0])
        : Object.entries(state.thresholds).map(([field, limit]) => `${field} ${limit}`).join(", ");
    const names = models.map(({ model, per }) => `${model}:${per ?? defaultPer(task)}`).join(" > ");
    const words = `${names} at ${limitWords}${audit === 0 ? "" : `, audit ${audit}`}`;
    const percents = limits.map((limit) => Number((limit * 100).toFixed(2))).join("-").slice(0, 40);
    const digest = createHash("sha256").update(JSON.stringify([words, options.seed ?? null])).digest("hex");
    const run = options.run ?? `${runner}-cascade-${percents}-${digest.slice(0, 6)}`;
    const info = store.runs().get(run);
    if (info !== undefined && (info.source !== runner || info.model !== words)) {
        throw new LabelError(`run "${run}" holds ${info.source} ${info.model ?? "predictions"}, this cascade is `
            + `${runner} ${words}; without --run it gets a name of its own and reuses the finished steps`);
    }

    // 2. The items the result still lacks. The answered blind ones stay in: they measure the cascade.
    const done = info === undefined ? new Map() : store.predictions(run);
    const givenUp = notedItems(store, run, "failed");
    const items = live
        .filter((item) => !done.has(item.id) && !givenUp.has(item.id)
            && (item.sample !== null || Object.values(item.fields).some((field) => field.status !== "human")))
        .map((item) => item.id);

    // 3. Every step as a run of its own, so that a finished one is reused and a stopped one resumed. A named
    // cascade shares none, which is how the same models are asked again after the guide changed.
    const ids = models.map(({ model, per }) => defaultRunId(runner, model, per ?? defaultPer(task)));
    const steps = models.map(({ model, per }, index): LabelRunPlan => {
        const id = ids[index]!;
        const same = ids.slice(0, index).filter((other) => other === id).length;
        // The same model again is a second opinion, so it must not find its own first answer.
        const own = same === 0 ? id : `${id.slice(0, 77)}-${same + 1}`;
        return planLabelRun(store, {
            ...stepOptions(options),
            model,
            per,
            items,
            run: options.run === undefined ? own : `${options.run.slice(0, 76)}-s${index + 1}`,
        });
    });
    return {
        run,
        words,
        options,
        items,
        steps,
    };
}

/**
 * Asks the first model for every item and each later one only for the items with a field nobody was sure
 * about, which is a value the hub would send to the user. The later model's answer then replaces the earlier
 * one for the whole item. The last model also checks a random share of the sure items: a field it answers
 * differently is stored with its value at confidence 0, so that the user decides whatever the threshold.
 *
 * The result is stored as one run at the end. Until then every answer is in the runs of the steps, so the
 * same cascade again pays only for what is missing.
 *
 * An item whose call failed at the last model is left out of the result, and so is one no model answered: a
 * repeat asks for them again. An item that failed at the last model when it was asked for alone, while the CLI
 * went on answering for others, is left to the user instead: at once when no model answered it, after the
 * second time when an earlier one did, whose answer is then stored at confidence 0.
 */
export async function executeCascade(
    store: LabelStore,
    plan: CascadePlan,
    hooks: {
        signal?: AbortSignal;
        onStep?: (step: LabelRunPlan) => void;
        onBatch?: (progress: LabelRunProgress, step: LabelRunPlan) => void;
    } = {},
): Promise<CascadeReport> {
    const { options } = plan;
    const { thresholds } = store.state();
    const task = store.task();
    const answers = new Map<string, Prediction>();
    const asked: string[][] = [];
    const report: CascadeReport = {
        steps: [],
        audit: null,
        labelled: 0,
        failed: [],
        retry: [],
        unchecked: [],
        stopped: null,
        lastFailure: null,
    };
    let open = plan.items;
    let final: Pick<LabelRunReport, "failed" | "unheard" | "hopeless"> = { failed: [], unheard: [], hopeless: [] };

    for (const [index, { run, model, per }] of plan.steps.entries()) {
        const last = index === plan.steps.length - 1;
        // The user may discard items in the browser while an earlier step runs.
        const state = store.state();
        const kept = (id: string): boolean => !state.items.get(id)!.discarded;
        open = open.filter(kept);
        const doubted = new Set(open);
        const sure = plan.items.filter((id) => kept(id) && !doubted.has(id) && answers.has(id));
        const audited = last ? drawAudit(sure, notedItems(store, run, "failed"), options, task) : [];
        const ids = [...open, ...audited];
        asked.push(ids);
        if (ids.length === 0) {
            report.steps.push({ model, asked: 0, open: 0 });
            continue;
        }

        // 1. The step itself, on what the budget of the whole cascade leaves.
        const step = planLabelRun(store, {
            ...stepOptions(options),
            model,
            per,
            run,
            items: withoutPassedOn(store, plan, index, ids),
            maxUsd: options.maxUsd === undefined ? undefined : budgetFor(store, plan, run, options.maxUsd),
            known: answeredBefore(store, plan, index),
            // Whether an item is given up for good depends on it.
            prove: last,
        });
        hooks.onStep?.(step);
        const result = await executeLabelRun(store, step, {
            signal: hooks.signal,
            onBatch: (progress) => hooks.onBatch?.(progress, step),
        });
        report.lastFailure = result.lastFailure ?? report.lastFailure;
        if (result.stopped !== null) {
            return { ...report, stopped: result.stopped };
        }
        noteItems(store, run, "failed", result.failed);
        if (last) {
            final = result;
        }

        // 2. Its answers. An item it could not answer keeps the earlier one and stays open.
        const predictions = store.predictions(run);
        for (const id of open) {
            const prediction = predictions.get(id);
            if (prediction !== undefined) {
                answers.set(id, prediction);
            }
        }
        const still = open.filter((id) => !isSure(answers.get(id), task, thresholds));
        report.steps.push({ model, asked: open.length, open: still.length });
        open = still;

        // 3. The check of the sure items, which only the last model does.
        if (audited.length > 0) {
            report.audit = { sure: sure.length, checked: 0, disagreed: 0 };
        }
        for (const id of audited) {
            const second = predictions.get(id);
            if (second !== undefined) {
                const checked = settle(answers.get(id)!, second, task, store.items().get(id)!);
                report.audit!.checked += 1;
                report.audit!.disagreed += checked === answers.get(id) ? 0 : 1;
                answers.set(id, checked);
            }
        }
    }

    // 4. What the last model left without an answer: given up, handed to the user, or asked for again.
    const lastRun = plan.steps.at(-1)!.run;
    const failedBefore = notedItems(store, lastRun, "alone");
    const hopeless = new Set(final.hopeless);
    const failedOn = final.unheard.filter((id) => answers.has(id));
    report.unchecked = failedOn.filter((id) => hopeless.has(id) && failedBefore.has(id));
    for (const id of report.unchecked) {
        answers.set(id, inDoubt(answers.get(id)!));
    }
    const handedOver = new Set(report.unchecked);
    const unanswered = final.failed.filter((id) => !answers.has(id));
    report.failed = unanswered.filter((id) => hopeless.has(id));
    report.retry = [
        ...failedOn.filter((id) => !handedOver.has(id)),
        ...unanswered.filter((id) => !hopeless.has(id)),
    ];
    const left = new Set(report.retry);
    const settled = [...answers.values()].filter((prediction) => !left.has(prediction.item));

    // 5. The result. Without a run to hold it nothing can be final.
    if (settled.length === 0 && !store.runs().has(plan.run)) {
        report.retry.push(...report.failed.splice(0));
    }
    if (settled.length > 0 || report.failed.length > 0) {
        if (!store.runs().has(plan.run)) {
            store.createRun({ run: plan.run, source: options.runner, model: plan.words });
        }
        // Costs are those of the steps for the items they were asked, whichever session or run paid for them.
        // An item left out brings its own when a repeat stores it.
        store.storeBatch(plan.run, settled, {
            failed: report.failed.length,
            ...shareOfCost(store, plan, asked.map((ids) => ids.filter((id) => !left.has(id)))),
        });
        noteItems(store, plan.run, "failed", report.failed);
    }
    noteItems(store, lastRun, "alone", failedOn.filter((id) => hopeless.has(id)));
    report.labelled = settled.length;
    return report;
}

/** A disagreement is stored at confidence 0 for the user to decide, which only a threshold between works with. */
function assertThresholds(task: string, thresholds: TaskState["thresholds"]): void {
    for (const [field, threshold] of Object.entries(thresholds)) {
        const why = threshold === 0
            ? "0, which accepts even the answers two models disagree on"
            : "1, which pays every model for every item and still sends all of them to the user";
        if (threshold === 0 || threshold === 1) {
            throw new LabelError(`the threshold of field "${field}" is ${why}; set one in between with `
                + `\`ac label threshold ${task} <value> --field ${field}\``);
        }
    }
}

/**
 * The sure items the last model checks: a random share, and every one whose check failed before, which is
 * the only reason the result lacks it.
 */
function drawAudit(sure: readonly string[], owed: ReadonlySet<string>, options: CascadeOptions, task: Task): string[] {
    if (options.audit === 0) {
        return [];
    }
    const fresh = sure.filter((id) => !owed.has(id));
    // A seed of its own: with the shared one the audit would pick the very items the blind sample holds.
    const seed = `${options.seed ?? task.id} audit`;
    return [...sure.filter((id) => owed.has(id)), ...drawSample(fresh, Math.ceil(options.audit * fresh.length), seed)];
}

/** `ids` without those that failed at this step before and have an answer of a later one. */
function withoutPassedOn(store: LabelStore, plan: CascadePlan, index: number, ids: readonly string[]): string[] {
    const failed = notedItems(store, plan.steps[index]!.run, "failed");
    const later = answeredBy(store, plan.steps.slice(index + 1));
    return ids.filter((id) => !failed.has(id) || !later.has(id));
}

/** The items an earlier step answered, without those that failed at this one. */
function answeredBefore(store: LabelStore, plan: CascadePlan, index: number): string[] {
    const failed = notedItems(store, plan.steps[index]!.run, "failed");
    return [...answeredBy(store, plan.steps.slice(0, index))].filter((id) => !failed.has(id));
}

function answeredBy(store: LabelStore, steps: readonly LabelRunPlan[]): Set<string> {
    const runs = store.runs();
    return new Set(steps.flatMap(({ run }) => (runs.has(run) ? [...store.predictions(run).keys()] : [])));
}

/** `failed`: a cascade saw the item fail in the run. `alone`: with nothing but the item itself to blame. */
type Note = "failed" | "alone";

/**
 * One item id per line, kept beside the predictions of the run. The event log only counts failures, and an
 * item without a prediction may as well be one the run was never asked for.
 */
function notePath(store: LabelStore, run: string, note: Note): string {
    return join(store.dir, "predictions", `${run}.${note}`);
}

/** The items noted for the run, those answered since included. */
function notedItems(store: LabelStore, run: string, note: Note): Set<string> {
    const path = notePath(store, run, note);
    return new Set(existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line) => line !== "") : []);
}

function noteItems(store: LabelStore, run: string, note: Note, ids: readonly string[]): void {
    const noted = notedItems(store, run, note);
    const added = ids.filter((id) => !noted.has(id));
    if (added.length > 0) {
        appendFileSync(notePath(store, run, note), added.map((id) => `${id}\n`).join(""), "utf8");
    }
}

/** The same values at confidence 0, which every threshold a cascade allows sends to the user. */
function inDoubt({ item, fields }: Prediction): Prediction {
    return {
        item,
        fields: Object.fromEntries(Object.entries(fields).map(([id, { value }]) => [id, { value, confidence: 0 }])),
    };
}

/** What the steps of a cascade have cost over all sessions, items of other cascades and runs included. */
export function cascadeCost(store: LabelStore, plan: CascadePlan): { usd: number | null; credits: number | null } {
    const costs = plan.steps.map((step) => runCost(store, step.run));
    const sum = (amounts: readonly (number | null)[]): number | null => {
        const known = amounts.filter((amount) => amount !== null);
        return known.length === 0 ? null : known.reduce((total, amount) => total + amount, 0);
    };
    return { usd: sum(costs.map((cost) => cost.usd)), credits: sum(costs.map((cost) => cost.credits)) };
}

/** The options every step shares; the run, the items and the budget are the step's own. */
function stepOptions(options: CascadeOptions): Omit<LabelRunOptions, "model"> {
    const { runner, parallel, maxUsd, timeoutMs, seed } = options;
    return { runner, parallel, maxUsd, timeoutMs, seed };
}

/** `executeLabelRun` compares its limit with what the one run has cost, so the others are taken off first. */
function budgetFor(store: LabelStore, plan: CascadePlan, run: string, maxUsd: number): number {
    const own = runCost(store, run).usd ?? 0;
    return maxUsd - (cascadeCost(store, plan).usd ?? 0) + own;
}

function isSure(prediction: Prediction | undefined, task: Task, thresholds: TaskState["thresholds"]): boolean {
    return task.fields.every((field) => {
        const predicted = prediction?.fields[field.id];
        return predicted !== undefined && isAccepted(predicted, thresholds[field.id]!);
    });
}

/** `first` itself when `second` agrees on every field, else a copy with the differing fields left in doubt. */
function settle(first: Prediction, second: Prediction, task: Task, item: Item): Prediction {
    const doubts = task.fields.flatMap((field): [string, PredictedField][] => {
        const value = second.fields[field.id]?.value ?? null;
        const agreed = value !== null
            && matches(field, first.fields[field.id]!.value, value, pictureOf(task, item, field));
        return agreed ? [] : [[field.id, { value, confidence: 0 }]];
    });
    return doubts.length === 0
        ? first
        : { item: first.item, fields: { ...first.fields, ...Object.fromEntries(doubts) } };
}

/** Each step's rate per item times the items it was asked here. */
function shareOfCost(
    store: LabelStore,
    plan: CascadePlan,
    asked: readonly string[][],
): { usd?: number; credits?: number; ms: number } {
    const total: { usd?: number; credits?: number; ms: number } = { ms: 0 };
    for (const [index, step] of plan.steps.entries()) {
        const count = asked[index]!.length;
        if (count === 0) {
            continue;
        }
        const share = count / Math.max(count, store.predictions(step.run).size);
        for (const event of store.events()) {
            if (event.type === "batch" && event.run === step.run) {
                total.ms += event.ms * share;
                if (event.usd !== undefined) {
                    total.usd = (total.usd ?? 0) + event.usd * share;
                }
                if (event.credits !== undefined) {
                    total.credits = (total.credits ?? 0) + event.credits * share;
                }
            }
        }
    }
    return total;
}
