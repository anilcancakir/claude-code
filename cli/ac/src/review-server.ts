import { readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, join, resolve } from "node:path";
import { isAlive, isErrno, unlinkIfPresent } from "./hub-files.ts";
import {
    allow,
    assertLocalHost,
    bind,
    fail,
    HOST,
    HttpError,
    readJson,
    realFile,
    sendJson,
    serveFile,
} from "./hub-http.ts";
import { answer, sendRound } from "./review-hub.ts";
import { parseId, parseOneOf, parsePins, ReviewError, TARGETS, VERDICTS } from "./review-model.ts";
import type { Artifact, Draft } from "./review-model.ts";
import { pdfPages } from "./review-pdf.ts";
import { ReviewStore } from "./review-store.ts";
import { REVIEW_UI_ASSETS } from "./review-ui.ts";

/** The `.ac/review/server.json` document a running server leaves for the CLI to find it by. */
export interface ReviewServerInfo {
    pid: number;
    port: number;
    url: string;
    root: string;
    startedAt: string;
}

export interface RunningReviewServer {
    readonly url: string;
    readonly port: number;
    /** Stops listening, drops open connections and removes `server.json`. */
    close(): Promise<void>;
}

const MAX_BODY_BYTES = 256 * 1024;

interface ServerContext {
    store: ReviewStore;
    realRoot: string;
    port: number;
}

/**
 * Starts serving `root` on 127.0.0.1. port undefined: first free of 8766..8799; 0: ephemeral (tests); a number:
 * that port or HubError "port N is in use". Writes `.ac/review/server.json` on listen, removes it on close.
 * Throws ReviewError when the hub does not exist.
 */
export async function startReviewServer(opts: { root: string; port?: number }): Promise<RunningReviewServer> {
    // 1. Refuse a project without a valid hub before taking a port.
    const root = resolve(opts.root);
    const store = new ReviewStore(root);
    store.read();
    const context: ServerContext = {
        store,
        realRoot: realpathSync(root),
        port: 0,
    };
    const server = createServer((request, response) => {
        handle(context, request, response).catch((error: unknown) => fail(response, error));
    });

    // 2. Bind, walking the default range when no port was asked for.
    context.port = await bind(server, opts.port, "review");
    const url = `http://${HOST}:${context.port}/`;

    // 3. Leave server.json so the CLI finds this server; the store owns every other file in the directory.
    const infoPath = serverInfoPath(root);
    const info: ReviewServerInfo = {
        pid: process.pid,
        port: context.port,
        url,
        root,
        startedAt: store.timestamp(),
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

/** The live server for `root` from server.json, or undefined when the file is missing or its pid is dead. */
export function readServerInfo(root: string): ReviewServerInfo | undefined {
    let raw: string;
    try {
        raw = readFileSync(serverInfoPath(resolve(root)), "utf8");
    } catch (error) {
        if (isErrno(error, "ENOENT")) {
            return undefined;
        }
        throw error;
    }
    const info = JSON.parse(raw) as ReviewServerInfo;
    return isAlive(info.pid) ? info : undefined;
}

function serverInfoPath(root: string): string {
    return join(new ReviewStore(root).dir, "server.json");
}

async function handle(context: ServerContext, request: IncomingMessage, response: ServerResponse): Promise<void> {
    // 1. Every response, error or not, stays out of caches and keeps its declared type.
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");

    // 2. Refuse a foreign Host before anything is read or served.
    assertLocalHost(request, context.port, "review");

    // 3. Route on the raw path: URL parsing would fold `%2e%2e` segments before the file guard sees them.
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    const method = request.method ?? "GET";
    const asset = REVIEW_UI_ASSETS.get(path);
    if (asset !== undefined) {
        allow(method, ["GET"]);
        response.writeHead(200, { "Content-Type": asset.type });
        response.end(asset.body);
        return;
    }
    if (path.startsWith("/files/")) {
        allow(method, ["GET", "HEAD"]);
        serveFile(context.realRoot, path.slice("/files/".length), request, response);
        return;
    }
    switch (path) {
        case "/api/hub":
            allow(method, ["GET"]);
            sendJson(response, 200, hubState(context));
            return;
        case "/api/draft":
            allow(method, ["POST"]);
            saveDraft(context.store, await readJson(request, MAX_BODY_BYTES));
            sendJson(response, 200, { ok: true });
            return;
        case "/api/answer":
            allow(method, ["POST"]);
            submitAnswer(context, await readJson(request, MAX_BODY_BYTES));
            sendJson(response, 200, { ok: true });
            return;
        case "/api/round":
            allow(method, ["POST"]);
            await readJson(request, MAX_BODY_BYTES);
            sendJson(response, 200, sendRound(context.store));
            return;
    }
    throw new HttpError(404, "not found");
}

/** The hub as the browser needs it: each PDF carries its page count, read from the file as it is now. */
function hubState(context: ServerContext): { rev: string; hub: unknown; draft: unknown; root: string } {
    const { store } = context;
    const hub = store.read();
    const withPages = <T extends Artifact>(entity: T): T & { pages?: number } => {
        const pages = pdfPagesOf(context, entity);
        return pages === undefined ? entity : { ...entity, pages };
    };
    return {
        rev: revision(store),
        hub: {
            ...hub,
            items: hub.items.map(withPages),
            decisions: hub.decisions.map(withPages),
        },
        draft: store.readDraft(),
        root: basename(store.root),
    };
}

/** Changes whenever hub.json, events.jsonl or draft.json change, so the browser knows when to refetch. */
function revision(store: ReviewStore): string {
    return [store.hubPath, store.eventsPath, store.draftPath]
        .map((path) => {
            const stats = statSync(path, { throwIfNoEntry: false });
            return stats === undefined ? "0" : `${Math.trunc(stats.mtimeMs).toString(36)}.${stats.size.toString(36)}`;
        })
        .join("-");
}

/** Stores the browser's unsent answer; an empty note with no pins and no option deletes it. */
function saveDraft(store: ReviewStore, body: unknown): void {
    const fields = object(body);
    const target = parseOneOf(fields.target, TARGETS, "target");
    const id = parseId(fields.id, "id");
    const draft: Draft = {
        note: optionalString(fields.note, "note") ?? "",
        pins: fields.pins === undefined ? [] : parsePins(fields.pins, "pins"),
        option: fields.option === null ? null : optionalString(fields.option, "option") ?? null,
    };
    const empty = draft.note === "" && draft.pins.length === 0 && draft.option === null;
    // Clearing is always allowed, so a tab left open on an id the hub has since lost can still flush.
    if (!empty) {
        const hub = store.read();
        const entities: Array<{ id: string }> = target === "item" ? hub.items : hub.decisions;
        if (!entities.some((entity) => entity.id === id)) {
            throw new ReviewError(`unknown ${target} "${id}"`);
        }
    }
    store.writeDraft(`${target}:${id}`, empty ? null : draft);
}

function submitAnswer(context: ServerContext, body: unknown): void {
    const fields = object(body);
    answer(context.store, {
        target: parseOneOf(fields.target, TARGETS, "target"),
        id: parseId(fields.id, "id"),
        verdict: parseOneOf(fields.verdict, VERDICTS, "verdict"),
        note: optionalString(fields.note, "note"),
        pins: fields.pins === undefined ? undefined : parsePins(fields.pins, "pins"),
        option: fields.option === null ? undefined : optionalString(fields.option, "option"),
    }, (artifact) => pdfPagesOf(context, artifact));
}

/** The page count of an artifact's PDF as served; undefined for any other kind or a file not on disk. */
function pdfPagesOf(context: ServerContext, artifact: Artifact): number | undefined {
    if (artifact.kind !== "pdf" || artifact.src === undefined) {
        return undefined;
    }
    let file: string;
    try {
        file = realFile(context.realRoot, join(context.realRoot, ...artifact.src.split("/")));
    } catch (error) {
        if (error instanceof HttpError) {
            return undefined;
        }
        throw error;
    }
    return pdfPages(file);
}

function object(value: unknown): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new ReviewError("request body must be a JSON object");
    }
    return value as Record<string, unknown>;
}

function optionalString(value: unknown, path: string): string | undefined {
    if (value !== undefined && typeof value !== "string") {
        throw new ReviewError(`${path} must be a string`);
    }
    return value;
}
