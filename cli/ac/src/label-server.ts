/**
 * The local HTTP API the labelling page talks to. Everything a response says about a pending blind sample
 * item comes from the item itself or from the user, never from a run: seeing the suggestion would turn the
 * accuracy measured on the sample into a measure of agreement.
 */

import { readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, join, resolve } from "node:path";
import { isAlive, isErrno, unlinkIfPresent } from "./hub-files.ts";
import {
    allow,
    assertLocalHost,
    assertOwnOrigin,
    bind,
    fail,
    HOST,
    HttpError,
    readJson,
    sendJson,
    serveFile,
} from "./hub-http.ts";
import { LabelError, parseEvent, parseLabelId } from "./label-model.ts";
import type { FieldState, FieldValue, Item, ItemState, Picture, Prediction, TaskState } from "./label-model.ts";
import { buildQueue, differs } from "./label-score.ts";
import { LabelStore } from "./label-store.ts";
import type { AppendInput } from "./label-store.ts";
import { LABEL_UI_ASSETS } from "./label-ui.ts";

/** The `.ac/label/server.json` document a running server leaves for the CLI to find it by. */
export interface LabelServerInfo {
    pid: number;
    port: number;
    url: string;
    root: string;
    startedAt: string;
}

export interface RunningLabelServer {
    readonly url: string;
    readonly port: number;
    /** Stops listening, drops open connections and removes `server.json`. */
    close(): Promise<void>;
}

/** Room for the polygons of one answer. */
const MAX_BODY_BYTES = 1024 * 1024;

interface ServerContext {
    root: string;
    realRoot: string;
    port: number;
    /** Kept per task id, because a store catches up by reading only what was added. */
    stores: Map<string, LabelStore>;
}

interface Snapshot {
    store: LabelStore;
    state: TaskState;
}

const FILTERS = {
    queue: ({ state }: Snapshot) => buildQueue(state, state.task.id).map((entry) => state.items.get(entry.id)!),
    auto: ({ state }: Snapshot) => [...state.items.values()].filter((item) =>
        item.settled && Object.values(item.fields).some((field) => field.status === "auto")),
    done: ({ state }: Snapshot) => [...state.items.values()]
        .filter((item) => !item.discarded && item.sample !== "pending" && lastAnswer(item) > 0)
        .sort((a, b) => lastAnswer(b) - lastAnswer(a)),
    differs: ({ store, state }: Snapshot) => {
        const predictions = activePredictions(store, state);
        return [...state.items.values()].filter((item) => !item.discarded && item.sample === "answered"
            && differs(state, item.id, store.items(), predictions).length > 0);
    },
    discarded: ({ state }: Snapshot) => [...state.items.values()].filter((item) => item.discarded),
} satisfies Record<string, (snapshot: Snapshot) => ItemState[]>;

type Filter = keyof typeof FILTERS;

/**
 * Starts serving the label tasks of `root` on 127.0.0.1. port undefined: first free of 8766..8799; 0: ephemeral
 * (tests); a number: that port or HubError "port N is in use". Writes `.ac/label/server.json` on listen, removes it
 * on close. Throws LabelError when the project has no label task.
 */
export async function startLabelServer(opts: { root: string; port?: number }): Promise<RunningLabelServer> {
    // 1. Refuse a project without a task before taking a port.
    const root = resolve(opts.root);
    assertLabelTasks(root);
    const context: ServerContext = {
        root,
        realRoot: realpathSync(root),
        port: 0,
        stores: new Map(),
    };
    const server = createServer((request, response) => {
        handle(context, request, response).catch((error: unknown) => fail(response, error));
    });

    // 2. Bind, walking the default range when no port was asked for.
    context.port = await bind(server, opts.port, "label");
    const url = `http://${HOST}:${context.port}/`;

    // 3. Leave server.json so the CLI finds this server.
    const infoPath = serverInfoPath(root);
    const info: LabelServerInfo = {
        pid: process.pid,
        port: context.port,
        url,
        root,
        startedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    };
    writeFileSync(infoPath, JSON.stringify(info, null, 2) + "\n", "utf8");

    return {
        url,
        port: context.port,
        close: async () => {
            unlinkIfPresent(infoPath);
            await new Promise<void>((done, reject) => {
                server.close((error) => (error === undefined ? done() : reject(error)));
                server.closeAllConnections();
            });
        },
    };
}

/** Throws LabelError naming `ac label init` when the project has no label task. */
export function assertLabelTasks(root: string): void {
    if (LabelStore.list(root).length === 0) {
        throw new LabelError(`no label task in ${root}; create one with \`ac label init <task> --from <task.json>\``);
    }
}

/** The live server for `root` from server.json, or undefined when the file is missing or its pid is dead. */
export function readLabelServerInfo(root: string): LabelServerInfo | undefined {
    let raw: string;
    try {
        raw = readFileSync(serverInfoPath(resolve(root)), "utf8");
    } catch (error) {
        if (isErrno(error, "ENOENT")) {
            return undefined;
        }
        throw error;
    }
    const info = JSON.parse(raw) as LabelServerInfo;
    return isAlive(info.pid) ? info : undefined;
}

/** Changes whenever task.json, items.jsonl, events.jsonl or a predictions file of the task changes. */
export function labelRevision(store: LabelStore): string {
    const runs = join(store.dir, "predictions");
    let names: string[];
    try {
        names = readdirSync(runs);
    } catch (error) {
        if (!isErrno(error, "ENOENT")) {
            throw error;
        }
        names = [];
    }
    const predictions = names.filter((name) => name.endsWith(".jsonl")).sort().map((name) => join(runs, name));
    return [store.taskPath, store.itemsPath, store.eventsPath, ...predictions]
        .map((path) => {
            const stats = statSync(path, { throwIfNoEntry: false });
            return stats === undefined ? "0" : `${Math.trunc(stats.mtimeMs).toString(36)}.${stats.size.toString(36)}`;
        })
        .join("-");
}

function serverInfoPath(root: string): string {
    return join(root, ".ac", "label", "server.json");
}

async function handle(context: ServerContext, request: IncomingMessage, response: ServerResponse): Promise<void> {
    // 1. Every response, error or not, stays out of caches and keeps its declared type.
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    // Framed by another page, one click there could store an answer here. The review hub frames its own files.
    response.setHeader("Content-Security-Policy", "frame-ancestors 'none'");

    // 2. Refuse a foreign Host or Origin before anything is read or served.
    assertLocalHost(request, context.port, "label");
    if (request.method === "POST") {
        assertOwnOrigin(request, "label");
    }

    // 3. Route on the raw path: URL parsing would fold `%2e%2e` segments before the file guard sees them.
    const [path = "/", ...rest] = (request.url ?? "/").split("?");
    const query = new URLSearchParams(rest.join("?"));
    const method = request.method ?? "GET";
    const asset = LABEL_UI_ASSETS.get(path);
    if (asset !== undefined) {
        allow(method, ["GET"]);
        response.writeHead(200, { "Content-Type": asset.type });
        response.end(asset.body);
        return;
    }
    if (path.startsWith("/files/")) {
        allow(method, ["GET", "HEAD"]);
        servePicture(context, path.slice("/files/".length), request, response);
        return;
    }
    switch (path) {
        case "/api/tasks":
            allow(method, ["GET"]);
            sendJson(response, 200, taskList(context));
            return;
        case "/api/task":
            allow(method, ["GET"]);
            sendJson(response, 200, taskSummary(storeFor(context, query.get("task"))));
            return;
        case "/api/queue":
            allow(method, ["GET"]);
            sendJson(response, 200, queueList(storeFor(context, query.get("task")), query.get("filter") ?? "queue"));
            return;
        case "/api/item": {
            allow(method, ["GET"]);
            const store = storeFor(context, query.get("task"));
            const id = parseLabelId(query.get("id"), "id");
            const rev = labelRevision(store);
            sendJson(response, 200, { ...itemView(store, store.state(), id), rev });
            return;
        }
        case "/api/answer":
        case "/api/discard":
        case "/api/restore": {
            allow(method, ["POST"]);
            const body = object(await readJson(request, MAX_BODY_BYTES), "request body");
            const store = storeFor(context, body.task);
            const id = parseLabelId(body.id, "id");
            if (path === "/api/answer") {
                saveAnswer(store, id, body);
            } else if (path === "/api/discard") {
                store.append({ type: "discard", item: id, note: body.note as string | undefined });
            } else {
                store.append({ type: "restore", item: id });
            }
            sendJson(response, 200, afterChange(store, id));
            return;
        }
        case "/api/send": {
            allow(method, ["POST"]);
            const body = object(await readJson(request, MAX_BODY_BYTES), "request body");
            const store = storeFor(context, body.task);
            store.append({ type: "send" });
            sendJson(response, 200, { rev: labelRevision(store) });
            return;
        }
    }
    throw new HttpError(404, "not found");
}

/** Only the pictures of items are readable: this page needs no other file of the project. */
function servePicture(
    context: ServerContext,
    encoded: string,
    request: IncomingMessage,
    response: ServerResponse,
): void {
    let wanted: string;
    try {
        wanted = decodeURIComponent(encoded);
    } catch (error) {
        if (error instanceof URIError) {
            throw new HttpError(404, "not found");
        }
        throw error;
    }
    const isPicture = LabelStore.list(context.root).some((id) =>
        [...storeFor(context, id).items().values()].some((item) =>
            Object.values(item.images).some((picture) => picture.path === wanted)));
    if (!isPicture) {
        throw new HttpError(404, "not found");
    }
    serveFile(context.realRoot, encoded, request, response);
}

function storeFor(context: ServerContext, task: unknown): LabelStore {
    const id = parseLabelId(task, "task");
    let store = context.stores.get(id);
    if (store === undefined) {
        store = LabelStore.open(context.root, id);
        context.stores.set(id, store);
    }
    return store;
}

function taskList(context: ServerContext) {
    const tasks = LabelStore.list(context.root).map((id) => {
        const store = storeFor(context, id);
        const state = store.state();
        const all = [...state.items.values()];
        const live = all.filter((item) => !item.discarded);
        return {
            id,
            title: state.task.title,
            lang: state.task.lang,
            items: state.items.size,
            queue: buildQueue(state, id).length,
            settled: all.filter((item) => item.settled).length,
            discarded: all.length - live.length,
            sample: {
                answered: live.filter((item) => item.sample === "answered").length,
                pending: live.filter((item) => item.sample === "pending").length,
            },
            run: state.run,
        };
    });
    return { root: basename(context.root), tasks };
}

function taskSummary(store: LabelStore) {
    // Taken before the state is read, so that a write in between costs a refetch instead of being missed.
    const rev = labelRevision(store);
    const state = store.state();
    return {
        task: state.task,
        run: state.run,
        thresholds: state.thresholds,
        counts: countItems({ store, state }),
        rev,
    };
}

/**
 * Whether a blind sample item still waits. Where the model differed is withheld until then: it would grade
 * the answers just given while others are still to come.
 */
function isSampling(state: TaskState): boolean {
    return [...state.items.values()].some((item) => item.sample === "pending" && !item.discarded);
}

/** `differs` is null while `isSampling`. */
function countItems(snapshot: Snapshot) {
    const all = [...snapshot.state.items.values()];
    return {
        queue: FILTERS.queue(snapshot).length,
        auto: FILTERS.auto(snapshot).length,
        done: FILTERS.done(snapshot).length,
        differs: isSampling(snapshot.state) ? null : FILTERS.differs(snapshot).length,
        discarded: FILTERS.discarded(snapshot).length,
        settled: all.filter((item) => item.settled).length,
        items: all.length,
    };
}

function queueList(store: LabelStore, filter: string) {
    if (!Object.hasOwn(FILTERS, filter)) {
        throw new LabelError(`filter must be one of ${Object.keys(FILTERS).join(", ")}`);
    }
    const rev = labelRevision(store);
    const state = store.state();
    if (filter === "differs" && isSampling(state)) {
        return { filter, items: [], withheld: "sample-pending", rev };
    }
    const items = FILTERS[filter as Filter]({ store, state }).map((item) => ({
        id: item.id,
        blind: item.sample === "pending",
        state: item.discarded ? "discarded" : item.settled ? "settled" : "open",
    }));
    return { filter, items, rev };
}

/** One item as the page shows it; while it is a pending blind sample nothing in it comes from a run. */
function itemView(store: LabelStore, state: TaskState, id: string) {
    const own = state.items.get(id);
    if (own === undefined) {
        throw new LabelError(`unknown item ${JSON.stringify(id)}`);
    }
    const item: Item = store.items().get(id)!;
    const blind = own.sample === "pending";
    const predictions = blind ? new Map<string, Prediction>() : activePredictions(store, state);
    const disagreed = blind || isSampling(state) ? [] : differs(state, id, store.items(), predictions);
    const fields = Object.fromEntries(state.task.fields.map((field) => {
        const view = fieldView(own.fields[field.id]!, blind);
        if (!disagreed.includes(field.id)) {
            return [field.id, view];
        }
        const answered: FieldValue = own.blind[field.id]!.value;
        const predicted: FieldValue = predictions.get(id)!.fields[field.id]!.value;
        return [field.id, { ...view, differs: { blind: answered, model: predicted } }];
    }));
    return {
        id,
        images: Object.fromEntries(Object.entries(item.images).map(([name, picture]) => [name, pictureView(picture)])),
        meta: item.meta,
        blind,
        discarded: own.discarded,
        settled: own.settled,
        run: blind ? null : state.run,
        fields,
    };
}

function pictureView(picture: Picture): Picture & { url: string } {
    return { ...picture, url: `/files/${picture.path.split("/").map(encodeURIComponent).join("/")}` };
}

function fieldView(field: FieldState, blind: boolean) {
    if (field.status === "human") {
        return { status: field.status, value: field.value, mode: field.mode, seq: field.seq };
    }
    if (blind) {
        return { status: "blind" as const };
    }
    if (field.status === "unlabelled") {
        return { status: field.status };
    }
    return { status: field.status, value: field.value, confidence: field.confidence };
}

/**
 * Stores what the page sent. `blind` says how the page showed the item, and `seen` holds the `seq` of the human
 * answer it showed per field, nothing for a field without one. Throws HttpError 409 when the item was shown
 * blind and is no longer in the sample, or when an answered field has a newer answer than the page saw.
 */
function saveAnswer(store: LabelStore, id: string, body: Record<string, unknown>): void {
    // 1. Refuse an answer that could not be stored before the first write.
    if (typeof body.blind !== "boolean") {
        throw new LabelError("blind must be true or false");
    }
    const { sample, fields } = store.itemState(id);
    const pending = sample === "pending";
    if (body.blind && !pending) {
        throw new HttpError(409, `the answer for "${id}" was not stored: the page showed it as a blind sample `
            + "item, which it no longer is; reload the item");
    }
    const values = object(body.values, "values");
    const seen = object(body.seen ?? {}, "seen");
    if (Object.values(seen).some((seq) => typeof seq !== "number")) {
        throw new LabelError("seen must hold the seq of an answer per field");
    }
    const { task, run } = store.state();
    if (body.blind) {
        // Any blind answer ends the pending state, so a partial one would unblind the fields it left out.
        const missing = task.fields.filter((field) => !Object.hasOwn(values, field.id));
        if (missing.length > 0) {
            throw new LabelError(`item "${id}" is a blind sample item, so the answer needs every field; `
                + `missing: ${missing.map((field) => field.id).join(", ")}`);
        }
    }
    const answer: AppendInput = {
        type: "answer",
        item: id,
        by: "user",
        mode: body.blind ? "blind" : "review",
        run: run ?? undefined,
        values: values as Record<string, FieldValue>,
    };
    const context = { task, items: store.items(), runs: store.runs() };
    parseEvent({ ...answer, seq: 1, at: "unsaved" }, context);

    // 2. An item seen with the suggestion can no longer measure the model, so it leaves the sample whatever
    // becomes of the answer. The other order would leave it pending, to be answered "blind" after all.
    if (pending && !body.blind) {
        store.append({ type: "unsample", items: [id] });
    }

    // 3. Never replace an answer the user has not seen.
    const moved = Object.keys(values).filter((field) => {
        const own = fields[field]!;
        return (own.status === "human" ? own.seq : 0) !== (seen[field] ?? 0);
    });
    if (moved.length > 0) {
        throw new HttpError(409, `the answer for "${id}" was not stored: ${moved.join(", ")} was answered `
            + "elsewhere since the page read it; reload the item");
    }
    store.append(answer);
}

function afterChange(store: LabelStore, id: string) {
    const rev = labelRevision(store);
    const state = store.state();
    return {
        item: { ...itemView(store, state, id), rev },
        counts: countItems({ store, state }),
        rev,
    };
}

function activePredictions(store: LabelStore, state: TaskState): ReadonlyMap<string, Prediction> {
    return state.run === null ? new Map() : store.predictions(state.run);
}

/** The seq of the latest human answer of any field; 0 without one. */
function lastAnswer(item: ItemState): number {
    return Math.max(0, ...Object.values(item.fields).map((field) => (field.status === "human" ? field.seq : 0)));
}

function object(value: unknown, path: string): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new LabelError(`${path} must be a JSON object`);
    }
    return value as Record<string, unknown>;
}
