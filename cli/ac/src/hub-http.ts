import { createReadStream, realpathSync, statSync } from "node:fs";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { extname, join, relative, sep } from "node:path";
import { HubError, isErrno } from "./hub-files.ts";
import { isRefusedPath } from "./review-model.ts";

/** The only address a hub server listens on. */
export const HOST = "127.0.0.1";
const FIRST_PORT = 8766;
const LAST_PORT = 8799;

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
export class HttpError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
    }
}

type ByteRange = { start: number; end: number };

/**
 * Binds `server` on 127.0.0.1 and returns the port. port undefined: first free of 8766..8799; 0: ephemeral; a
 * number: that port or HubError "port N is in use". `hub` names the server in the not-bound error.
 */
export async function bind(server: Server, port: number | undefined, hub: string): Promise<number> {
    if (port !== undefined) {
        if (!(await listen(server, port))) {
            throw new HubError(`port ${port} is in use`);
        }
        return boundPort(server, hub);
    }
    for (let candidate = FIRST_PORT; candidate <= LAST_PORT; candidate++) {
        if (await listen(server, candidate)) {
            return boundPort(server, hub);
        }
    }
    throw new HubError(`no free port in ${FIRST_PORT}..${LAST_PORT}`);
}

/**
 * DNS-rebinding guard: a page on another origin resolving to 127.0.0.1 still sends its own Host. Throws
 * HttpError 403 naming the `hub` unless the Host is this server's own `port`.
 */
export function assertLocalHost(request: IncomingMessage, port: number, hub: string): void {
    const host = request.headers.host;
    if (host !== `${HOST}:${port}` && host !== `localhost:${port}`) {
        throw new HttpError(403, `the ${hub} hub answers only on 127.0.0.1`);
    }
}

/**
 * Cross-site request guard for a request that already passed `assertLocalHost`: a browser names the page a
 * POST comes from. Throws HttpError 403 naming the `hub` for another origin, the opaque `null` one included;
 * a client that sends no Origin is not a browser page and passes.
 */
export function assertOwnOrigin(request: IncomingMessage, hub: string): void {
    const { origin, host } = request.headers;
    if (origin !== undefined && origin !== `http://${host}`) {
        throw new HttpError(403, `the ${hub} hub takes changes only from its own pages`);
    }
}

export function allow(method: string, allowed: readonly string[]): void {
    if (!allowed.includes(method)) {
        throw new HttpError(405, `method ${method} is not allowed here`);
    }
}

export function sendJson(response: ServerResponse, status: number, body: unknown): void {
    const payload = JSON.stringify(body);
    response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(payload),
    });
    response.end(payload);
}

/**
 * Answers a thrown value: an HttpError with its status, a HubError as 400, anything else as a logged 500.
 * A response already under way is torn down instead.
 */
export function fail(response: ServerResponse, error: unknown): void {
    if (response.headersSent) {
        response.destroy();
        return;
    }
    if (error instanceof HttpError) {
        sendJson(response, error.status, { error: error.message });
        return;
    }
    if (error instanceof HubError) {
        sendJson(response, 400, { error: error.message });
        return;
    }
    console.error(error instanceof Error ? error.stack : error);
    sendJson(response, 500, { error: "internal error" });
}

/**
 * Reads a JSON request body of at most `maxBytes`; an empty body is undefined. Throws HttpError 415 for
 * another content type, 413 over the cap, 400 for invalid JSON.
 */
export async function readJson(request: IncomingMessage, maxBytes: number): Promise<unknown> {
    if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        request.resume();
        throw new HttpError(415, "Content-Type must be application/json");
    }
    const raw = await readBody(request, maxBytes);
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

/**
 * Answers a request for the percent-encoded, `/`-separated path `encoded` under `realRoot` (itself a
 * real path), honouring one byte range. Throws HttpError 400 for a malformed encoding and 404 for a
 * path that is refused, missing, not a file or outside the root.
 */
export function serveFile(realRoot: string, encoded: string, request: IncomingMessage, response: ServerResponse): void {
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
    const file = realFile(realRoot, join(realRoot, ...segments));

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

/**
 * The symlink-resolved `path`. Throws HttpError 404 unless it is a regular file under `realRoot` that no
 * refused segment leads to.
 */
export function realFile(realRoot: string, path: string): string {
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

function boundPort(server: Server, hub: string): number {
    const address = server.address();
    if (address === null || typeof address === "string") {
        throw new Error(`the ${hub} server is not bound to a TCP port`);
    }
    return address.port;
}

function readBody(request: IncomingMessage, maxBytes: number): Promise<string> {
    return new Promise((done, reject) => {
        const tooLarge = (): void => {
            // Draining lets the client finish its upload and read the 413 instead of a reset.
            request.removeAllListeners("data");
            request.resume();
            reject(new HttpError(413, `request body exceeds ${maxBytes} bytes`));
        };
        if (Number(request.headers["content-length"]) > maxBytes) {
            tooLarge();
            return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        request.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBytes) {
                tooLarge();
                return;
            }
            chunks.push(chunk);
        });
        request.on("end", () => done(Buffer.concat(chunks).toString("utf8")));
        request.on("error", reject);
    });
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
