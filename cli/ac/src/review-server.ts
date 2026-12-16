import { createReadStream, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { answer, sendRound } from "./review-hub.ts";
import { isRefusedPath, parseId, parseOneOf, parsePins, ReviewError, TARGETS, VERDICTS } from "./review-model.ts";
import type { Artifact, Draft } from "./review-model.ts";
import { pdfPages } from "./review-pdf.ts";
import { isAlive, isErrno, ReviewStore, unlinkIfPresent } from "./review-store.ts";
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

const HOST = "127.0.0.1";
const FIRST_PORT = 8766;
const LAST_PORT = 8799;
const MAX_BODY_BYTES = 256 * 1024;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".markdown": "text/markdown; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".fountain": "text/plain; charset=utf-8",
    ".srt": "text/plain; charset=utf-8",
    ".vtt": "text/vtt; charset=utf-8",
    ".csv": "text/csv; charset=utf-8",
    ".yaml": "text/plain; charset=utf-8",
    ".yml": "text/plain; charset=utf-8",
    ".log": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".avif": "image/avif",
    ".ico": "image/x-icon",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".m4v": "video/x-m4v",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".ogg": "audio/ogg",
    ".aac": "audio/aac",
    ".flac": "audio/flac",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".pdf": "application/pdf",
};

/** An HTTP failure with its status; the message is safe to show the browser. */
class HttpError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
    }
}

interface ServerContext {
    store: ReviewStore;
    realRoot: string;
    port: number;
}

type ByteRange = { start: number; end: number };

/**
 * Starts serving `root` on 127.0.0.1. port undefined: first free of 8766..8799; 0: ephemeral (tests); a number:
 * that port or ReviewError "port N is in use". Writes `.ac/review/server.json` on listen, removes it on close.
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
    context.port = await bind(server, opts.port);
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

async function bind(server: Server, port: number | undefined): Promise<number> {
    if (port !== undefined) {
        if (!(await listen(server, port))) {
            throw new ReviewError(`port ${port} is in use`);
        }
        return boundPort(server);
    }
    for (let candidate = FIRST_PORT; candidate <= LAST_PORT; candidate++) {
        if (await listen(server, candidate)) {
            return boundPort(server);
        }
    }
    throw new ReviewError(`no free port in ${FIRST_PORT}..${LAST_PORT}`);
}

/** Resolves false when the port is taken; any other listen error rejects. */
function listen(server: Server, port: number): Promise<boolean> {
    return new Promise((done, reject) => {
        const onError = (error: Error): void => {
            server.off("listening", onListening);
            if (isErrno(error, "EADDRINUSE")) {
                done(false);
                return;
            }
            reject(error);
        };
        const onListening = (): void => {
            server.off("error", onError);
            done(true);
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, HOST);
    });
}

function boundPort(server: Server): number {
    const address = server.address();
    if (address === null || typeof address === "string") {
        throw new Error("the review server is not bound to a TCP port");
    }
    return address.port;
}

async function handle(context: ServerContext, request: IncomingMessage, response: ServerResponse): Promise<void> {
    // 1. Every response, error or not, stays out of caches and keeps its declared type.
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");

    // 2. DNS-rebinding guard: a page on another origin resolving to 127.0.0.1 still sends its own Host.
    const host = request.headers.host;
    if (host !== `${HOST}:${context.port}` && host !== `localhost:${context.port}`) {
        sendJson(response, 403, { error: "the review hub answers only on 127.0.0.1" });
        return;
    }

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
        serveFile(context, path.slice("/files/".length), request, response);
        return;
    }
    switch (path) {
        case "/api/hub":
            allow(method, ["GET"]);
            sendJson(response, 200, hubState(context));
            return;
        case "/api/draft":
            allow(method, ["POST"]);
            saveDraft(context.store, await readJson(request));
            sendJson(response, 200, { ok: true });
            return;
        case "/api/answer":
            allow(method, ["POST"]);
            submitAnswer(context, await readJson(request));
            sendJson(response, 200, { ok: true });
            return;
        case "/api/round":
            allow(method, ["POST"]);
            await readJson(request);
            sendJson(response, 200, sendRound(context.store));
            return;
    }
    throw new HttpError(404, "not found");
}

function allow(method: string, allowed: readonly string[]): void {
    if (!allowed.includes(method)) {
        throw new HttpError(405, `method ${method} is not allowed here`);
    }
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

/** Reads a JSON request body; an empty body is undefined. Enforces the content type and the size cap. */
async function readJson(request: IncomingMessage): Promise<unknown> {
    if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        request.resume();
        throw new HttpError(415, "Content-Type must be application/json");
    }
    const raw = await readBody(request);
    if (raw.trim() === "") {
        return undefined;
    }
    try {
        return JSON.parse(raw);
    } catch (error) {
        if (error instanceof SyntaxError) {
            throw new HttpError(400, "request body is not valid JSON");
        }
        throw error;
    }
}

function readBody(request: IncomingMessage): Promise<string> {
    return new Promise((done, reject) => {
        const tooLarge = (): void => {
            // Draining lets the client finish its upload and read the 413 instead of a reset.
            request.removeAllListeners("data");
            request.resume();
            reject(new HttpError(413, `request body exceeds ${MAX_BODY_BYTES} bytes`));
        };
        if (Number(request.headers["content-length"]) > MAX_BODY_BYTES) {
            tooLarge();
            return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        request.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                tooLarge();
                return;
            }
            chunks.push(chunk);
        });
        request.on("end", () => done(Buffer.concat(chunks).toString("utf8")));
        request.on("error", reject);
    });
}

function serveFile(context: ServerContext, encoded: string, request: IncomingMessage, response: ServerResponse): void {
    // 1. Decode and vet every segment before the path touches the filesystem.
    const segments = encoded.split("/").map((segment) => {
        try {
            return decodeURIComponent(segment);
        } catch (error) {
            if (error instanceof URIError) {
                throw new HttpError(400, "malformed percent-encoding in path");
            }
            throw error;
        }
    });
    if (isRefusedPath(segments)) {
        throw new HttpError(404, "not found");
    }

    // 2. Follow symlinks, then require the real file to sit under the real root and stay off refused names.
    const file = realFile(context.realRoot, join(context.realRoot, ...segments));

    // 3. Answer the whole file or the one requested range, streamed.
    const size = statSync(file).size;
    const range = parseRange(request.headers.range, size);
    if (range === "unsatisfiable") {
        response.writeHead(416, { "Content-Range": `bytes */${size}` });
        response.end();
        return;
    }
    const headers: Record<string, string | number> = {
        "Content-Type": CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
        "Accept-Ranges": "bytes",
    };
    const { start, end } = range ?? { start: 0, end: size - 1 };
    headers["Content-Length"] = size === 0 ? 0 : end - start + 1;
    if (range !== undefined) {
        headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
    }
    response.writeHead(range === undefined ? 200 : 206, headers);
    if (request.method === "HEAD" || size === 0) {
        response.end();
        return;
    }
    const stream = createReadStream(file, { start, end });
    stream.on("error", () => response.destroy());
    response.on("close", () => stream.destroy());
    stream.pipe(response);
}

function realFile(realRoot: string, path: string): string {
    let real: string;
    try {
        real = realpathSync(path);
    } catch (error) {
        if (isErrno(error, "ENOENT") || isErrno(error, "ENOTDIR")) {
            throw new HttpError(404, "not found");
        }
        throw error;
    }
    const inside = real.startsWith(realRoot + sep) && !isRefusedPath(relative(realRoot, real).split(sep));
    if (!inside || !statSync(real).isFile()) {
        throw new HttpError(404, "not found");
    }
    return real;
}

/**
 * One `bytes=` range clamped to the file, undefined to serve the whole file (no header, a multi-range
 * or a malformed one, which RFC 9110 says to ignore), or "unsatisfiable" for a 416.
 */
function parseRange(header: string | undefined, size: number): ByteRange | "unsatisfiable" | undefined {
    const match = header === undefined ? null : /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    if (match === null) {
        return undefined;
    }
    const [, first = "", last = ""] = match;
    if (first === "" && last === "") {
        return undefined;
    }
    if (first === "") {
        const suffix = Number(last);
        return suffix === 0 || size === 0 ? "unsatisfiable" : { start: Math.max(0, size - suffix), end: size - 1 };
    }
    const start = Number(first);
    const end = last === "" ? Number.POSITIVE_INFINITY : Number(last);
    if (end < start) {
        return undefined;
    }
    return start >= size ? "unsatisfiable" : { start, end: Math.min(end, size - 1) };
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
    const payload = JSON.stringify(body);
    response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(payload),
    });
    response.end(payload);
}

function fail(response: ServerResponse, error: unknown): void {
    if (response.headersSent) {
        response.destroy();
        return;
    }
    if (error instanceof HttpError) {
        sendJson(response, error.status, { error: error.message });
        return;
    }
    if (error instanceof ReviewError) {
        sendJson(response, 400, { error: error.message });
        return;
    }
    console.error(error instanceof Error ? error.stack : error);
    sendJson(response, 500, { error: "internal error" });
}
