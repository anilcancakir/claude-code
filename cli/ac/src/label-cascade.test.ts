import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LabelStore } from "./label-store.ts";

const INDEX = join(dirname(fileURLToPath(import.meta.url)), "index.ts");
const PIXEL = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
);

setDefaultTimeout(60_000);

/**
 * A CLI that answers per model from `plan.json`: `{"haiku": {"i1": [true, 0.9], "i2": null}}`, where null is no
 * line for the item and "crash" makes every call with the item in it fail. The nth call list of a repeated
 * model is under `<model>#<n>`, told apart by the log. A model without a list is down: all its calls fail.
 */
const FAKE = `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const dir = import.meta.dir;
const args = process.argv.slice(2);
const input = await Bun.stdin.text();
// With its pictures in it the prompt is a message of text and image blocks.
const prompt = args.includes("--input-format")
    ? JSON.parse(input).message.content.map((block) => block.text ?? "[picture]\\n").join("")
    : input;
const model = args[args.indexOf("--model") + 1];
const items = [...prompt.matchAll(/^item "(.+)"$/gm)].map((match) => match[1]);
const log = dir + "/calls.jsonl";
const before = existsSync(log) ? readFileSync(log, "utf8").trim().split("\\n").map((line) => JSON.parse(line)) : [];
const nth = before.filter((call) => call.model === model).length + 1;
appendFileSync(log, JSON.stringify({ model, items }) + "\\n");
const plan = JSON.parse(readFileSync(dir + "/plan.json", "utf8"));
const answers = plan[model + "#" + nth] ?? plan[model];
if (answers === undefined || items.some((item) => answers[item] === "crash")) {
    console.error(answers === undefined ? "monthly limit reached" : "cannot read the picture");
    process.exit(1);
}
const lines = items.filter((item) => answers[item]).map((item) => JSON.stringify({
    item,
    fields: { ok: { value: answers[item][0], confidence: answers[item][1] } },
}));
if (args[0] === "chat") {
    const say = (type, data) => console.log(JSON.stringify({ type, data }));
    say("sessionUpdate", {
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: lines.join("\\n") } },
    });
    say("metadata", { meteringUsage: [{ value: 0.1, unit: "credit" }] });
} else {
    console.log(JSON.stringify({
        type: "result", subtype: "success", is_error: false, result: lines.join("\\n"), total_cost_usd: 0.01,
    }));
}
`;

let root: string;
let bin: string;
let store: LabelStore;

beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "ac-label-cascade-")));
    bin = join(root, "bin");
    mkdirSync(bin);
    for (const name of ["claude", "kiro-cli"]) {
        writeFileSync(join(bin, name), FAKE);
        chmodSync(join(bin, name), 0o755);
    }
    ({ store } = LabelStore.create(root, {
        version: 1,
        id: "lanes",
        title: "Lanes",
        lang: "en",
        guide: "Say yes when the lane is free.",
        threshold: 0.6,
        fields: [{ id: "ok", label: "Ok", type: "boolean" }],
    }));
    addItems("i1", "i2", "i3", "i4");
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

function addItems(...ids: string[]): void {
    store.addItems(ids.map((id) => {
        writeFileSync(join(root, `${id}.png`), PIXEL);
        return { where: id, value: { id, images: { image: { path: `${id}.png`, width: 1, height: 1 } } } };
    }));
}

function answers(plan: Record<string, Record<string, [boolean | null, number] | "crash" | null>>): void {
    writeFileSync(join(bin, "plan.json"), JSON.stringify(plan));
}

function calls(): { model: string; items: string[] }[] {
    const log = join(bin, "calls.jsonl");
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
}

function label(...args: string[]) {
    const result = Bun.spawnSync([process.execPath, INDEX, "label", ...args], {
        cwd: root,
        env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
    });
    return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

/** The newest result run; its name ends in a hash of the settings. */
function cascadeRun(): string {
    return [...store.runs().keys()].filter((run) => run.includes("-cascade-60-")).at(-1) ?? "none";
}

function result(run: string): Record<string, [unknown, number]> {
    return Object.fromEntries([...store.predictions(run).values()]
        .map(({ item, fields }): [string, [unknown, number]] => [item, [fields.ok!.value, fields.ok!.confidence]])
        .sort());
}

const CASCADE = ["cascade", "lanes", "--runner", "claude", "--audit", "0"];

describe("ac label cascade", () => {
    test("asks each stronger model only what the one before it left open", () => {
        answers({
            haiku: { i1: [true, 0.9], i2: [true, 0.59], i3: [null, 0.99], i4: [true, 0.6] },
            sonnet: { i2: [false, 0.8], i3: [true, 0.5] },
            opus: { i3: [false, 0.55] },
        });

        const done = label(...CASCADE);

        expect(done.err).toBe("");
        expect(done.code).toBe(0);
        expect(calls().map(({ model, items }) => [model, items.sort()])).toEqual([
            ["haiku", ["i1", "i2", "i3", "i4"]],
            ["sonnet", ["i2", "i3"]],
            ["opus", ["i3"]],
        ]);
        expect(result(cascadeRun())).toEqual({
            i1: [true, 0.9],
            i2: [false, 0.8],
            i3: [false, 0.55],
            i4: [true, 0.6],
        });
        expect(store.state().run).toBe(cascadeRun());
        expect(done.out).toContain("step 1, haiku: 4 items, 2 passed on");
        expect(done.out).toContain("step 3, opus: 1 items, 1 still open");
    });

    test("asks nothing again when repeated, and reuses a finished run as its first step", () => {
        answers({
            haiku: { i1: [true, 0.9], i2: [true, 0.9], i3: [true, 0.9], i4: [true, 0.2] },
            sonnet: { i4: [true, 0.9] },
        });
        label("run", "lanes", "--runner", "claude", "--model", "haiku");

        const first = label(...CASCADE);
        const again = label(...CASCADE);

        expect(calls().map((call) => call.model)).toEqual(["haiku", "sonnet"]);
        expect(first.out).toContain("labelled 4");
        expect(again.code).toBe(0);
        expect(again.out).toContain("labelled 0");
        // The first run stays active until the user chooses.
        expect(store.state().run).toBe("claude-haiku-p5");
        expect(first.out).toContain(`ac label activate lanes ${cascadeRun()}`);
    });

    test("asks everything again under a new name, as after a change of the guide", () => {
        answers({ haiku: { i1: [true, 0.9], i2: [true, 0.9], i3: [true, 0.9], i4: [true, 0.9] } });
        label(...CASCADE);

        const named = label(...CASCADE, "--run", "guide-2");

        expect(named.err).toBe("");
        expect(calls()).toHaveLength(2);
        expect([...store.runs().keys()]).toEqual(["claude-haiku-p5", cascadeRun(), "guide-2-s1", "guide-2"]);
    });

    test("gives a repeated Kiro model a run of its own", () => {
        answers({
            "claude-haiku-5.5": { i1: [true, 0.9], i2: [true, 0.9], i3: [true, 0.1], i4: [true, 0.1] },
            "auto#1": { i3: [true, 0.9], i4: [true, 0.3] },
            "auto#2": { i4: [false, 0.95] },
        });

        const done = label("cascade", "lanes", "--runner", "kiro", "--audit", "0");

        expect(done.err).toBe("");
        expect([...store.runs().keys()]).toEqual([
            "kiro-claude-haiku-5.5-p5",
            "kiro-auto-p5",
            "kiro-auto-p5-2",
            cascadeRun(),
        ]);
        expect(result(cascadeRun()).i4).toEqual([false, 0.95]);
    });

    test("passes on an item without a usable answer, and keeps the earlier answer when the last one fails", () => {
        answers({
            haiku: { i1: [true, 0.9], i2: null, i3: [true, 0.4], i4: [true, 0.9] },
            sonnet: { i2: [true, 0.9], i3: null },
        });

        const done = label(...CASCADE, "--models", "haiku,sonnet");

        expect(done.code).toBe(0);
        expect(result(cascadeRun())).toMatchObject({ i2: [true, 0.9], i3: [true, 0.4] });
    });

    test("stores no result when the budget stops it, and goes on where it stopped", () => {
        answers({
            haiku: { i1: [true, 0.1], i2: [true, 0.9], i3: [true, 0.9], i4: [true, 0.9] },
            sonnet: { i1: [true, 0.9] },
        });

        const stopped = label(...CASCADE, "--max-usd", "0.01");

        expect(stopped.code).toBe(1);
        expect(stopped.out).toContain("stopped: the cascade has reached --max-usd 0.01");
        expect(cascadeRun()).toBe("none");
        expect(label(...CASCADE, "--max-usd", "1").out).toContain("labelled 4");
        expect(calls().map((call) => call.model)).toEqual(["haiku", "sonnet"]);
    });

    test("reuses the steps under other settings, and refuses them only for a name already taken", () => {
        const sure: Record<string, [boolean, number]> = {
            i1: [true, 0.9], i2: [true, 0.9], i3: [true, 0.9], i4: [true, 0.9],
        };
        answers({ haiku: sure, opus: sure });
        label(...CASCADE);

        const wider = label("cascade", "lanes", "--audit", "50%");

        expect(wider.err).toBe("");
        expect(calls().map(({ model, items }) => [model, items.length])).toEqual([["haiku", 4], ["opus", 2]]);
        label(...CASCADE, "--run", "mine");
        const other = label(...CASCADE, "--run", "mine", "--models", "haiku,opus");
        expect(other.code).toBe(1);
        expect(other.err).toContain("without --run");
        expect(label(...CASCADE, "--models", "haiku").err).toContain("two or more");
        expect(label(...CASCADE, "--models", "haiku:0,opus").err).toContain("--models");
        expect(label(...CASCADE, "--models", "haiku,opus:99").err).toContain("above the 20 pictures");
        expect(calls()).toHaveLength(3);
    });

    test("never activates an empty result, and refuses a pilot without a sample", () => {
        answers({ haiku: {}, sonnet: {}, opus: {} });
        store.importPredictions({ run: "own" }, [
            { where: "i1", value: { item: "i1", fields: { ok: { value: true, confidence: 0.9 } } } },
        ]);
        store.append({ type: "activate", run: "own" });

        const useless = label(...CASCADE, "--activate");
        const pilot = label(...CASCADE, "--activate", "--sample");

        expect(useless.code).toBe(1);
        expect(cascadeRun()).toBe("none");
        expect(pilot.err).toContain("no blind sample yet");
        expect(store.state().run).toBe("own");
    });

    test("does not pay for items the user has answered in review, but measures on the blind ones", () => {
        store.append({ type: "sample", items: ["i2"] });
        label("answer", "lanes", "i1", "--set", "ok=true");
        label("answer", "lanes", "i2", "--set", "ok=true");
        answers({ haiku: { i2: [true, 0.9], i3: [true, 0.9], i4: [true, 0.9] } });

        label(...CASCADE);

        expect(calls().flatMap((call) => call.items).sort()).toEqual(["i2", "i3", "i4"]);
    });

    test("lets the last model check a random share of the sure answers and sends a disagreement to the user", () => {
        answers({
            haiku: { i1: [true, 0.9], i2: [true, 0.9], i3: [true, 0.9], i4: [true, 0.1] },
            sonnet: { i4: [true, 0.9] },
            opus: { i1: [true, 0.7], i2: [false, 0.99], i3: [null, 0.9], i4: [true, 0.2] },
        });

        const done = label("cascade", "lanes", "--runner", "claude", "--audit", "100%");

        expect(done.err).toBe("");
        expect(calls().at(-1)).toMatchObject({ model: "opus" });
        // An agreed answer keeps its own confidence; a disagreement holds the auditor's at 0.
        expect(result(cascadeRun())).toEqual({
            i1: [true, 0.9],
            i2: [false, 0],
            i3: [null, 0],
            i4: [true, 0.9],
        });
        expect(done.out).toContain("audited 4 of 4 sure items, 2 disagreed");
        expect(store.runs().get(cascadeRun())?.model).toBe("haiku:5 > sonnet:5 > opus:5 at 0.6, audit 1");
    });

    test("audits a tenth by default, at least one item, the same ones again after a stop", () => {
        const sure: Record<string, [boolean, number]> = {
            i1: [true, 0.9], i2: [true, 0.9], i3: [true, 0.9], i4: [true, 0.9],
        };
        answers({ haiku: sure, opus: {} });
        const run = ["cascade", "lanes", "--runner", "claude"];

        const unanswered = label(...run);
        const audited = calls().filter((call) => call.model === "opus").flatMap((call) => call.items);

        expect(new Set(audited).size).toBe(1);
        expect(unanswered.out).toContain("audited 0 of 4 sure items, 0 disagreed");
        expect(result(cascadeRun())).toEqual(sure);
    });

    test("does not audit the items the blind sample drew", () => {
        const ids = Array.from({ length: 40 }, (_, index) => `n${index}`);
        store.addItems(ids.map((id) => ({ where: id, value: { ...store.items().get("i1")!, id } })));
        const sure = Object.fromEntries([...store.items().keys()].map((id) => [id, [true, 0.9] as [boolean, number]]));
        answers({ haiku: sure, opus: sure });
        label("sample", "lanes", "--size", "5");
        const sampled = [...store.state().items.values()].filter((item) => item.sample !== null).map(({ id }) => id);

        label("cascade", "lanes", "--runner", "claude");

        const audited = calls().filter((call) => call.model === "opus").flatMap((call) => call.items);
        expect(audited).toHaveLength(5);
        expect(audited.filter((id) => sampled.includes(id)).length).toBeLessThan(3);
    });

    test("asks Claude unless told otherwise", () => {
        answers({ haiku: { i1: [true, 0.9], i2: [true, 0.9], i3: [true, 0.9], i4: [true, 0.9] } });

        expect(label("cascade", "lanes", "--audit", "0").code).toBe(0);
        expect([...store.runs().keys()]).toEqual(["claude-haiku-p5", cascadeRun()]);
    });

    test("counts in compare what the steps cost for the items they were asked", () => {
        store.append({ type: "sample", items: ["i1"] });
        answers({
            haiku: { i1: [true, 0.9], i2: [true, 0.9], i3: [true, 0.9], i4: [true, 0.1] },
            sonnet: { i4: [true, 0.9] },
        });
        label(...CASCADE);
        label("answer", "lanes", "i1", "--set", "ok=true");

        const rows = JSON.parse(label("compare", "lanes", "--json").out).runs;

        const row = rows.find((entry: { info: { run: string } }) => entry.info.run === cascadeRun());
        expect(row.usdPer100).toBeCloseTo(0.5);
        expect(row.info.model).toBe("haiku:5 > sonnet:5 > opus:5 at 0.6");
    });

    test("goes on to a result when pictures fail at every model, and never asks for those again", () => {
        addItems("i5", "i6", "i7", "i8");
        const bad = { i1: "crash", i2: "crash", i3: "crash", i4: "crash" } as const;
        const good: Record<string, [boolean, number]> = {
            i5: [true, 0.9], i6: [true, 0.9], i7: [true, 0.9], i8: [true, 0.9],
        };
        answers({ haiku: { ...bad, ...good }, sonnet: { ...bad, ...good } });
        const run = [...CASCADE, "--models", "haiku:1,sonnet:1"];

        const done = label(...run);
        const asked = calls().length;
        const again = label(...run);

        expect(done.out).not.toContain("stopped");
        expect(done.code).toBe(0);
        expect(result(cascadeRun())).toEqual(good);
        expect(done.out).toMatch(/no model answered 4 items: (i[1-4](, )?){4}\n/);
        expect(done.out).toContain("ac label discard lanes <id>");
        expect(store.state().items.get("i1")!.fields.ok!.status).toBe("unlabelled");
        expect(again.code).toBe(0);
        expect(again.out).toContain("nothing left to label");
        expect(calls()).toHaveLength(asked);
    });

    test("checks a model that answered nothing yet with an item an earlier step answered", () => {
        answers({
            haiku: { i1: [true, 0.1], i2: [true, 0.1], i3: [true, 0.1], i4: [true, 0.9] },
            sonnet: { i1: "crash", i2: "crash", i3: "crash", i4: [false, 0.8] },
        });
        const run = [...CASCADE, "--models", "haiku:1,sonnet:1"];

        const done = label(...run);

        expect(done.code).toBe(1);
        expect(done.out).toContain("3 items got no answer yet");
        expect(result(cascadeRun())).toEqual({ i4: [true, 0.9] });
        expect(store.predictions("claude-sonnet-p1").size).toBe(0);

        const before = calls().length;
        answers({ sonnet: { i1: [true, 0.7], i2: [true, 0.7], i3: [true, 0.7] } });
        const again = label(...run);

        expect(again.code).toBe(0);
        expect(calls().slice(before).map(({ model, items }) => `${model} ${items}`).sort())
            .toEqual(["sonnet i1", "sonnet i2", "sonnet i3"]);
        expect(Object.keys(result(cascadeRun()))).toEqual(["i1", "i2", "i3", "i4"]);
    });

    test("stops when a later model is down, and a resume leaves out what a later step has answered", () => {
        answers({
            haiku: { i1: "crash", i2: [true, 0.1], i3: [true, 0.1], i4: [true, 0.9] },
            sonnet: { i1: [true, 0.3], i2: [true, 0.3], i3: [true, 0.3] },
        });
        const run = [...CASCADE, "--models", "haiku:1,sonnet:1,opus:1", "--parallel", "1"];

        const stopped = label(...run);

        expect(stopped.code).toBe(1);
        expect(stopped.out).toContain("last failed call: monthly limit reached");
        expect(stopped.out).toContain("stopped: claude failed several times in a row");
        expect(cascadeRun()).toBe("none");
        // Three batches with one retry each, and a check after each with an item an earlier step answered.
        expect(calls().filter((call) => call.model === "opus")).toHaveLength(9);

        const before = calls().length;
        answers({ opus: { i1: [true, 0.9], i2: [true, 0.9], i3: [true, 0.9] } });
        const done = label(...run);

        expect(done.code).toBe(0);
        expect(calls().slice(before).map((call) => call.model)).toEqual(["opus", "opus", "opus"]);
        expect(Object.keys(result(cascadeRun()))).toHaveLength(4);
    });

    test("says which audits failed and asks the auditor only for those again", () => {
        addItems("i5");
        const sure: Record<string, [boolean, number]> = {
            i1: [true, 0.9], i2: [true, 0.9], i3: [true, 0.9], i4: [true, 0.9], i5: [true, 0.9],
        };
        answers({ haiku: sure, sonnet: { ...sure, i1: "crash", i2: "crash", i5: "crash" } });
        const run = ["cascade", "lanes", "--audit", "80%", "--models", "haiku:1,sonnet:1"];

        const partly = label(...run);
        const stored = result(cascadeRun());
        const open = Object.keys(sure).filter((id) => stored[id] === undefined);

        // Four of the five are drawn, so at least two of the three bad ones.
        expect(partly.code).toBe(1);
        expect(open.length).toBeGreaterThan(1);
        expect(partly.out).toContain(`audited ${4 - open.length} of 5 sure items, 0 disagreed`);
        expect(partly.out).toContain(`${open.length} items got no answer yet`);

        const before = calls().length;
        answers({ sonnet: { i1: [false, 0.9], i2: [false, 0.9], i5: [false, 0.9] } });
        const again = label(...run);

        expect(again.code).toBe(0);
        expect(again.out).toContain(`audited ${open.length} of ${open.length} sure items, ${open.length} disagreed`);
        expect(calls().slice(before).map(({ model, items }) => `${model} ${items}`).sort())
            .toEqual(open.map((id) => `sonnet ${id}`));
    });

    test("does not give up an item for good while the CLI is down", () => {
        const good: Record<string, [boolean, number]> = {
            i1: [true, 0.9], i2: [true, 0.9], i3: [true, 0.9], i4: [true, 0.9],
        };
        answers({ haiku: good, sonnet: good });
        const run = [...CASCADE, "--models", "haiku,sonnet"];
        label(...run);
        addItems("i5");
        answers({});

        const down = label(...run);
        answers({ haiku: { i5: [true, 0.9] } });
        const up = label(...run);

        expect(down.code).toBe(1);
        expect(down.out).toContain("1 items got no answer yet: i5");
        expect(up.out).toContain("labelled 1");
        expect(result(cascadeRun()).i5).toEqual([true, 0.9]);
    });

    test("does not give up items for good while the CLI answers only prose", () => {
        const good: Record<string, [boolean, number]> = {
            i1: [true, 0.9], i2: [true, 0.9], i3: [true, 0.9], i4: [true, 0.9],
        };
        answers({ haiku: good, sonnet: good });
        const run = [...CASCADE, "--models", "haiku,sonnet"];
        label(...run);
        const ids = Array.from({ length: 40 }, (_, index) => `n${index}`);
        addItems(...ids);
        answers({ haiku: {}, sonnet: {} });

        const prose = label(...run);
        answers({ haiku: Object.fromEntries(ids.map((id) => [id, [true, 0.9]])) });
        const up = label(...run);

        expect(prose.code).toBe(1);
        expect(prose.out).not.toContain("no model answered");
        expect(up.code).toBe(0);
        expect(up.out).toContain("labelled 40");
    });

    test("gives up only the bad picture of a batch, not its neighbours", () => {
        addItems("i5", "i6", "i7", "i8", "i9");
        const list = Object.fromEntries([...store.items().keys()].map((id): [string, [boolean, number] | "crash"] =>
            [id, id === "i3" ? "crash" : [true, 0.9]]));
        answers({ haiku: list, sonnet: list });

        const done = label(...CASCADE, "--models", "haiku,sonnet");

        expect(done.code).toBe(0);
        expect(done.out).toContain("no model answered 1 items: i3\n");
        expect(store.predictions(cascadeRun()).size).toBe(8);
    });

    test("hands an item to the user once the last model has failed on it twice", () => {
        answers({
            haiku: { i1: [true, 0.4], i2: [true, 0.4], i3: [true, 0.9], i4: [true, 0.9] },
            sonnet: { i1: "crash", i2: [true, 0.9], i3: [true, 0.9], i4: [true, 0.9] },
        });
        const run = [...CASCADE, "--models", "haiku:1,sonnet:1"];

        const first = label(...run);
        const second = label(...run);
        const asked = calls().length;
        const third = label(...run);

        expect(first.code).toBe(1);
        expect(first.out).toContain("1 items got no answer yet: i1");
        expect(second.code).toBe(0);
        expect(second.out).toContain("sonnet failed twice on 1 items: i1");
        expect(result(cascadeRun())).toMatchObject({ i1: [true, 0] });
        expect(third.out).toContain("nothing left to label");
        expect(calls()).toHaveLength(asked);
    });

    test("says that a repeat asks again when nothing at all was answered", () => {
        answers({ haiku: {}, sonnet: {} });

        const done = label(...CASCADE, "--models", "haiku,sonnet");

        expect(done.code).toBe(1);
        expect(done.out).toContain("4 items got no answer yet");
        expect(done.out).toContain("the same command asks for those again");
        expect(done.out).not.toContain("no model answered");
    });

    test("refuses a threshold that accepts a disagreement or trusts nothing", () => {
        answers({ haiku: {} });
        for (const [value, why] of [["0", "disagree"], ["1", "every model"]] as const) {
            store.append({ type: "threshold", value: Number(value), field: "ok" });

            const refused = label(...CASCADE);

            expect(refused.code).toBe(1);
            expect(refused.err).toContain(why);
            expect(refused.err).toContain("ac label threshold lanes <value> --field ok");
        }
        expect(calls()).toEqual([]);
    });

    test("tells the same model in another spelling apart, also when it resumes", () => {
        answers({
            haiku: { i1: [true, 0.1], i2: [true, 0.9], i3: [true, 0.9], i4: [true, 0.9] },
            Haiku: { i1: [true, 0.9] },
        });
        const run = [...CASCADE, "--models", "haiku,Haiku"];

        const done = label(...run);

        expect(done.err).toBe("");
        expect([...store.runs().keys()]).toEqual(["claude-haiku-p5", "claude-haiku-p5-2", cascadeRun()]);
        expect(label(...run).err).toBe("");
    });

    test("exits 0 when the user has answered everything", () => {
        answers({});
        for (const id of ["i1", "i2", "i3", "i4"]) {
            store.append({ type: "answer", item: id, by: "user", mode: "review", values: { ok: true } });
        }

        const done = label(...CASCADE);

        expect(done.code).toBe(0);
        expect(done.out).toContain("nothing left to label");
        expect(calls()).toEqual([]);
    });

    test("names only options a cascade has when it refuses a budget for Kiro", () => {
        const refused = label("cascade", "lanes", "--runner", "kiro", "--max-usd", "1");

        expect(refused.code).toBe(1);
        expect(refused.err).toContain("--sample");
        expect(refused.err).not.toContain("--limit");
    });

    test("writes nothing on a dry run", () => {
        answers({});

        const dry = label(...CASCADE, "--dry-run");

        expect(dry.out).toContain("haiku:5 > sonnet:5 > opus:5 at 0.6");
        expect(dry.out).toContain("4 items");
        expect(store.events()).toEqual([]);
        expect(calls()).toEqual([]);
    });
});
