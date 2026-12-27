import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { runMedia } from "./media-cli.ts";

// Bearer-free: a local streamable-HTTP remote answers the way kodizm's media Tools do.

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 7, 7]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

interface RpcMessage {
    id?: number;
    method: string;
    params: Record<string, unknown>;
}

let calls: Array<[string, unknown]>;
let saved: string[];
let trackPath: string;
let remote: ReturnType<typeof Bun.serve>;

/** What one tool answers: a queued handle, a finished link or a refusal. */
function answerFor(name: string, origin: string): { isError?: boolean; text: string } {
    switch (name) {
        case "generate_music":
            return { text: "The track is now generating in the background.\n\nhandle: 0b7e-42\n" };
        case "media_result":
            return { text: JSON.stringify({ status: "done", url: `${origin}${trackPath}`, mime: "audio/mpeg" }) };
        case "generate_image":
            return { text: JSON.stringify({ output: { image_url: `${origin}/boat.png` } }) };
        default:
            return { isError: true, text: "The hourly video quota is used up." };
    }
}

beforeEach(() => {
    calls = [];
    saved = [];
    trackPath = "/track.mp3";
    remote = Bun.serve({
        port: 0,
        async fetch(request) {
            const { origin, pathname } = new URL(request.url);
            if (pathname === "/track.mp3") {
                return new Response(MP3, { headers: { "content-type": "audio/mpeg" } });
            }
            if (pathname === "/boat.png") {
                return new Response(PNG, { headers: { "content-type": "image/png" } });
            }
            if (request.method !== "POST") {
                return new Response(null, { status: 405 });
            }

            const message = await request.json() as RpcMessage;
            if (message.id === undefined) {
                return new Response(null, { status: 202 });
            }
            if (message.method === "initialize") {
                return Response.json({
                    jsonrpc: "2.0",
                    id: message.id,
                    result: {
                        protocolVersion: message.params["protocolVersion"],
                        capabilities: { tools: {} },
                        serverInfo: { name: "fake-kodizm", version: "0.0.0" },
                    },
                });
            }

            if (message.method === "tools/list") {
                const inputSchema = { type: "object", properties: { prompt: {}, model: {} } };

                return Response.json({
                    jsonrpc: "2.0",
                    id: message.id,
                    result: { tools: [{ name: "generate_image", inputSchema }] },
                });
            }

            const name = message.params["name"] as string;
            calls.push([name, message.params["arguments"]]);
            const { isError, text } = answerFor(name, origin);

            return Response.json({
                jsonrpc: "2.0",
                id: message.id,
                result: { isError, content: [{ type: "text", text }] },
            });
        },
    });
});

afterEach(async () => {
    await remote.stop(true);
    for (const file of saved) {
        rmSync(file, { force: true });
    }
});

async function run(tool: string, input: string, token = "kdz-dummy"): Promise<{
    code: number;
    out: string;
    err: string;
}> {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runMedia(tool, input, { token, url: `http://127.0.0.1:${remote.port}/mcp` }, {
        write: (line) => out.push(line),
        writeError: (line) => err.push(line),
    });
    const file = / saved to (\S+) \(/.exec(out.join("\n"))?.[1];
    if (file !== undefined) {
        saved.push(file);
    }

    return { code, out: out.join("\n"), err: err.join("\n") };
}

test("a queued track is waited for and its saved path printed", async () => {
    const { code, out, err } = await run("generate_music", "{\"prompt\": \"a jazz loop\"}");

    expect(err).toBe("");
    expect(code).toBe(0);
    expect(calls).toEqual([
        ["generate_music", { prompt: "a jazz loop" }],
        ["media_result", { handle: "0b7e-42" }],
    ]);
    expect(out).toContain(".mp3");
    expect(new Uint8Array(readFileSync(saved[0] ?? ""))).toEqual(MP3);
});

test("a picture gets the default model and is printed as its path, never as bytes", async () => {
    const { code, out } = await run("generate_image", "{\"prompt\": \"a paper boat\"}");

    expect(code).toBe(0);
    expect(calls).toEqual([
        ["generate_image", { prompt: "a paper boat", model: "neon" }],
    ]);
    expect(existsSync(saved[0] ?? "")).toBe(true);
    expect(out).not.toContain(Buffer.from(PNG).toString("base64"));
});

test("a refused render exits 1 with the remote's own words on stderr", async () => {
    const { code, out, err } = await run("generate_video", "{\"prompt\": \"a boat\"}");

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("The hourly video quota is used up.");
});

test("a finished render that fails to download exits 1 with the command that collects it again", async () => {
    trackPath = "/gone.mp3";
    const { code, err } = await run("generate_music", "{\"prompt\": \"a jazz loop\"}");

    expect(code).toBe(1);
    expect(err).toContain("ac-media media_result <<'EOF'\n{\"handle\": \"0b7e-42\"}\nEOF");
});

test("a missing bearer exits 1 and names the variable to set", async () => {
    const { code, err } = await run("generate_video", "{\"prompt\": \"a boat\"}", "");

    expect(code).toBe(1);
    expect(err).toContain("KODIZM_MCP_TOKEN");
    expect(calls).toEqual([]);
});

test("input that is not one JSON object exits 2 before anything reaches the remote", async () => {
    for (const input of ["", "a paper boat", "[1]", "null"]) {
        const { code, err } = await run("generate_image", input);

        expect(code).toBe(2);
        expect(err).toContain("JSON object");
    }
    expect(calls).toEqual([]);
});

test("on Claude Code the MCP tool returns before the render is done, with the command that waits", async () => {
    const client = new Client({ name: "test-client", version: "0.0.0" }, { capabilities: {} });
    await client.connect(new StdioClientTransport({
        command: "bun",
        args: ["run", `${import.meta.dir}/index.ts`, "mcp"],
        env: {
            PATH: process.env["PATH"] ?? "",
            KODIZM_MCP_TOKEN: "kdz-dummy",
            KODIZM_MCP_URL: `http://127.0.0.1:${remote.port}/mcp`,
        },
    }));

    try {
        const result = await client.callTool({
            name: "generate_music",
            arguments: { prompt: "a jazz loop" },
        }) as CallToolResult;
        const text = result.content[0]?.type === "text" ? result.content[0].text : "";

        // No poll was made: the call did not wait.
        expect(calls).toEqual([["generate_music", { prompt: "a jazz loop" }]]);
        expect(text).toContain("run_in_background: true");

        const command = /^ac-media (\S+) <<'EOF'\n(.*)\nEOF$/m.exec(text);
        const { code } = await run(command?.[1] ?? "", command?.[2] ?? "");
        expect(code).toBe(0);
        expect(new Uint8Array(readFileSync(saved[0] ?? ""))).toEqual(MP3);
    } finally {
        await client.close();
    }
}, 30_000);
