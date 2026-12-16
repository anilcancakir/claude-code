import http from "node:http";
import https from "node:https";

const DEFAULT_ENDPOINT = "https://stitch.googleapis.com/mcp";
const READ_TIMEOUT_MS = 60_000;
const GENERATION_TIMEOUT_MS = 900_000;
const PROJECT_PAGE_SIZE = 100;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type GenerationTool = "generate_screen_from_text" | "generate_variants" | "edit_screens";

/** Every failure of the Stitch client or CLI; callers print its message as is, and it never carries the API key. */
export class StitchError extends Error {
    override name = "StitchError";
}

/** The server answered and said no: an `isError` tool result or a JSON-RPC error. */
export class StitchToolError extends StitchError {
    override name = "StitchToolError";
}

/** No answer arrived: the request timed out or the connection dropped, so the outcome on the server is unknown. */
export class StitchTransportError extends StitchError {
    override name = "StitchTransportError";
}

export interface StitchFile {
    /** Resource name, `projects/<project>/files/<file>`, the key `download_file` takes. */
    readonly name: string;
    readonly downloadUrl?: string;
}

export interface StitchScreen {
    /** Bare screen id; `get_screen` omits it, so it is derived from `name` when missing. */
    readonly id: string;
    /** Resource name, `projects/<project>/screens/<screen>`. */
    readonly name: string;
    readonly title?: string;
    /** `DESIGN` for a drawn screen; `DOCUMENT` for the canvas entry an uploaded DESIGN.md creates. */
    readonly screenType?: string;
    readonly htmlCode?: StitchFile;
    readonly screenshot?: StitchFile;
    readonly width?: string | number;
    readonly height?: string | number;
}

export interface StitchProject {
    /** Resource name, `projects/<id>`. */
    readonly name: string;
    readonly title?: string;
}

export interface ScreenInstance {
    readonly id: string;
    readonly sourceScreen: string;
}

export interface StitchClientOptions {
    readonly apiKey: string | undefined;
    readonly fetch?: FetchLike;
    readonly endpoint?: string;
}

interface JsonRpcMessage {
    readonly id?: number;
    readonly error?: { readonly message?: string };
    readonly result?: {
        readonly isError?: boolean;
        readonly structuredContent?: unknown;
        readonly content?: ReadonlyArray<{ readonly text?: string }>;
    };
}

type RawScreen = Omit<StitchScreen, "id"> & { readonly id?: string };

interface GenerationResult {
    readonly outputComponents?: ReadonlyArray<{
        readonly design?: { readonly screens?: readonly RawScreen[] };
        readonly text?: string;
        readonly suggestion?: string;
    }>;
}

/** What a generation produced: the drawn screens, plus the text and suggestions Stitch asks to show the user. */
export interface Generation {
    readonly screens: StitchScreen[];
    readonly notes: string[];
    readonly suggestions: string[];
}

interface DownloadedFile {
    readonly html?: unknown;
    readonly image?: unknown;
}

/** A project resource name (`projects/<id>`) as the bare id the tools take elsewhere. */
export function bareId(name: string): string {
    return name.slice(name.lastIndexOf("/") + 1);
}

/** A Stitch MCP client over plain `fetch`: one JSON-RPC call per request, no session handshake. */
export class StitchClient {
    private readonly apiKey: string;
    private readonly fetchImpl: FetchLike;
    private readonly endpoint: string;
    private nextId = 1;

    constructor(options: StitchClientOptions) {
        const apiKey = options.apiKey?.trim() ?? "";
        if (apiKey === "") {
            throw new StitchError("STITCH_API_KEY is not set");
        }
        this.apiKey = apiKey;
        this.fetchImpl = options.fetch ?? nodeFetch;
        this.endpoint = options.endpoint ?? DEFAULT_ENDPOINT;
    }

    /** Calls one tool and returns its `structuredContent`, or the parsed text content when that is absent. */
    async call<T>(tool: string, args: Record<string, unknown>, options: { timeoutMs?: number } = {}): Promise<T> {
        const id = this.nextId++;
        const { response, body } = await this.send(tool, options.timeoutMs ?? READ_TIMEOUT_MS, this.endpoint, {
            method: "POST",
            headers: {
                "X-Goog-Api-Key": this.apiKey,
                "Content-Type": "application/json",
                "Accept": "application/json, text/event-stream",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: tool, arguments: args } }),
        });
        if (!response.ok) {
            throw httpError(tool, response);
        }
        const isStream = (response.headers.get("content-type") ?? "").includes("text/event-stream");
        const message = isStream ? messageFromStream(tool, body, id) : parseJson<JsonRpcMessage>(tool, body);
        if (message.error !== undefined) {
            throw new StitchToolError(`Stitch ${tool} failed: ${message.error.message ?? "JSON-RPC error"}`);
        }
        const result = message.result;
        if (result === undefined) {
            throw new StitchError(`Stitch ${tool} returned no result`);
        }
        const text = result.content?.[0]?.text;
        if (result.isError === true) {
            throw new StitchToolError(`Stitch ${tool} failed: ${text ?? "unknown error"}`);
        }
        if (result.structuredContent !== undefined) {
            return result.structuredContent as T;
        }
        if (text === undefined) {
            throw new StitchError(`Stitch ${tool} returned no content`);
        }
        return parseJson<T>(tool, text);
    }

    /** A screen's HTML through `download_file`, which Stitch names as the way to fetch files. */
    async downloadHtml(file: StitchFile): Promise<string> {
        const { html } = await this.call<DownloadedFile>("download_file", { name: file.name });
        if (typeof html !== "string") {
            throw new StitchError(`Stitch download_file returned no HTML for ${file.name}`);
        }
        return html;
    }

    /** A screen's screenshot through `download_file`; the image arrives base64-encoded. */
    async downloadImage(file: StitchFile): Promise<Uint8Array> {
        const { image } = await this.call<DownloadedFile>("download_file", { name: file.name });
        if (typeof image !== "string") {
            throw new StitchError(`Stitch download_file returned no image for ${file.name}`);
        }
        return Buffer.from(image, "base64");
    }

    /** Lists one page of projects. */
    listProjects(
        pageSize: number,
        pageToken?: string,
    ): Promise<{ projects?: StitchProject[]; nextPageToken?: string }> {
        return this.call("list_projects", { pageSize, ...(pageToken === undefined ? {} : { pageToken }) });
    }

    /** The first project whose title equals `title` exactly, searching every page. */
    async findProjectByTitle(title: string): Promise<StitchProject | undefined> {
        let pageToken: string | undefined;
        do {
            const page = await this.listProjects(PROJECT_PAGE_SIZE, pageToken);
            const match = page.projects?.find((project) => project.title === title);
            if (match !== undefined) {
                return match;
            }
            pageToken = page.nextPageToken === "" ? undefined : page.nextPageToken;
        } while (pageToken !== undefined);
        return undefined;
    }

    getProject(projectId: string): Promise<StitchProject & { screenInstances?: ScreenInstance[] }> {
        return this.call("get_project", { name: `projects/${projectId}` });
    }

    createProject(title: string): Promise<StitchProject> {
        return this.call("create_project", { title });
    }

    uploadDesignMd(projectId: string, designMd: Uint8Array): Promise<ScreenInstance> {
        return this.call("upload_design_md", {
            projectId,
            designMdBase64: Buffer.from(designMd).toString("base64"),
        });
    }

    /** Stitch rejects any other field of the screen instance, so only `id` and `sourceScreen` go out. */
    createDesignSystemFromDesignMd(
        projectId: string,
        instance: ScreenInstance,
        deviceType?: string,
    ): Promise<{ assetId: string }> {
        return this.call("create_design_system_from_design_md", {
            projectId,
            selectedScreenInstance: { id: instance.id, sourceScreen: instance.sourceScreen },
            ...(deviceType === undefined ? {} : { deviceType }),
        });
    }

    async getScreen(name: string): Promise<StitchScreen> {
        return withId(await this.call<RawScreen>("get_screen", { name }));
    }

    updateScreen(args: {
        name: string;
        htmlCodeBase64?: string;
        screenshotBase64?: string;
        updateMask: string[];
    }): Promise<StitchScreen> {
        return this.call("update_screen", args);
    }

    /**
     * Runs a generation tool and returns every screen it produced. The tools must not be retried, and a screen a
     * lost call went on to draw cannot be found again by listing, so a lost answer fails with the way to adopt it.
     */
    async generateScreens(
        tool: GenerationTool,
        args: { projectId: string } & Record<string, unknown>,
    ): Promise<Generation> {
        let result: GenerationResult;
        try {
            result = await this.call<GenerationResult>(tool, args, { timeoutMs: GENERATION_TIMEOUT_MS });
        } catch (error) {
            if (!(error instanceof StitchTransportError)) {
                throw error;
            }
            throw new StitchError(
                `Stitch ${tool} lost its answer (${error.message}); the generation may still finish in project `
                + `${args.projectId}. Do not rerun it: find the screen in Stitch and record it with `
                + "`ac stitch adopt <stem> <screenId>`.",
            );
        }
        const components = result.outputComponents ?? [];
        const screens = drawnScreens(components.flatMap((component) => component.design?.screens ?? []));
        const notes = components.flatMap((component) => component.text === undefined ? [] : [component.text]);
        if (screens.length === 0) {
            const said = notes.length === 0 ? "" : `: ${notes.join(" ")}`;
            throw new StitchError(`Stitch ${tool} returned no screens${said}`);
        }
        return {
            screens,
            notes,
            suggestions: components.flatMap((component) => component.suggestion ?? []),
        };
    }

    private async send(
        label: string,
        timeoutMs: number,
        url: string,
        init: RequestInit,
    ): Promise<{ response: Response; body: string }> {
        try {
            const response = await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
            return { response, body: await response.text() };
        } catch (error) {
            throw asTransportError(label, error, timeoutMs);
        }
    }
}

/**
 * A `fetch` over `node:http(s)` with no idle timeout of its own: Node's global fetch gives up on a response that
 * takes longer than 300 s to start, which a screen generation can. Only the caller's `signal` ends a request.
 * Network failures reject with a TypeError and an aborted signal with its reason, as `fetch` does. Bodies are strings.
 */
export const nodeFetch: FetchLike = (input, init = {}) => new Promise((resolve, reject) => {
    if (init.body !== undefined && init.body !== null && typeof init.body !== "string") {
        reject(new TypeError("nodeFetch sends string bodies only"));
        return;
    }
    const url = new URL(input);
    const failWith = (error: Error): void => {
        reject(init.signal?.aborted === true ? init.signal.reason : new TypeError(`fetch failed: ${error.message}`, {
            cause: error,
        }));
    };
    const request = (url.protocol === "http:" ? http : https).request(url, {
        method: init.method ?? "GET",
        headers: Object.fromEntries(new Headers(init.headers)),
        signal: init.signal ?? undefined,
        agent: false,
    }, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", failWith);
        response.on("close", () => {
            if (!response.complete) {
                failWith(new Error("connection closed before the response ended"));
            }
        });
        response.on("end", () => {
            const headers = new Headers();
            for (const [name, value] of Object.entries(response.headers)) {
                for (const entry of Array.isArray(value) ? value : [value]) {
                    if (entry !== undefined) {
                        headers.append(name, entry);
                    }
                }
            }
            const body = chunks.length === 0 ? null : Buffer.concat(chunks);
            resolve(new Response(body, { status: response.statusCode ?? 502, headers }));
        });
    });
    request.on("error", failWith);
    request.end(init.body ?? undefined);
});

/** A screen with its bare id filled in from the resource name when Stitch left it out. */
function withId(screen: RawScreen): StitchScreen {
    return { ...screen, id: screen.id ?? bareId(screen.name) };
}

/** The drawn screens only: an uploaded DESIGN.md also shows up as a `DOCUMENT` screen with nothing to download. */
function drawnScreens(screens: readonly RawScreen[]): StitchScreen[] {
    return screens.filter((screen) => screen.screenType !== "DOCUMENT").map(withId);
}

/** Turns a timeout or a dropped connection into a StitchTransportError; any other failure comes back unchanged. */
function asTransportError(label: string, error: unknown, timeoutMs: number): unknown {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
        return new StitchTransportError(`Stitch ${label} timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    if (error instanceof TypeError) {
        return new StitchTransportError(`Stitch ${label} lost its connection: ${error.message}`);
    }
    return error;
}

function httpError(label: string, response: Response): StitchError {
    const wait = response.headers.get("retry-after") ?? "unset";
    const retryAfter = response.status === 429 ? ` (Retry-After: ${wait})` : "";
    return new StitchError(`Stitch ${label} failed with HTTP ${response.status}${retryAfter}`);
}

function parseJson<T>(label: string, text: string): T {
    try {
        return JSON.parse(text) as T;
    } catch (error) {
        if (!(error instanceof SyntaxError)) {
            throw error;
        }
        throw new StitchError(`Stitch ${label} returned a body that is not JSON`);
    }
}

/** Picks the JSON-RPC message answering request `id` out of a `text/event-stream` body. */
function messageFromStream(label: string, body: string, id: number): JsonRpcMessage {
    for (const event of body.split(/\r?\n\r?\n/)) {
        const data = event
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
        if (data === "") {
            continue;
        }
        const message = parseJson<JsonRpcMessage>(label, data);
        if (message.id === id) {
            return message;
        }
    }
    throw new StitchError(`Stitch ${label} event stream held no response for request ${id}`);
}
