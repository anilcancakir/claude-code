import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LabelError } from "./label-model.ts";
import { readLabelServerInfo, startLabelServer } from "./label-server.ts";
import type { RunningLabelServer } from "./label-server.ts";
import { LabelStore } from "./label-store.ts";

const INDEX = join(dirname(fileURLToPath(import.meta.url)), "index.ts");

// The CLI tests start a process each, and a watch is read line by line.
setDefaultTimeout(60_000);

/** Values no other part of a response could produce, so finding one in raw text means a leak. */
const SECRET = {
    count: 4242.5,
    confidence: 0.987654,
    box: 0.135791,
};

const TASK = {
    version: 1,
    id: "lanes",
    title: "Lanes",
    lang: "en",
    guide: "Guide",
    fields: [
        { id: "count", label: "Count", type: "number" },
        { id: "car", label: "Car", type: "box", options: ["car"] },
    ],
};

const BOX = [{ label: "car", box: [0.2, 0.2, 0.3, 0.3] }];

const roots: string[] = [];
const servers: RunningLabelServer[] = [];
const children: Array<ReturnType<typeof Bun.spawn>> = [];
const pids: number[] = [];

afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
    for (const child of children.splice(0)) {
        child.kill();
        await child.exited;
    }
    for (const pid of pids.splice(0)) {
        process.kill(pid, "SIGTERM");
    }
    for (const root of roots.splice(0)) {
        rmSync(root, { force: true, recursive: true });
    }
});

function emptyRoot(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ac-label-server-")));
    roots.push(root);
    return root;
}

function file(root: string, path: string, content = "picture"): void {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
}

function item(root: string, id: string, path = `shots/${id}.png`) {
    file(root, path, `bytes of ${id}`);
    return { where: id, value: { id, images: { image: { path, width: 200, height: 100 } }, meta: { source: id } } };
}

function predicted(id: string, count: number, confidence: number, box: number) {
    return {
        where: id,
        value: {
            item: id,
            fields: {
                count: { value: count, confidence },
                car: { value: [{ label: "car", box: [box, 0.1, 0.5, 0.5] }], confidence },
            },
        },
    };
}

/**
 * Items `a`, `b`, `c` under run r1: `a` is a pending blind sample item the model is sure about, `b` is doubtful,
 * `c` is sure and therefore accepted.
 */
function freshRoot(): string {
    const root = emptyRoot();
    const { store } = LabelStore.create(root, TASK);
    store.addItems([item(root, "a"), item(root, "b"), item(root, "c")]);
    store.importPredictions({ run: "r1" }, [
        predicted("a", SECRET.count, SECRET.confidence, SECRET.box),
        predicted("b", 2, 0.41, 0.2),
        predicted("c", 7, 0.99, 0.2),
    ]);
    store.append({ type: "activate", run: "r1" });
    store.append({ type: "sample", items: ["a"] });
    return root;
}

async function serve(root: string): Promise<RunningLabelServer> {
    const server = await startLabelServer({ root, port: 0 });
    servers.push(server);
    return server;
}

function post(server: RunningLabelServer, path: string, body: unknown): Promise<Response> {
    return fetch(new URL(path, server.url), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
}

async function get(server: RunningLabelServer, path: string): Promise<any> {
    return (await fetch(new URL(path, server.url))).json();
}

function answer(
    server: RunningLabelServer,
    id: string,
    values: unknown,
    blind: boolean,
    seen?: Record<string, number>,
): Promise<Response> {
    return post(server, "/api/answer", { task: "lanes", id, values, blind, seen });
}

/** Sends `path` verbatim with a chosen Host; fetch would normalise dot segments and force its own Host. */
function raw(server: RunningLabelServer, path: string, host = `127.0.0.1:${server.port}`): Promise<number> {
    return new Promise((done, reject) => {
        const outgoing = httpRequest({ host: "127.0.0.1", port: server.port, path, headers: { Host: host } }, (res) => {
            res.resume();
            res.on("end", () => done(res.statusCode ?? 0));
        });
        outgoing.on("error", reject);
        outgoing.end();
    });
}

function answers(root: string) {
    return LabelStore.open(root, "lanes").events().filter((event) => event.type === "answer");
}

async function ids(server: RunningLabelServer, filter: string): Promise<string[]> {
    const list = await get(server, `/api/queue?task=lanes&filter=${filter}`);
    return list.items.map((entry: { id: string }) => entry.id);
}

describe("label server", () => {
    test("refuses a project without a task and leaves server.json only while it runs", async () => {
        await expect(startLabelServer({ root: emptyRoot(), port: 0 })).rejects.toThrow(LabelError);
        await expect(startLabelServer({ root: emptyRoot(), port: 0 })).rejects.toThrow("ac label init");

        const root = freshRoot();
        const server = await startLabelServer({ root, port: 0 });
        expect(readLabelServerInfo(root)).toMatchObject({ pid: process.pid, port: server.port, url: server.url, root });
        await server.close();
        expect(existsSync(join(root, ".ac", "label", "server.json"))).toBe(false);
        expect(readLabelServerInfo(root)).toBeUndefined();
    });

    test("answers only its own Host and sends no-store and nosniff", async () => {
        const server = await serve(freshRoot());

        expect(await raw(server, "/api/tasks", `evil.example:${server.port}`)).toBe(403);
        expect(await raw(server, "/api/tasks", `localhost:${server.port}`)).toBe(200);
        const response = await fetch(new URL("/api/tasks", server.url));
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    });

    test("cannot be framed, and takes a POST only from its own origin", async () => {
        const root = freshRoot();
        const server = await serve(root);
        const from = async (origin: string): Promise<number> => (await fetch(new URL("/api/discard", server.url), {
            method: "POST",
            headers: { "Content-Type": "application/json", "Origin": origin },
            body: JSON.stringify({ task: "lanes", id: "b" }),
        })).status;

        for (const path of ["/", "/api/tasks", "/files/shots/a.png", "/api/nothing"]) {
            const response = await fetch(new URL(path, server.url));
            expect(response.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
        }
        for (const origin of [
            "https://evil.example",
            "null",
            `http://127.0.0.1:${server.port + 1}`,
            `https://127.0.0.1:${server.port}`,
        ]) {
            expect([origin, await from(origin)]).toEqual([origin, 403]);
        }
        expect(LabelStore.open(root, "lanes").itemState("b").discarded).toBe(false);
        expect(await from(`http://127.0.0.1:${server.port}`)).toBe(200);
        expect((await post(server, "/api/restore", { task: "lanes", id: "b" })).status).toBe(200);
    });

    test("lists the tasks, one created while it runs included", async () => {
        const root = freshRoot();
        const server = await serve(root);
        const before = await get(server, "/api/tasks");
        expect(before).toEqual({
            root: basename(root),
            tasks: [{
                id: "lanes",
                title: "Lanes",
                lang: "en",
                items: 3,
                queue: 2,
                settled: 1,
                discarded: 0,
                sample: { answered: 0, pending: 1 },
                run: "r1",
            }],
        });

        LabelStore.create(root, { ...TASK, id: "signs", title: "Signs" });

        const after = await get(server, "/api/tasks");
        expect(after.tasks.map((task: { id: string }) => task.id)).toEqual(["lanes", "signs"]);
        expect((await get(server, "/api/task?task=signs")).counts.items).toBe(0);
    });

    test("keeps a pending blind sample item out of every response", async () => {
        const server = await serve(freshRoot());
        const bodies: string[] = [];
        const read = async (request: Promise<Response>): Promise<any> => {
            const text = await (await request).text();
            bodies.push(text);
            return JSON.parse(text);
        };
        const at = (path: string) => read(fetch(new URL(path, server.url)));

        await at("/api/tasks");
        const task = await at("/api/task?task=lanes");
        const lists: Record<string, any> = {};
        for (const filter of ["queue", "auto", "done", "differs", "discarded"]) {
            lists[filter] = await at(`/api/queue?task=lanes&filter=${filter}`);
        }
        const shown = await at("/api/item?task=lanes&id=a");
        const discarded = await read(post(server, "/api/discard", { task: "lanes", id: "a", note: "n" }));
        const gone = await at("/api/queue?task=lanes&filter=discarded");
        const restored = await read(post(server, "/api/restore", { task: "lanes", id: "a" }));
        await read(post(server, "/api/send", { task: "lanes" }));
        await read(answer(server, "a", { count: 1 }, true));

        expect(task.counts).toEqual({
            queue: 2,
            auto: 1,
            done: 0,
            differs: null,
            discarded: 0,
            settled: 1,
            items: 3,
        });
        expect(lists.queue.items).toContainEqual({ id: "a", blind: true, state: "open" });
        expect(lists.queue.items).toContainEqual({ id: "b", blind: false, state: "open" });
        expect(lists.auto.items).toEqual([{ id: "c", blind: false, state: "settled" }]);
        expect(lists.done.items).toEqual([]);
        expect(lists.differs).toMatchObject({ items: [], withheld: "sample-pending" });
        expect(lists.queue.withheld).toBeUndefined();
        expect(shown).toMatchObject({
            id: "a",
            blind: true,
            settled: false,
            run: null,
            meta: { source: "a" },
            fields: { count: { status: "blind" }, car: { status: "blind" } },
        });
        expect(Object.keys(shown.fields.count)).toEqual(["status"]);
        expect(shown.images.image).toEqual({ path: "shots/a.png", width: 200, height: 100, url: "/files/shots/a.png" });
        expect(discarded.item).toMatchObject({ blind: true, discarded: true, run: null });
        expect(gone.items).toEqual([{ id: "a", blind: true, state: "discarded" }]);
        expect(restored.item).toMatchObject({ blind: true, discarded: false });
        for (const body of bodies) {
            expect(body).not.toContain(String(SECRET.count));
            expect(body).not.toContain(String(SECRET.confidence));
            expect(body).not.toContain(String(SECRET.box));
        }
    });

    test("stores nothing for a blind answer to an item outside the sample or a partial blind answer", async () => {
        const root = freshRoot();
        const server = await serve(root);

        const unseen = await answer(server, "b", { count: 3, car: BOX }, true);
        const partial = await answer(server, "a", { count: 3 }, true);
        const unsure = await post(server, "/api/answer", { task: "lanes", id: "a", values: { count: 3 } });

        expect([unseen.status, partial.status, unsure.status]).toEqual([409, 400, 400]);
        expect((await unseen.json() as { error: string }).error).toContain("reload the item");
        expect((await partial.json() as { error: string }).error).toContain("missing: car");
        expect(answers(root)).toEqual([]);
    });

    test("takes an item answered with the suggestion in view out of the sample first", async () => {
        const root = freshRoot();
        const server = await serve(root);
        const store = LabelStore.open(root, "lanes");
        const before = store.lastSeq();

        const invalid = await answer(server, "a", { count: "many" }, false);
        expect(invalid.status).toBe(400);
        expect(store.lastSeq()).toBe(before);
        expect(store.itemState("a").sample).toBe("pending");

        const stored = await answer(server, "a", { count: 3 }, false);
        expect(stored.status).toBe(200);
        expect(store.events(before)).toMatchObject([
            { type: "unsample", items: ["a"] },
            { type: "answer", item: "a", mode: "review", values: { count: 3 } },
        ]);
        expect(store.itemState("a")).toMatchObject({ sample: null, blind: {} });
    });

    test("refuses an answer to a field that was answered since the page read it", async () => {
        const root = freshRoot();
        const server = await serve(root);
        const count = async () => (await get(server, "/api/item?task=lanes&id=b")).fields.count;

        expect((await answer(server, "b", { count: 2 }, false)).status).toBe(200);
        const first = (await count()).seq;
        expect(first).toBe(LabelStore.open(root, "lanes").lastSeq());

        // A page opened before that answer saw none for the field, and a stale seq is no better.
        const late = await answer(server, "b", { count: 9 }, false);
        expect(late.status).toBe(409);
        expect((await late.json() as { error: string }).error).toContain("count");
        expect((await answer(server, "b", { count: 9, car: BOX }, false, { count: first - 1 })).status).toBe(409);
        expect((await count()).value).toBe(2);

        // The page that saw it corrects it, and a field nobody touched is free.
        expect((await answer(server, "b", { count: 4 }, false, { count: first })).status).toBe(200);
        expect((await answer(server, "b", { car: BOX }, false)).status).toBe(200);
        expect(await count()).toMatchObject({ value: 4, seq: first + 1 });
        for (const seen of [[], { count: "4" }]) {
            const body = { task: "lanes", id: "b", values: { count: 5 }, blind: false, seen };
            expect((await post(server, "/api/answer", body)).status).toBe(400);
        }
    });

    test("takes an item shown with the suggestion out of the sample even when its answer is stale", async () => {
        const root = freshRoot();
        const server = await serve(root);
        const store = LabelStore.open(root, "lanes");
        await answer(server, "b", { count: 2 }, false);
        store.append({ type: "sample", items: ["b"] });

        expect((await answer(server, "b", { count: 9 }, false)).status).toBe(409);

        expect(store.itemState("b")).toMatchObject({ sample: null, fields: { count: { value: 2 } } });
    });

    test("records blind and review answers and shows where the model differed", async () => {
        const root = freshRoot();
        const server = await serve(root);
        const before = await get(server, "/api/task?task=lanes");

        const blind = await (await answer(server, "a", { count: 3, car: BOX }, true)).json() as any;
        const review = await (await answer(server, "c", { count: 7 }, false)).json() as any;

        expect(answers(root)).toMatchObject([
            { item: "a", by: "user", mode: "blind", run: "r1" },
            { item: "c", by: "user", mode: "review", run: "r1", values: { count: 7 } },
        ]);
        expect(blind.item).toMatchObject({ blind: false, run: "r1", settled: true });
        expect(blind.item.fields.count).toEqual({
            status: "human",
            value: 3,
            mode: "blind",
            seq: 4,
            differs: { blind: 3, model: SECRET.count },
        });
        expect(blind.item.fields.car.differs.model[0].box[0]).toBe(SECRET.box);
        expect(review.item.fields.car).toMatchObject({ status: "auto", confidence: 0.99 });
        expect(review.item.fields.count).toEqual({ status: "human", value: 7, mode: "review", seq: 5 });
        expect(review.counts).toMatchObject({ queue: 1, done: 2, differs: 1, settled: 2 });
        expect((await get(server, "/api/task?task=lanes")).rev).toBe(review.rev);
        // While a sample item waits, a rising count would tell the user how the last blind answer compared.
        const open = LabelStore.open(root, "lanes");
        open.addItems([item(root, "d")]);
        open.append({ type: "sample", items: ["d"] });
        expect((await get(server, "/api/task?task=lanes")).counts.differs).toBeNull();
        expect(await ids(server, "differs")).toEqual([]);
        expect((await get(server, "/api/item?task=lanes&id=a")).fields.count.differs).toBeUndefined();
        open.append({ type: "discard", item: "d" });
        expect((await get(server, "/api/task?task=lanes")).counts.differs).toBe(1);
        expect(await ids(server, "done")).toEqual(["c", "a"]);
        expect(await ids(server, "differs")).toEqual(["a"]);
        expect(await ids(server, "queue")).toEqual(["b"]);
        expect(review.rev).not.toBe(before.rev);
        expect(review.item.rev).toBe(review.rev);
    });

    test("interleaves its answers with those of another store", async () => {
        const root = freshRoot();
        const server = await serve(root);
        const other = LabelStore.open(root, "lanes");

        await answer(server, "b", { count: 2 }, false);
        other.append({ type: "answer", item: "c", by: "agent", mode: "review", values: { count: 8 } });
        const last = await (await answer(server, "b", { car: BOX }, false)).json() as any;

        expect(answers(root).map((event) => event.seq)).toEqual([4, 5, 6]);
        expect(last.counts.done).toBe(2);
        expect((await get(server, "/api/item?task=lanes&id=c")).fields.count.value).toBe(8);
    });

    test("refuses a bad request with a status and an error", async () => {
        const server = await serve(freshRoot());
        const status = async (path: string): Promise<number> => (await fetch(new URL(path, server.url))).status;

        expect(await status("/api/queue?task=lanes&filter=all")).toBe(400);
        expect(await status("/api/queue?task=lanes&filter=constructor")).toBe(400);
        expect(await status("/api/task?task=nope")).toBe(400);
        expect(await status("/api/task?task=..%2F..")).toBe(400);
        expect(await status("/api/item?task=lanes&id=nope")).toBe(400);
        expect(await status("/api/nothing")).toBe(404);
        expect(await status("/api/answer")).toBe(405);
        const plain = await fetch(new URL("/api/send", server.url), { method: "POST", body: "{}" });
        expect(plain.status).toBe(415);
        const large = await post(server, "/api/send", { task: "lanes", pad: "x".repeat(1024 * 1024) });
        expect(large.status).toBe(413);
        expect((await answer(server, "b", { count: "many" }, false)).status).toBe(400);
        expect((await answer(server, "b", null, false)).status).toBe(400);
    });

    test("serves the pictures of items and no other file", async () => {
        const root = freshRoot();
        const outside = emptyRoot();
        file(root, "notes.txt", "private");
        file(outside, "secret.png", "outside");
        const store = LabelStore.open(root, "lanes");
        store.addItems([item(root, "d", "shots/d e.png")]);
        symlinkSync(join(outside, "secret.png"), join(root, "shots", "link.png"));
        store.addItems([{
            where: "e",
            value: { id: "e", images: { image: { path: "shots/link.png", width: 1, height: 1 } } },
        }]);
        const server = await serve(root);

        const url = (await get(server, "/api/item?task=lanes&id=d")).images.image.url;
        expect(url).toBe("/files/shots/d%20e.png");
        const picture = await fetch(new URL(url, server.url));
        expect(picture.status).toBe(200);
        expect(picture.headers.get("content-type")).toBe("image/png");
        expect(await picture.text()).toBe("bytes of d");
        expect((await fetch(new URL(url, server.url), { method: "HEAD" })).status).toBe(200);
        expect((await fetch(new URL(url, server.url), { method: "POST" })).status).toBe(405);

        for (const path of [
            "/files/.ac/label/lanes/task.json",
            "/files/notes.txt",
            "/files/%2e%2e/notes.txt",
            "/files/shots/%2e%2e/notes.txt",
            "/files/shots/%2e%2e/shots/a.png",
            "/files/shots%2Fa.png",
            "/files/shots/link.png",
            "/files/%zz",
        ]) {
            expect([path, await raw(server, path)]).toEqual([path, 404]);
        }
    });
});

/** Runs `ac label` from source in `root` to its end. */
function label(root: string, ...args: string[]) {
    const result = Bun.spawnSync([process.execPath, INDEX, "label", ...args], { cwd: root });
    return {
        code: result.exitCode,
        out: result.stdout.toString(),
        err: result.stderr.toString(),
    };
}

/** Starts `ac label watch` and hands out its output one line at a time. */
function watch(root: string, ...args: string[]) {
    const child = Bun.spawn([process.execPath, INDEX, "label", "watch", "--interval", "20", ...args], {
        cwd: root,
        stdout: "pipe",
    });
    children.push(child);
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    const line = async (): Promise<string> => {
        while (!buffered.includes("\n")) {
            const { value, done } = await reader.read();
            if (done) {
                throw new Error(`watch ended after ${JSON.stringify(buffered)}`);
            }
            buffered += decoder.decode(value, { stream: true });
        }
        const end = buffered.indexOf("\n");
        const first = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        return first;
    };
    return { child, line };
}

describe("ac label serve", () => {
    test("starts in the background, then reports the running server", () => {
        const root = freshRoot();

        const started = label(root, "serve", "--detach", "--port", "0");
        const pid = Number(/pid=(\d+)/.exec(started.out)?.[1]);
        if (pid > 0) {
            pids.push(pid);
        }
        const again = label(root, "serve");

        expect(started.err).toBe("");
        expect(started.out).toMatch(/^SERVE url=http:\/\/127\.0\.0\.1:\d+\/ pid=\d+ root=/);
        expect(started.out).toContain(`root=${root}\n`);
        expect(again.out).toBe(`ALREADY url=${readLabelServerInfo(root)?.url} pid=${pid}\n`);
    });

    test("fails at once on a project without a task, detached too", () => {
        const refused = label(emptyRoot(), "serve", "--detach");

        expect(refused.code).toBe(1);
        expect(refused.err).toContain("ac label init");
    });

    test("is suggested by status while the queue is not empty", () => {
        const root = freshRoot();

        expect(label(root, "status", "lanes").out).toContain("next: ac label serve --open, or ac label answer lanes ");
    });
});

describe("ac label watch", () => {
    test("prints sends and emptied queues, never a picture", async () => {
        const root = freshRoot();
        const store = LabelStore.open(root, "lanes");
        const { line } = watch(root);
        expect(await line()).toBe(`WATCH label=${join(root, ".ac", "label")} url=none`);

        store.append({ type: "answer", item: "a", by: "user", mode: "blind", values: { count: 1, car: [] } });
        store.append({ type: "discard", item: "b" });
        expect(await line()).toBe("DONE lanes: queue empty, answered 1 since the watch started");
        store.append({ type: "send" });
        expect(await line()).toBe("SENT lanes: answered 1, left 0");

        // The send proves the watch has seen the queue fill again before it is emptied.
        store.addItems([item(root, "d")]);
        store.append({ type: "send" });
        expect(await line()).toBe("SENT lanes: answered 0, left 1");
        store.append({ type: "answer", item: "d", by: "user", mode: "review", values: { count: 1, car: [] } });
        expect(await line()).toBe("DONE lanes: queue empty, answered 2 since the watch started");

        const later = LabelStore.create(root, { ...TASK, id: "signs" }).store;
        later.addItems([item(root, "s")]);
        later.append({ type: "sample", items: ["s"] });
        later.append({ type: "send" });
        expect(await line()).toBe("SENT signs: answered 0, left 1");

        const log = readFileSync(store.eventsPath, "utf8").split("\n");
        writeFileSync(store.eventsPath, `${log.slice(0, 3).join("\n")}\n`);
        expect(await line()).toStartWith("RESET lanes ");
        store.append({ type: "send" });
        expect(await line()).toStartWith("SENT lanes: answered ");
    });

    test("exits after the first send with --until-send, and fails for an unknown task", async () => {
        const root = freshRoot();
        const server = await serve(root);
        const { child, line } = watch(root, "lanes", "--until-send");
        expect(await line()).toEndWith(` url=${server.url}`);

        await answer(server, "b", { count: 2 }, false);
        await post(server, "/api/send", { task: "lanes" });

        expect(await line()).toBe("SENT lanes: answered 1, left 2");
        expect(await child.exited).toBe(0);
        const unknown = label(root, "watch", "nope");
        expect(unknown.code).toBe(1);
        expect(unknown.out).toBe("");
    });
});
