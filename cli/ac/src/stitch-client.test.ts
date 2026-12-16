import { afterEach, describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { nodeFetch, StitchClient, StitchError, StitchToolError, StitchTransportError } from "./stitch-client.ts";
import type { FetchLike } from "./stitch-client.ts";

const KEY = "sk-test-secret-key";

interface Seen {
    url: string;
    init: RequestInit;
    body: { jsonrpc: string; id: number; method: string; params: { name: string; arguments: Record<string, unknown> } };
}

/** A fetch that hands each request to `respond` and records what it saw. */
function fakeFetch(respond: (seen: Seen, count: number) => Response | Promise<Response>): {
    fetch: FetchLike;
    seen: Seen[];
} {
    const seen: Seen[] = [];
    const fetch: FetchLike = async (url, init = {}) => {
        const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
        const entry: Seen = { url, init, body };
        seen.push(entry);
        return respond(entry, seen.length);
    };
    return { fetch, seen };
}

function rpc(id: number, result: unknown): string {
    return JSON.stringify({ jsonrpc: "2.0", id, result });
}

function structured(value: unknown): unknown {
    return { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] };
}

function json(body: string, init: ResponseInit = {}): Response {
    return new Response(body, { ...init, headers: { "content-type": "application/json", ...init.headers } });
}

function clientFor(fetch: FetchLike): StitchClient {
    return new StitchClient({ apiKey: KEY, fetch });
}

async function messageOf(promise: Promise<unknown>): Promise<string> {
    try {
        await promise;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
    throw new Error("expected the call to fail");
}

describe("StitchClient.call", () => {
    test("posts a JSON-RPC tools/call with the key and accept headers", async () => {
        const { fetch, seen } = fakeFetch((request) => json(rpc(request.body.id, structured({ ok: true }))));

        const result = await clientFor(fetch).call("get_project", { name: "projects/1" }, { timeoutMs: 1234 });

        expect(result).toEqual({ ok: true });
        expect(seen).toHaveLength(1);
        expect(seen[0]?.url).toBe("https://stitch.googleapis.com/mcp");
        expect(seen[0]?.init.method).toBe("POST");
        expect(seen[0]?.init.headers).toEqual({
            "X-Goog-Api-Key": KEY,
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        });
        expect(seen[0]?.body).toEqual({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "get_project", arguments: { name: "projects/1" } },
        });
        expect(seen[0]?.init.signal).toBeInstanceOf(AbortSignal);
    });

    test("numbers each request and honours a custom endpoint", async () => {
        const { fetch, seen } = fakeFetch((request) => json(rpc(request.body.id, structured({}))));
        const client = new StitchClient({ apiKey: KEY, fetch, endpoint: "https://stitch.test/mcp" });

        await client.call("a", {});
        await client.call("b", {});

        expect(seen.map((entry) => [entry.url, entry.body.id])).toEqual([
            ["https://stitch.test/mcp", 1],
            ["https://stitch.test/mcp", 2],
        ]);
    });

    test("falls back to the text content when structuredContent is absent", async () => {
        const { fetch } = fakeFetch((request) => json(rpc(request.body.id, {
            content: [{ type: "text", text: "{\"assetId\":\"abc\"}" }],
        })));

        const result = await clientFor(fetch).call<unknown>("create_design_system_from_design_md", {});

        expect(result).toEqual({ assetId: "abc" });
    });

    test("reads the matching message out of an event stream", async () => {
        const stream = [
            "event: message",
            `data: ${rpc(99, structured({ other: true }))}`,
            "",
            "event: message",
            `data: ${rpc(1, structured({ projects: [] }))}`,
            "",
            "",
        ].join("\n");
        const { fetch } = fakeFetch(() => new Response(stream, { headers: { "content-type": "text/event-stream" } }));

        expect(await clientFor(fetch).call<unknown>("list_projects", {})).toEqual({ projects: [] });
    });

    test("fails when an event stream holds no answer to the request", async () => {
        const stream = `data: ${rpc(99, structured({}))}\n\n`;
        const { fetch } = fakeFetch(() => new Response(stream, { headers: { "content-type": "text/event-stream" } }));

        expect(await messageOf(clientFor(fetch).call("list_projects", {}))).toContain("no response for request 1");
    });

    test("names the tool and the server text when the result is an error", async () => {
        const { fetch } = fakeFetch((request) => json(rpc(request.body.id, {
            isError: true,
            content: [{ type: "text", text: "Request contains an invalid argument" }],
        })));

        const error = await clientFor(fetch).call("create_project", {}).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(StitchToolError);
        expect((error as Error).message).toBe("Stitch create_project failed: Request contains an invalid argument");
    });

    test("surfaces a JSON-RPC error message", async () => {
        const { fetch } = fakeFetch((request) => json(JSON.stringify({
            jsonrpc: "2.0",
            id: request.body.id,
            error: { code: -32602, message: "Invalid params" },
        })));

        const error = await clientFor(fetch).call("get_screen", {}).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(StitchToolError);
        expect((error as Error).message).toBe("Stitch get_screen failed: Invalid params");
    });

    test("reports the HTTP status and, for 429, the Retry-After value", async () => {
        const limited = fakeFetch(() => new Response("slow down", { status: 429, headers: { "Retry-After": "42" } }));
        const broken = fakeFetch(() => new Response("boom", { status: 500 }));

        const first = await messageOf(clientFor(limited.fetch).call("list_projects", {}));
        const second = await messageOf(clientFor(broken.fetch).call("list_projects", {}));

        expect(first).toBe("Stitch list_projects failed with HTTP 429 (Retry-After: 42)");
        expect(second).toBe("Stitch list_projects failed with HTTP 500");
    });

    test("turns a timeout and a dropped connection into transport errors", async () => {
        const timedOut = fakeFetch(() => {
            throw new DOMException("The operation timed out", "TimeoutError");
        });
        const dropped = fakeFetch(() => {
            throw new TypeError("fetch failed");
        });

        const first = await clientFor(timedOut.fetch).call("list_projects", {}, { timeoutMs: 2000 })
            .catch((caught: unknown) => caught);
        const second = await clientFor(dropped.fetch).call("list_projects", {}).catch((caught: unknown) => caught);

        expect(first).toBeInstanceOf(StitchTransportError);
        expect((first as Error).message).toBe("Stitch list_projects timed out after 2s");
        expect(second).toBeInstanceOf(StitchTransportError);
        expect((second as Error).message).toContain("fetch failed");
    });

    test("never lets an unexpected fetch failure pass as a transport error", async () => {
        const { fetch } = fakeFetch(() => {
            throw new RangeError("not a network problem");
        });

        const error = await clientFor(fetch).call("list_projects", {}).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(RangeError);
    });

    test("rejects a missing or blank key without echoing anything", () => {
        for (const apiKey of [undefined, "", "   "]) {
            expect(() => new StitchClient({ apiKey })).toThrow(new StitchError("STITCH_API_KEY is not set"));
        }
    });

    test("keeps the key out of every error message", async () => {
        const failures: Array<Promise<unknown>> = [
            clientFor(fakeFetch(() => new Response("", { status: 401 })).fetch).call("t", {}),
            clientFor(fakeFetch((request) => json(rpc(request.body.id, { isError: true, content: [{ text: "no" }] })))
                .fetch).call("t", {}),
            clientFor(fakeFetch(() => json("not json")).fetch).call("t", {}),
            clientFor(fakeFetch(() => {
                throw new TypeError("fetch failed");
            }).fetch).call("t", {}),
        ];

        for (const failure of failures) {
            expect(await messageOf(failure)).not.toContain(KEY);
        }
    });
});

describe("StitchClient downloads", () => {
    const file = { name: "projects/1/files/2" };

    test("fetches HTML through download_file by file name", async () => {
        const { fetch, seen } = fakeFetch((request) => {
            return json(rpc(request.body.id, structured({ html: "<h1>hi</h1>" })));
        });

        const html = await clientFor(fetch).downloadHtml({ ...file, downloadUrl: "https://stitch.test/never-used" });

        expect(html).toBe("<h1>hi</h1>");
        expect(seen).toHaveLength(1);
        expect(seen[0]?.init.method).toBe("POST");
        expect(seen[0]?.body.params).toEqual({ name: "download_file", arguments: { name: "projects/1/files/2" } });
    });

    test("decodes the base64 image of download_file", async () => {
        const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
        const { fetch } = fakeFetch((request) => json(rpc(request.body.id, structured({
            image: Buffer.from(bytes).toString("base64"),
            imageMetadata: { mimeType: "png" },
        }))));

        const image = await clientFor(fetch).downloadImage(file);

        expect(Array.from(image)).toEqual(Array.from(bytes));
    });

    test("fails when the expected field is missing from the result", async () => {
        const imageOnly = fakeFetch((request) => json(rpc(request.body.id, structured({ image: "AAAA" }))));
        const htmlOnly = fakeFetch((request) => json(rpc(request.body.id, structured({ html: "<p></p>" }))));

        expect(await messageOf(clientFor(imageOnly.fetch).downloadHtml(file)))
            .toBe("Stitch download_file returned no HTML for projects/1/files/2");
        expect(await messageOf(clientFor(htmlOnly.fetch).downloadImage(file)))
            .toBe("Stitch download_file returned no image for projects/1/files/2");
    });

    test("surfaces a download_file tool error without the key", async () => {
        const { fetch } = fakeFetch((request) => json(rpc(request.body.id, {
            isError: true,
            content: [{ text: "File not found" }],
        })));

        const message = await messageOf(clientFor(fetch).downloadHtml(file));

        expect(message).toBe("Stitch download_file failed: File not found");
        expect(message).not.toContain(KEY);
    });
});

describe("StitchClient project tools", () => {
    test("finds a project by exact title across pages", async () => {
        const pages = [
            { projects: [{ name: "projects/1", title: "other" }], nextPageToken: "next" },
            { projects: [{ name: "projects/2", title: "other" }, { name: "projects/3", title: "mine" }] },
        ];
        const { fetch, seen } = fakeFetch((request, count) => json(rpc(request.body.id, structured(pages[count - 1]))));

        const project = await clientFor(fetch).findProjectByTitle("mine");

        expect(project?.name).toBe("projects/3");
        expect(seen.map((entry) => entry.body.params.arguments)).toEqual([
            { pageSize: 100 },
            { pageSize: 100, pageToken: "next" },
        ]);
    });

    test("returns undefined when no title matches", async () => {
        const { fetch } = fakeFetch((request) => json(rpc(request.body.id, structured({
            projects: [{ name: "projects/1", title: "My App" }],
        }))));

        expect(await clientFor(fetch).findProjectByTitle("my app")).toBeUndefined();
    });

    test("sends only id and sourceScreen as the selected screen instance", async () => {
        const { fetch, seen } = fakeFetch((request) => json(rpc(request.body.id, structured({ assetId: "a1" }))));

        const instance = { id: "9", sourceScreen: "projects/1/screens/9", width: 390, height: 884 };

        await clientFor(fetch).createDesignSystemFromDesignMd("1", instance, "MOBILE");

        expect(seen[0]?.body.params.arguments).toEqual({
            projectId: "1",
            selectedScreenInstance: { id: "9", sourceScreen: "projects/1/screens/9" },
            deviceType: "MOBILE",
        });
    });
});

describe("StitchClient.generateScreens", () => {
    const screen = (id: string) => ({ id, name: `projects/1/screens/${id}`, title: id });

    test("collects the screens of every output component without listing the project first", async () => {
        const { fetch, seen } = fakeFetch((request) => json(rpc(request.body.id, structured({
            projectId: "1",
            outputComponents: [
                { design: { screens: [screen("a"), screen("b")] } },
                { text: "done" },
                { design: { screens: [screen("c")] } },
                { suggestion: "more" },
            ],
        }))));
        const client = clientFor(fetch);

        const generation = await client.generateScreens("generate_screen_from_text", { projectId: "1", prompt: "p" });

        expect(generation.screens.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
        expect(generation.notes).toEqual(["done"]);
        expect(generation.suggestions).toEqual(["more"]);
        expect(seen.map((entry) => entry.body.params.name)).toEqual(["generate_screen_from_text"]);
    });

    test("drops DOCUMENT screens and derives a missing id from the resource name", async () => {
        const { fetch } = fakeFetch((request) => json(rpc(request.body.id, structured({
            outputComponents: [{
                design: {
                    screens: [
                        { ...screen("doc"), screenType: "DOCUMENT" },
                        { name: "projects/1/screens/nameonly", screenType: "DESIGN" },
                        screen("plain"),
                    ],
                },
            }],
        }))));
        const client = clientFor(fetch);

        const generation = await client.generateScreens("generate_screen_from_text", { projectId: "1", prompt: "p" });

        expect(generation.screens.map((entry) => entry.id)).toEqual(["nameonly", "plain"]);
    });

    test("derives the id of a get_screen result from its name", async () => {
        const { fetch } = fakeFetch((request) => json(rpc(request.body.id, structured({
            name: "projects/1/screens/xyz",
            title: "Live shape",
        }))));

        const fetched = await clientFor(fetch).getScreen("projects/1/screens/xyz");

        expect(fetched.id).toBe("xyz");
    });

    test("explains a result that drew no screen, quoting what Stitch said", async () => {
        const answer = (components: unknown[]) => fakeFetch((request) => json(rpc(request.body.id, structured({
            outputComponents: components,
        }))));
        const withNotes = answer([
            { design: { screens: [{ ...screen("doc"), screenType: "DOCUMENT" }] } },
            { text: "I could not draw that." },
            { text: "Try a shorter prompt." },
        ]);
        const bare = answer([{ suggestion: "anything" }]);

        expect(await messageOf(clientFor(withNotes.fetch).generateScreens("edit_screens", { projectId: "1" })))
            .toBe("Stitch edit_screens returned no screens: I could not draw that. Try a shorter prompt.");
        expect(await messageOf(clientFor(bare.fetch).generateScreens("edit_screens", { projectId: "1" })))
            .toBe("Stitch edit_screens returned no screens");
    });

    test("never retries or polls when the answer is lost, and names the way to adopt the screen", async () => {
        const timedOut = fakeFetch(() => {
            throw new DOMException("timed out", "TimeoutError");
        });
        const dropped = fakeFetch(() => {
            throw new TypeError("fetch failed");
        });

        const first = await messageOf(clientFor(timedOut.fetch).generateScreens("generate_screen_from_text", {
            projectId: "77",
            prompt: "p",
        }));
        const second = await messageOf(clientFor(dropped.fetch).generateScreens("edit_screens", {
            projectId: "77",
            prompt: "p",
        }));

        expect(first).toBe(
            "Stitch generate_screen_from_text lost its answer (Stitch generate_screen_from_text timed out after 900s); "
            + "the generation may still finish in project 77. Do not rerun it: find the screen in Stitch and record "
            + "it with `ac stitch adopt <stem> <screenId>`.",
        );
        expect(second).toContain(
            "Stitch edit_screens lost its answer (Stitch edit_screens lost its connection: fetch failed)",
        );
        expect(second).toContain("project 77");
        expect(timedOut.seen).toHaveLength(1);
        expect(dropped.seen).toHaveLength(1);
        expect(first + second).not.toContain(KEY);
    });

    test("passes a server error through without the adopt advice", async () => {
        const { fetch, seen } = fakeFetch((request) => json(rpc(request.body.id, {
            isError: true,
            content: [{ text: "quota exceeded" }],
        })));

        const message = await messageOf(clientFor(fetch).generateScreens("generate_variants", {
            projectId: "1",
            prompt: "p",
        }));

        expect(message).toBe("Stitch generate_variants failed: quota exceeded");
        expect(seen).toHaveLength(1);
    });
});

describe("nodeFetch", () => {
    let server: Server | undefined;

    afterEach(async () => {
        server?.closeAllConnections();
        await new Promise((done) => server?.close(done) ?? done(undefined));
        server = undefined;
    });

    async function listen(handler: Parameters<typeof createServer>[1]): Promise<string> {
        server = createServer(handler);
        await new Promise<void>((ready) => server?.listen(0, "127.0.0.1", ready));
        return `http://127.0.0.1:${(server?.address() as AddressInfo).port}/mcp`;
    }

    test("sends the method, headers and body and returns the status, headers and body", async () => {
        const received: { method?: string; key?: string | string[]; body: string } = { body: "" };
        const url = await listen((request, response) => {
            received.method = request.method;
            received.key = request.headers["x-goog-api-key"];
            request.on("data", (chunk: Buffer) => void (received.body += chunk.toString()));
            request.on("end", () => {
                response.writeHead(429, { "Content-Type": "application/json", "Retry-After": "9" });
                response.end("{\"ok\":true}");
            });
        });

        const response = await nodeFetch(url, {
            method: "POST",
            headers: { "X-Goog-Api-Key": KEY },
            body: "{\"hello\":1}",
            signal: AbortSignal.timeout(5000),
        });

        expect(received).toEqual({ method: "POST", key: KEY, body: "{\"hello\":1}" });
        expect(response.status).toBe(429);
        expect(response.headers.get("retry-after")).toBe("9");
        expect(await response.json()).toEqual({ ok: true });
    });

    test("waits for a slow response while the signal allows it", async () => {
        const url = await listen((_request, response) => {
            setTimeout(() => response.end("late"), 150);
        });

        const response = await nodeFetch(url, { signal: AbortSignal.timeout(5000) });

        expect(await response.text()).toBe("late");
    });

    test("rejects with the timeout reason when the signal fires before the response", async () => {
        const url = await listen(() => undefined);

        const error = await nodeFetch(url, { signal: AbortSignal.timeout(50) }).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(Error);
        expect((error as Error).name).toBe("TimeoutError");
    });

    test("turns a timeout through the client into a lost-answer error", async () => {
        const url = await listen(() => undefined);
        const client = new StitchClient({ apiKey: KEY, endpoint: url });

        const error = await client.call("list_projects", {}, { timeoutMs: 50 }).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(StitchTransportError);
        expect((error as Error).message).toStartWith("Stitch list_projects timed out after");
    });

    test("rejects a refused connection as a TypeError", async () => {
        const url = await listen((_request, response) => response.end());
        await new Promise((done) => server?.close(done));
        server = undefined;

        const error = await nodeFetch(url).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(TypeError);
    });
});
