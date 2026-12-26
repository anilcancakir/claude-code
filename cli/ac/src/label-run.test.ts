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
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { crc32 } from "./design-shot.ts";
import { isAlive } from "./hub-files.ts";
import { executeLabelRun, parseReply, planLabelRun, prepareCall, runCost } from "./label-run.ts";
import type { LabelRunOptions, LabelRunReport } from "./label-run.ts";
import { LabelStore } from "./label-store.ts";

const INDEX = join(dirname(fileURLToPath(import.meta.url)), "index.ts");

setDefaultTimeout(60_000);

const OK = { id: "ok", label: "Ok", type: "boolean" };
const CAR = { id: "car", label: "Car", type: "box", options: ["car"] };
const TASK = {
    version: 1,
    id: "lanes",
    title: "Lanes",
    lang: "en",
    guide: "Say yes when the lane is free.",
    fields: [OK],
};

/**
 * What every fake CLI starts with: the prompt from stdin, the item ids in it, its 1-based call number, and a
 * log line per call. `answer` is a good line, `claude` prints the events the real CLI prints.
 */
const PRELUDE = `#!${process.execPath}
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
const dir = import.meta.dir;
const args = process.argv.slice(2);
const input = await Bun.stdin.text();
// With its pictures in it the prompt is a message of text and image blocks.
const prompt = args.includes("--input-format")
    ? JSON.parse(input).message.content.map((block) => block.text ?? "[picture]\\n").join("")
    : input;
const items = [...prompt.matchAll(/^item "(.+)"$/gm)].map((match) => match[1]);
let call = 1;
for (;; call += 1) {
    try { mkdirSync(dir + "/call-" + call); break; } catch {}
}
appendFileSync(dir + "/calls.jsonl", JSON.stringify({ call, args, items, prompt }) + "\\n");
const answer = (item, value = true) =>
    JSON.stringify({ item, fields: { ok: { value, confidence: 0.9 } } });
const claude = (lines, extra = {}) => [
    { type: "system", subtype: "init" },
    { type: "result", subtype: "success", is_error: false, result: lines.join("\\n"), total_cost_usd: 0.01, ...extra },
].forEach((event) => console.log(JSON.stringify(event)));
const kiro = (type, data) => console.log(JSON.stringify({ type, data: { sessionId: "s", ...data } }));
const say = (text, sessionUpdate = "agent_message_chunk") =>
    kiro("sessionUpdate", { update: { sessionUpdate, content: { type: "text", text } } });
const hang = async () => {
    // In a process group of its own, which is where kiro-cli puts its backend.
    const child = spawn("sleep", ["300"], { stdio: "inherit", detached: true });
    writeFileSync(dir + "/pids-" + call, process.pid + " " + child.pid);
    await new Promise(() => setInterval(() => {}, 1000));
};
`;

let root: string;
let bin: string;
let path: string | undefined;

beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "ac-label-run-")));
    bin = join(root, "bin");
    mkdirSync(bin);
    path = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${path}`;
});

afterEach(() => {
    process.env.PATH = path;
    rmSync(root, { recursive: true, force: true });
});

function fake(name: string, body: string): void {
    const file = join(bin, name);
    writeFileSync(file, PRELUDE + body);
    chmodSync(file, 0o755);
}

function calls(): { call: number; args: string[]; items: string[]; prompt: string }[] {
    const log = join(bin, "calls.jsonl");
    return existsSync(log)
        ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line))
        : [];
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

function picture(name: string, width = 200, height = 100): void {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk("IHDR", Buffer.concat([uint(width, 4), uint(height, 4), Buffer.from([8, 0, 0, 0, 0])])),
        pngChunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))),
        pngChunk("IEND", Buffer.alloc(0)),
    ]));
}

/** A task with `count` one-picture items named i1, i2 and so on. */
function seed(count: number, fields: readonly unknown[] = [OK], size: [number, number] = [200, 100]): LabelStore {
    const { store } = LabelStore.create(root, { ...TASK, fields });
    const ids = Array.from({ length: count }, (_, index) => `i${index + 1}`);
    for (const id of ids) {
        picture(`shots/${id}.png`, ...size);
    }
    store.addItems(ids.map((id) => ({
        where: id,
        value: {
            id,
            images: { image: { path: `shots/${id}.png`, width: size[0], height: size[1] } },
            meta: { truth: "SECRET-META" },
        },
    })));
    return store;
}

const OPTIONS: LabelRunOptions = { runner: "claude", model: "haiku", parallel: 1 };

function run(store: LabelStore, options: Partial<LabelRunOptions> = {}): Promise<LabelRunReport> {
    return executeLabelRun(store, planLabelRun(store, { ...OPTIONS, ...options }));
}

function batches(store: LabelStore) {
    return store.events().flatMap((event) => (event.type === "batch" ? [event] : []));
}

function alive(name: string): boolean[] {
    return readFileSync(join(bin, name), "utf8").split(" ").map((pid) => isAlive(Number(pid)));
}

async function until(done: () => boolean): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (!done()) {
        if (Date.now() > deadline) {
            throw new Error("waited 15 s in vain");
        }
        await Bun.sleep(20);
    }
}

/** What `call` throws, as text. */
function refusal(call: () => unknown): string {
    try {
        call();
    } catch (error) {
        return (error as Error).message;
    }
    return "nothing was refused";
}

describe("state of a run", () => {
    test("keeps the good lines of a partial reply and asks for the rest once, in half batches", async () => {
        const store = seed(8);
        fake("claude", `claude(items.filter((i) => !["i3", "i5", "i7"].includes(i)).map((i) => answer(i)));`);

        const report = await run(store, { per: 4 });

        expect(report.labelled).toBe(5);
        expect(report.failed.sort()).toEqual(["i3", "i5", "i7"]);
        expect([...store.predictions("claude-haiku-p4").keys()].sort()).toEqual(["i1", "i2", "i4", "i6", "i8"]);
        const asked = calls().flatMap((call) => call.items);
        expect(asked.filter((item) => item === "i3").length).toBeOneOf([2, 3]);
        expect(asked.filter((item) => item === "i1")).toHaveLength(1);
        expect(calls().some((call) => call.items.join() === "i3")).toBe(true);
        const sizes = calls().map((call) => call.items.length);
        expect(sizes.filter((size) => size === 4)).toHaveLength(2);
        expect(sizes.every((size) => size === 4 || size <= 2)).toBe(true);
    });

    test("stores the cost of a reply that is not usable and completes the items on the second ask", async () => {
        const store = seed(2);
        fake("claude", `
            const cut = answer(items[0]).slice(0, 30);
            claude(call === 1 ? [cut, "sorry"] : items.map((i) => answer(i)));`);

        const report = await run(store, { per: 2 });

        expect(report.failed).toEqual([]);
        expect(batches(store).map(({ items, failed, usd }) => ({ items, failed, usd }))).toEqual([
            { items: 0, failed: 2, usd: 0.01 },
            { items: 1, failed: 0, usd: 0.01 },
            { items: 1, failed: 0, usd: 0.01 },
        ]);
        expect(report.usd).toBeCloseTo(0.03);
    });

    test("keeps what a crashing call printed", async () => {
        const store = seed(3);
        fake("kiro-cli", `
            say(answer(items[0], false), "agent_thought_chunk");
            say("I read them. " + answer(items[0]).slice(0, 20));
            say(answer(items[0]).slice(20) + "\\n{\\"item\\": \\"i");
            kiro("metadata", { meteringUsage: [{ value: 0.12, unit: "credit", unitPlural: "credits" }] });
            if (call === 1) {
                kiro("runError", { stage: "prompt", message: "backend went away" });
                process.stdout.write('{"type":"sessionUp');
            }
            process.exit(call === 1 ? 1 : 0);`);

        const report = await run(store, { runner: "kiro", per: 3 });

        expect(calls().map((call) => call.items.length)).toEqual([3, 1, 1]);
        expect(report).toMatchObject({ labelled: 3, failed: [], usd: null, lastFailure: "backend went away" });
        expect([...store.predictions("kiro-haiku-p3").values()].every((entry) => entry.fields.ok?.value)).toBe(true);
        expect(report.credits).toBeCloseTo(0.36);
    });

    test("counts the cost of an error result with exit 0 as a failed call", async () => {
        const store = seed(1);
        fake("claude", `claude(["limit reached"], { is_error: true, total_cost_usd: 0.5 });`);

        const report = await run(store);

        expect(report.failed).toEqual(["i1"]);
        expect(report.usd).toBe(1);
        expect(report.lastFailure).toBe("limit reached");
    });

    test("stops after three failed batches in a row and hands over the CLI's own message", async () => {
        const store = seed(20);
        fake("claude", `console.error("noise\\nInvalid API key, please run /login"); process.exit(1);`);

        const report = await run(store, { per: 2 });

        // Each batch of two and its two halves, then three items from elsewhere.
        expect(calls()).toHaveLength(12);
        expect(report.stopped).toBe("failures");
        expect(report.lastFailure).toContain("Invalid API key, please run /login");
        expect(report.untouched).toBe(11);
    });

    test("never fails a healthy picture for its neighbours", async () => {
        const store = seed(41);
        for (const [name, bad] of [["crash", "process.exit(1)"], ["prose", `claude(["sorry"])`]]) {
            for (const per of [5, 10]) {
                fake("claude", `
                    if (items.some((i) => ["i7", "i8"].includes(i))) { ${bad}; process.exit(); }
                    claude(items.map((i) => answer(i)));`);

                const report = await run(store, { per, run: `${name}-${per}` });

                expect(report).toMatchObject({ stopped: null, labelled: 39 });
                expect(report.failed.sort()).toEqual(["i7", "i8"]);
            }
        }
    });

    test("splits a run's only batch to the end although both halves fail", async () => {
        const store = seed(5);
        fake("claude", "");
        const order = planLabelRun(store, { ...OPTIONS, per: 5 }).batches.flat();
        const bad = [order[0]!, order[2]!];
        fake("claude", `
            if (items.some((i) => ${JSON.stringify(bad)}.includes(i))) { process.exit(1); }
            claude(items.map((i) => answer(i)));`);

        const report = await run(store, { per: 5 });

        expect(report).toMatchObject({ stopped: null, labelled: 3 });
        expect(report.failed.sort()).toEqual(bad.sort());
    });

    test("asks a broken CLI only a few times, however large the batches", async () => {
        const store = seed(100, [OK], [2, 2]);
        fake("claude", `process.exit(1);`);
        expect(await run(store, { per: 20 })).toMatchObject({ stopped: "failures", labelled: 0 });
        expect(calls()).toHaveLength(12);

        fake("claude", `if (call > 13) { process.exit(1); } claude(items.map((i) => answer(i)));`);
        const later = await run(store, { per: 20, run: "later" });
        expect(later).toMatchObject({ stopped: "failures", labelled: 20 });
        // Three batches of three calls and a check each, then the check that stops the run.
        expect(calls()).toHaveLength(12 + 1 + 13);
    });

    test("tries items from elsewhere before it stops a run that answered nothing yet", async () => {
        const store = seed(20);
        fake("claude", "");
        const bad = planLabelRun(store, { ...OPTIONS, per: 1 }).batches.flat().slice(0, 3);
        fake("claude", `
            if (${JSON.stringify(bad)}.includes(items[0])) { process.exit(1); }
            claude(items.map((i) => answer(i)));`);

        const report = await run(store, { per: 1 });

        expect(report).toMatchObject({ stopped: null, labelled: 17 });
        expect(report.failed.sort()).toEqual(bad.sort());
    });

    test("counts a batch with its own retry as one failure", async () => {
        const store = seed(5);
        fake("claude", `if (call <= 4) { process.exit(1); } claude(items.map((i) => answer(i)));`);

        expect(await run(store, { per: 1 })).toMatchObject({ stopped: null, labelled: 3 });
        expect(calls()).toHaveLength(7);
    });

    test("goes on past pictures that crash the CLI once an answered item shows that it works", async () => {
        const store = seed(8);
        const bad = `["i1", "i2", "i3", "i4"].includes(items[0])`;
        fake("claude", `if (${bad}) { process.exit(1); } claude(items.map((i) => answer(i)));`);
        const first = await run(store, { per: 1 });
        const { length } = calls();

        const resumed = await run(store, { per: 1 });

        expect(first).toMatchObject({ stopped: null, labelled: 4 });
        expect(resumed).toMatchObject({ stopped: null, labelled: 0, untouched: 0, usd: 0.01 });
        expect(resumed.failed.sort()).toEqual(["i1", "i2", "i3", "i4"]);
        const asked = calls().slice(length).map((call) => call.items[0]!);
        expect(asked).toHaveLength(9);
        expect(["i5", "i6", "i7", "i8"]).toContain(asked[6]!);
        expect(store.predictions("claude-haiku-p1").size).toBe(4);
    });

    test("stops when the answered item fails too, after one check however many calls run at once", async () => {
        const store = seed(40);
        fake("claude", `if (call > 4) { process.exit(1); } claude(items.map((i) => answer(i)));`);

        const report = await run(store, { per: 1, parallel: 4 });

        expect(report).toMatchObject({ stopped: "failures", labelled: 4 });
        expect(report.untouched).toBeGreaterThan(25);
        const asked = calls().map((call) => call.items[0]!);
        expect(asked.filter((item) => store.predictions("claude-haiku-p1").has(item))).toHaveLength(5);
    });

    test("does not check the CLI beyond the budget", async () => {
        const store = seed(6);
        fake("claude", `claude(call === 1 ? items.map((i) => answer(i)) : [], { is_error: call > 1 });`);

        const report = await run(store, { per: 1, maxUsd: 0.065 });

        expect(report).toMatchObject({ stopped: "budget", labelled: 1 });
        expect(calls()).toHaveLength(7);
    });

    test("keeps the message of a Kiro error with exit code 0 and counts the call as failed", async () => {
        const store = seed(20);
        fake("kiro-cli", `kiro("runError", { stage: "prompt", message: "monthly limit reached" });`);

        const report = await run(store, { runner: "kiro", per: 1 });

        expect(report).toMatchObject({ stopped: "failures", lastFailure: "monthly limit reached" });
        expect(calls()).toHaveLength(9);
    });

    test("stops a model that never answers in the asked form, but not over a few such replies", async () => {
        const store = seed(20);
        fake("claude", `claude(["I would rather not."]);`);
        const report = await run(store, { per: 1 });
        expect(calls()).toHaveLength(23);
        expect(report).toMatchObject({ stopped: "failures", labelled: 0, untouched: 7 });
        expect(report.lastFailure).toBe("the reply held no usable answer");

        fake("claude", `claude(["i1", "i2", "i3"].includes(items[0]) ? ["?"] : items.map((i) => answer(i)));`);
        const rest = await run(store, { per: 1, run: "other" });
        expect(rest).toMatchObject({ stopped: null, labelled: 17 });
    });

    test("asks Kiro through an agent that can only read, in a directory gone afterwards", async () => {
        const store = seed(1);
        fake("kiro-cli", `
            const { readFileSync, realpathSync } = await import("node:fs");
            const agent = readFileSync(".kiro/agents/ac-label.json", "utf8");
            writeFileSync(dir + "/agent.json", JSON.stringify({ cwd: realpathSync("."), agent: JSON.parse(agent) }));
            say(answer(items[0]));`);

        await run(store, { runner: "kiro" });

        const seen = JSON.parse(readFileSync(join(bin, "agent.json"), "utf8"));
        expect(calls()[0]!.args.join(" ")).toContain("--agent ac-label");
        expect(seen.agent).toMatchObject({ name: "ac-label", tools: ["read"], mcpServers: {}, includeMcpJson: false });
        expect(seen.cwd.startsWith(root)).toBe(false);
        expect(existsSync(seen.cwd)).toBe(false);
    });

    test("never repeats an answer in the failure message", async () => {
        const store = seed(1);
        fake("claude", `console.error(answer(items[0]) + "\\nboom"); process.exit(1);`);

        expect((await run(store)).lastFailure).toBe("boom");
    });

    test("stops starting batches once the run has cost the limit, earlier sessions included", async () => {
        const store = seed(6);
        fake("claude", `claude(items.map((i) => answer(i)));`);

        const first = await run(store, { per: 1, maxUsd: 0.02 });
        const second = await run(store, { per: 1, maxUsd: 0.03 });
        const third = await run(store, { per: 1, maxUsd: 0.03 });

        expect([first, second, third].map((report) => report.labelled)).toEqual([2, 1, 0]);
        expect(third).toMatchObject({ stopped: "budget", untouched: 3, failed: [] });
        expect(runCost(store, "claude-haiku-p1").usd).toBeCloseTo(0.03);
    });

    test("kills a call that exceeds the timeout, its children too, and asks once more", async () => {
        const store = seed(1);
        fake("claude", `if (call === 1) { await hang(); } claude(items.map((i) => answer(i)));`);

        const report = await run(store, { timeoutMs: 1_500 });

        expect(report).toMatchObject({ labelled: 1, failed: [] });
        expect(report.lastFailure).toContain("1.5 s");
        expect(batches(store)[0]).toMatchObject({ items: 0, failed: 1 });
        await until(() => alive("pids-1").every((live) => !live));
    });

    test("keeps the answers a call gave before its timeout", async () => {
        const store = seed(2);
        fake("claude", `
            const text = answer("i1");
            const said = { role: "assistant", content: [{ type: "text", text }] };
            console.log(JSON.stringify({ type: "assistant", message: said }));
            if (call === 1) { await hang(); }
            claude(items.map((i) => answer(i)));`);

        const report = await run(store, { timeoutMs: 1_500 });

        expect(report).toMatchObject({ labelled: 2, failed: [] });
        expect(batches(store)[0]).toMatchObject({ items: 1, failed: 1 });
        expect(calls()[1]!.items).toEqual(["i2"]);
        await until(() => alive("pids-1").every((live) => !live));
    });

    test("does not wait for a background process the CLI left behind", async () => {
        const store = seed(1);
        fake("claude", `
            const left = spawn("sleep", ["300"], { stdio: "inherit" });
            writeFileSync(dir + "/pids-1", String(left.pid));
            left.unref();
            claude(items.map((i) => answer(i)));
            process.exit(0);`);

        const report = await run(store);

        expect(report.labelled).toBe(1);
        await until(() => alive("pids-1").every((live) => !live));
    });

    test("resumes without asking for a labelled item again, whatever order it was labelled in", async () => {
        const store = seed(5);
        fake("claude", `claude(items.map((i) => answer(i)));`);

        await run(store, { per: 2, limit: 3 });
        const report = await run(store, { per: 2 });

        expect(report.labelled).toBe(2);
        expect(calls().flatMap((call) => call.items).sort()).toEqual(["i1", "i2", "i3", "i4", "i5"]);
    });

    test("drops answers another process stored while the call was running", async () => {
        const store = seed(3);
        const other = LabelStore.open(root, "lanes");
        fake("claude", `
            writeFileSync(dir + "/asked", "");
            while (!(await Bun.file(dir + "/go").exists())) { await Bun.sleep(10); }
            claude(items.map((i) => answer(i)));`);

        const running = run(store, { per: 3 });
        await until(() => existsSync(join(bin, "asked")));
        other.storeBatch("claude-haiku-p3", [{ item: "i2", fields: { ok: { value: false, confidence: 0.4 } } }], {
            failed: 0,
            ms: 1,
        });
        writeFileSync(join(bin, "go"), "");
        const report = await running;

        expect(report).toMatchObject({ labelled: 2, failed: [] });
        expect(store.predictions("claude-haiku-p3").get("i2")?.fields.ok?.value).toBe(false);
        expect(batches(store).at(-1)).toMatchObject({ items: 2, failed: 0, usd: 0.01 });
    });

    test("tries again when another process stores between the check and the store", async () => {
        const store = seed(2);
        const other = LabelStore.open(root, "lanes");
        fake("claude", `claude(items.map((i) => answer(i)));`);
        const original = store.storeBatch.bind(store);
        let raced = false;
        store.storeBatch = (id, predictions, cost) => {
            if (!raced) {
                raced = true;
                other.storeBatch(id, [{ item: "i1", fields: { ok: { value: false, confidence: 0.4 } } }], {
                    failed: 0,
                    ms: 1,
                });
            }
            return original(id, predictions, cost);
        };

        const report = await run(store, { per: 2 });

        expect(report).toMatchObject({ labelled: 1, failed: [] });
        expect(store.predictions("claude-haiku-p2").get("i1")?.fields.ok?.value).toBe(false);
    });

    test("saves the calls in flight before a store failure surfaces", async () => {
        const store = seed(2);
        fake("claude", `if (items[0] === "i2") { await Bun.sleep(400); } claude(items.map((i) => answer(i)));`);
        const original = store.storeBatch.bind(store);
        store.storeBatch = (id, predictions, cost) => {
            if ((predictions[0] as { item: string }).item === "i1") {
                throw new Error("disk trouble");
            }
            return original(id, predictions, cost);
        };

        await expect(run(store, { per: 1, parallel: 2 })).rejects.toThrow("disk trouble");

        expect([...store.predictions("claude-haiku-p1").keys()]).toEqual(["i2"]);
    });

    test("sends Claude the pictures inside the prompt, without a prompt cache or a tool", async () => {
        const store = seed(2);
        fake("claude", `
            writeFileSync(dir + "/seen.json", JSON.stringify({
                content: JSON.parse(input).message.content,
                cache: process.env.DISABLE_PROMPT_CACHING,
            }));
            claude(items.map((i) => answer(i)));`);

        expect(await run(store, { per: 2 })).toMatchObject({ labelled: 2, failed: [] });

        const { content, cache } = JSON.parse(readFileSync(join(bin, "seen.json"), "utf8"));
        const order: string[] = calls()[0]!.items;
        const sent = content.filter((block: { type: string }) => block.type === "image");
        expect(sent.map((block: { source: unknown }) => block.source)).toEqual(order.map((id) => ({
            type: "base64",
            media_type: "image/png",
            data: readFileSync(join(root, `shots/${id}.png`)).toString("base64"),
        })));
        const first = content.findIndex((block: { type: string }) => block.type === "image");
        expect(content[first - 1].text).toBe('- picture "image", 200x100 pixels:\n');
        expect(cache).toBe("1");
        const { args, prompt } = calls()[0]!;
        expect(args[args.indexOf("--tools") + 1]).toBe("");
        expect(prompt).not.toContain("read tool");
        expect(prompt).not.toContain(root);
    });

    test("has Claude open a picture that is too large to send", async () => {
        const store = seed(1, [OK], [2001, 10]);
        fake("claude", `
            writeFileSync(dir + "/cache", String(process.env.FORCE_PROMPT_CACHING_5M));
            claude(items.map((i) => answer(i)));`);

        expect(await run(store)).toMatchObject({ labelled: 1, failed: [] });

        const { args, prompt } = calls()[0]!;
        expect(args[args.indexOf("--tools") + 1]).toBe("Read");
        expect(args).not.toContain("--input-format");
        expect(prompt).toContain(join(root, "shots/i1.png"));
        expect(readFileSync(join(bin, "cache"), "utf8")).toBe("1");
    });

    test("does not send an item discarded after the plan was made", async () => {
        const store = seed(2);
        fake("claude", `claude(items.map((i) => answer(i)));`);
        const plan = planLabelRun(store, OPTIONS);
        store.append({ type: "discard", item: "i1" });

        const report = await executeLabelRun(store, plan);

        expect(calls().flatMap((call) => call.items)).toEqual(["i2"]);
        expect(report.failed).toEqual([]);
    });
});

describe("planLabelRun", () => {
    test("refuses a resume with another model or per and suggests another run", async () => {
        const store = seed(3);
        fake("claude", `claude(items.map((i) => answer(i)));`);
        await run(store, { run: "mine", per: 2, limit: 1 });

        const message = refusal(() => planLabelRun(store, { ...OPTIONS, run: "mine", model: "sonnet", per: 3 }));

        expect(message).toContain("claude haiku with 2 pictures per prompt");
        expect(message).toContain("claude sonnet with 3 pictures per prompt");
        expect(message).toContain("--run claude-sonnet-p3");
    });

    test("caps the pictures per prompt, defaults to one for shapes, and names the run", () => {
        const store = seed(3, [OK, CAR]);
        fake("claude", "");
        fake("kiro-cli", "");

        expect(refusal(() => planLabelRun(store, { ...OPTIONS, per: 21 }))).toContain("20");
        expect(refusal(() => planLabelRun(store, { ...OPTIONS, runner: "kiro", per: 11 }))).toContain("10");
        expect(refusal(() => planLabelRun(store, { ...OPTIONS, runner: "kiro", maxUsd: 1 }))).toContain("dollars");
        expect(refusal(() => planLabelRun(store, { ...OPTIONS, model: "--help" }))).toContain("model");
        const plan = planLabelRun(store, { ...OPTIONS, model: "Vendor/Haiku[1m]" });
        expect(plan).toMatchObject({ per: 1, run: "claude-vendor-haiku-1m-p1" });
        expect(plan.batches).toHaveLength(3);
    });

    test("keeps the pictures of an item together", () => {
        const { store } = LabelStore.create(root, { ...TASK, images: ["left", "right"] });
        fake("claude", "");
        picture("p.png");
        const side = { path: "p.png", width: 200, height: 100 };
        const images = { left: side, right: side };
        store.addItems(["a", "b", "c"].map((id) => ({ where: id, value: { id, images } })));

        expect(planLabelRun(store, { ...OPTIONS, per: 5 }).batches.map((batch) => batch.length)).toEqual([2, 1]);
        expect(planLabelRun(store, { ...OPTIONS, per: 1 }).batches.map((batch) => batch.length)).toEqual([1, 1, 1]);
    });

    test("selects the blind sample without discarded items", () => {
        const store = seed(4);
        fake("claude", "");

        expect(refusal(() => planLabelRun(store, { ...OPTIONS, sample: true }))).toContain("ac label sample lanes");
        store.append({ type: "sample", items: ["i1", "i2"] });
        store.append({ type: "discard", item: "i1" });

        expect(planLabelRun(store, { ...OPTIONS, sample: true }).batches).toEqual([["i2"]]);
    });

    test("refuses a missing executable before anything is written", () => {
        const store = seed(1);
        process.env.PATH = bin;

        expect(refusal(() => planLabelRun(store, OPTIONS))).toContain("claude");
        expect(store.runs().size).toBe(0);
    });

    test("refuses a picture that is missing or leaves the project through a symlink", () => {
        const store = seed(1);
        fake("claude", "");
        const outside = mkdtempSync(join(tmpdir(), "ac-label-out-"));
        try {
            writeFileSync(join(outside, "x.png"), readFileSync(join(root, "shots", "i1.png")));
            rmSync(join(root, "shots", "i1.png"));
            expect(refusal(() => planLabelRun(store, OPTIONS))).toContain("is missing");
            symlinkSync(join(outside, "x.png"), join(root, "shots", "i1.png"));
            expect(refusal(() => planLabelRun(store, OPTIONS))).toContain("outside the project");
            rmSync(join(root, "shots", "i1.png"));
            writeFileSync(join(root, ".env"), readFileSync(join(outside, "x.png")));
            symlinkSync(join(root, ".env"), join(root, "shots", "i1.png"));
            expect(refusal(() => planLabelRun(store, OPTIONS))).toContain("private files");
        } finally {
            rmSync(outside, { recursive: true, force: true });
        }
    });

    test("warns about a large picture only when the task has shapes", () => {
        fake("claude", "");
        const store = seed(1, [CAR], [1600, 100]);

        expect(planLabelRun(store, OPTIONS).warnings.join()).toContain("1568");
    });
});

describe("prompt and reply", () => {
    test("sends the guide, the sizes and the contract, but neither meta nor the sample", () => {
        const store = seed(2, [OK, CAR]);
        store.append({ type: "sample", items: ["i1"] });
        const items = [...store.items().values()].map((item) => ({ item, paths: { image: `/p/${item.id}.png` } }));

        const { prompt } = prepareCall({ runner: "kiro", model: "auto", executable: "kiro-cli" }, store.task(), items);

        expect(prompt).toContain(TASK.guide);
        expect(prompt).toContain('item "i1"\n- picture "image", 200x100 pixels: "/p/i1.png"');
        expect(prompt).toContain('"box": [<x1>, <y1>, <x2>, <y2>]');
        expect(prompt).not.toContain("SECRET-META");
        expect(prompt).not.toMatch(/sample|blind|[\u2013\u2014]/i);
        expect(parseReply(prompt, store.task(), store.items())).toEqual([]);
    });

    test("starts Claude without the user's memory, settings, plugins or MCP servers", () => {
        const { command } = prepareCall({ runner: "claude", model: "haiku", executable: "claude" }, seed(1).task(), []);

        expect(command).toContain("--safe-mode");
        expect(command).toContain("--strict-mcp-config");
        expect(command).not.toContain("--mcp-config");
        expect(command[command.indexOf("--setting-sources") + 1]).toBe("");
        expect(command[command.indexOf("--tools") + 1]).toBe("");
    });

    test("reads fences, arrays, prose and pretty-printed objects, and skips other items", () => {
        const store = seed(5);
        const line = (item: string, value: unknown = true) => ({ item, fields: { ok: { value, confidence: 0.7 } } });
        const text = [
            'The 5" picture: ' + JSON.stringify(line("i1")) + " done",
            "```json",
            JSON.stringify([line("i2"), line("i3")]),
            "```",
            JSON.stringify(line("i4"), null, 2),
            JSON.stringify(line("elsewhere")),
            '{"item": "i5", "fields": {"ok": {"value": tr',
        ].join("\n");

        const found = parseReply(text, store.task(), store.items());

        expect(found.map((prediction) => prediction.item)).toEqual(["i1", "i2", "i3", "i4"]);
    });

    test("drops an item with two different lines, a missing field, or a wrong value", () => {
        const store = seed(4, [OK, { ...OK, id: "wet", label: "Wet" }]);
        const line = (item: string, ok: unknown, wet?: unknown) => JSON.stringify({
            item,
            fields: {
                ok: { value: ok, confidence: 0.7 },
                ...(wet === undefined ? {} : { wet: { value: wet, confidence: 0.6 } }),
            },
        });
        const text = [
            line("i1", true, true),
            line("i1", false, true),
            line("i2", true),
            line("i3", "yes", true),
            line("i4", null, false),
            line("i4", null, false),
        ].join("\n");

        expect(parseReply(text, store.task(), store.items()).map((prediction) => prediction.item)).toEqual(["i4"]);
    });

    test("turns pixel boxes into fractions, orders corners, and clamps only a small overshoot", () => {
        const store = seed(1, [CAR]);
        const read = (box: unknown) => parseReply(
            JSON.stringify({ item: "i1", fields: { car: { value: [{ label: "car", box }], confidence: 0.7 } } }),
            store.task(),
            store.items(),
        )[0]?.fields.car?.value;

        expect(read([120, 60, 20, 10])).toEqual([{ label: "car", box: [0.1, 0.1, 0.5, 0.5] }]);
        expect(read([-4, 0, 204, 102])).toEqual([{ label: "car", box: [0, 0, 1, 1] }]);
        expect(read([0, 0, 205, 100])).toBeUndefined();
        expect(read([0, 0, 100])).toBeUndefined();
    });

    test("reads lines and polygons as pixel points", () => {
        const store = seed(1, [{ id: "edge", label: "Edge", type: "line", options: ["curb"] }]);
        const text = JSON.stringify({
            item: "i1",
            fields: { edge: { value: [{ label: "curb", points: [[0, 0], [202, 50]] }], confidence: 0.7 } },
        });

        expect(parseReply(text, store.task(), store.items())[0]?.fields.edge?.value).toEqual([
            { label: "curb", points: [[0, 0], [1, 0.5]] },
        ]);
    });
});

describe("ac label run", () => {
    function label(...args: string[]) {
        const result = Bun.spawnSync([process.execPath, INDEX, "label", ...args], { cwd: root, env: process.env });
        return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
    }

    const RUN = ["run", "lanes", "--runner", "claude", "--model", "haiku"];

    test("labels, activates the first run, and exits 1 only when an item failed", () => {
        const store = seed(3);
        fake("claude", `claude(items.filter((i) => i !== "i2" || call > 2).map((i) => answer(i)));`);

        const failed = label(...RUN);
        const rerun = label(...RUN);

        expect(failed.code).toBe(1);
        expect(failed.out).toContain("failed 1: i2");
        expect(failed.out).toContain("2/3 items");
        expect(rerun.code).toBe(0);
        expect(rerun.out).toContain("labelled 1");
        expect(rerun.out).toContain("next: ac label sample lanes");
        expect(store.state().run).toBe("claude-haiku-p5");
    });

    test("leaves a pilot inactive, projects the cost, and hides the answers", () => {
        const store = seed(10);
        store.append({ type: "sample", items: ["i1", "i2"] });
        fake("claude", `claude(items.map((i) => answer(i)));`);

        const pilot = label(...RUN, "--sample");

        expect(pilot.code).toBe(0);
        expect(store.state().run).toBeNull();
        expect(pilot.out).toContain("ac label activate lanes claude-haiku-p5");
        expect(pilot.out).toMatch(/remaining 8 items.*\$0\.04/);
        expect(pilot.out).not.toContain("0.9");
        expect(pilot.out).not.toContain("true");
    });

    test("prints the first prompt on a dry run and writes nothing", () => {
        const store = seed(3);
        fake("claude", `claude([]);`);

        const dry = label(...RUN, "--dry-run");

        expect(dry.code).toBe(0);
        expect(dry.out).toContain("claude -p --model haiku");
        expect(dry.out).toContain(TASK.guide);
        expect(calls()).toEqual([]);
        expect(store.events()).toEqual([]);
    });

    test("stores what is complete on SIGTERM, kills the children, and resumes after a kill", async () => {
        const store = seed(3);
        fake("claude", `if (call === 2) { await hang(); } claude(items.map((i) => answer(i)));`);
        const args = [...RUN, "--per", "1", "--parallel", "1"];
        const child = Bun.spawn([process.execPath, INDEX, "label", ...args], {
            cwd: root,
            env: process.env,
            stdout: "pipe",
        });
        await until(() => existsSync(join(bin, "pids-2")));

        child.kill("SIGTERM");

        expect(await child.exited).toBe(143);
        await until(() => alive("pids-2").every((live) => !live));
        expect(store.predictions("claude-haiku-p1").size).toBe(1);
        expect(store.state().run).toBeNull();

        const rerun = label(...args);
        expect(rerun.code).toBe(0);
        expect(store.predictions("claude-haiku-p1").size).toBe(3);
        expect(store.state().run).toBe("claude-haiku-p1");
        const completed = calls().filter((call) => call.call !== 2).flatMap((call) => call.items);
        expect(completed.sort()).toEqual(["i1", "i2", "i3"]);
    });

    test("leaves no process behind when a second signal forces the exit", async () => {
        seed(1);
        fake("claude", `process.on("SIGTERM", () => writeFileSync(dir + "/asked-to-end", "")); await hang();`);
        const child = Bun.spawn([process.execPath, INDEX, "label", ...RUN], {
            cwd: root,
            env: process.env,
            stdout: "ignore",
        });
        await until(() => existsSync(join(bin, "pids-1")));

        child.kill("SIGINT");
        await until(() => existsSync(join(bin, "asked-to-end")));
        child.kill("SIGINT");

        expect(await child.exited).toBe(130);
        await until(() => alive("pids-1").every((live) => !live));
    });

    test("refuses a second process on a run that is being labelled, and goes on after a crash", async () => {
        const store = seed(6);
        fake("claude", `
            writeFileSync(dir + "/asked", "");
            while (!(await Bun.file(dir + "/go").exists())) { await Bun.sleep(10); }
            claude(items.map((i) => answer(i)));`);
        const args = [...RUN, "--per", "2"];
        const first = Bun.spawn([process.execPath, INDEX, "label", ...args], {
            cwd: root,
            env: process.env,
            stdout: "ignore",
        });
        await until(() => existsSync(join(bin, "asked")));

        const second = label(...args);
        writeFileSync(join(bin, "go"), "");

        expect(second.code).toBe(1);
        expect(second.err).toContain(`run "claude-haiku-p2" is being labelled by process ${first.pid}`);
        expect(await first.exited).toBe(0);
        expect(calls().flatMap((call) => call.items).sort()).toEqual(["i1", "i2", "i3", "i4", "i5", "i6"]);

        const claim = join(store.dir, "predictions", "claude-haiku-p2.pid");
        expect(existsSync(claim)).toBe(false);
        // The process above has ended, so its pid stands for one that crashed.
        writeFileSync(claim, String(first.pid));
        store.addItems([{ where: "i7", value: { ...store.items().get("i1")!, id: "i7" } }]);
        expect(label(...args).out).toContain("labelled 1");
    });

    test("keeps the budget and the limits of a call in the command it suggests", () => {
        seed(4);
        fake("claude", `claude(items.map((i) => answer(i)));`);
        const args = [...RUN, "--per", "1", "--parallel", "1", "--timeout", "30", "--max-usd", "0.02"];

        const stopped = label(...args);

        expect(stopped.out).toContain("stopped: the run has reached --max-usd 0.02");
        expect(stopped.out).toContain("next: raise --max-usd to go on: ac label run lanes --runner claude "
            + "--model haiku --per 1 --parallel 1 --timeout 30 --max-usd 0.02\n");
    });

    test("suggests the fullest run, not the oldest pilot", () => {
        const store = seed(4);
        store.append({ type: "sample", items: ["i1"] });
        fake("claude", `claude(items.map((i) => answer(i)));`);
        label(...RUN, "--sample");

        label("run", "lanes", "--runner", "claude", "--model", "sonnet", "--limit", "3");

        expect(label("status", "lanes").out).toContain("next: ac label activate lanes claude-sonnet-p5");
    });

    test("activates the first full run after pilots, and never replaces an active one", () => {
        const store = seed(4);
        store.append({ type: "sample", items: ["i1"] });
        fake("claude", `claude(items.map((i) => answer(i)));`);
        label(...RUN, "--sample");

        const full = label("run", "lanes", "--model", "sonnet");

        expect(full.out).toContain("active run: claude-sonnet-p5 (the task's first full run)");
        expect(store.state().run).toBe("claude-sonnet-p5");

        store.append({ type: "activate", run: "claude-haiku-p5" });
        const other = label("run", "lanes", "--model", "opus");
        expect(other.out).toContain("not active; `ac label activate lanes claude-opus-p5` makes it active");
        expect(store.state().run).toBe("claude-haiku-p5");
    });

    test("names ten failed items, counts the rest and says how to take one out", () => {
        seed(14);
        fake("claude", `claude(items.filter((i) => ["i1", "i2"].includes(i)).map((i) => answer(i)));`);

        const { out } = label(...RUN, "--per", "14");

        expect(out).toMatch(/failed 12: (i\d+, ){9}i\d+ and 2 more\n/);
        expect(out).toContain("`ac label discard lanes <id>`");
    });
});
