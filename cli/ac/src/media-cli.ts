import { text as readText } from "node:stream/consumers";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Argument } from "commander";
import type { Command } from "commander";
import { IMAGE_TOOL_NAME } from "./image-result.ts";
import { createProxy } from "./mcp.ts";
import type { ProxyOptions } from "./mcp.ts";
import { describeFailure, MEDIA_RESULT_TOOL_NAME, MUSIC_TOOL_NAME, VIDEO_TOOL_NAME } from "./media-result.ts";
import { AC_VERSION } from "./version.ts";

const MEDIA_TOOLS: readonly string[] = [
    IMAGE_TOOL_NAME,
    VIDEO_TOOL_NAME,
    MUSIC_TOOL_NAME,
    MEDIA_RESULT_TOOL_NAME,
];

/**
 * Above the proxy's own limits (ten minutes of polling, then five of download), so the proxy always gives its own
 * answer, with the handle in it, before this client gives up.
 */
const CALL_TIMEOUT_MS = 20 * 60 * 1000;

const MEDIA_HELP = `
Takes the arguments of the MCP tool of the same name as one JSON object on stdin, waits for the file and prints
its path. Made for the Bash tool with run_in_background: true:

  ac-media generate_video <<'EOF'
  {"prompt": "Generate a video: a paper boat drifts down a rainy street", "duration_seconds": 6}
  EOF

Exit code: 0 printed, 1 the call failed, 2 unusable input. A failed render counts against the quota too, so do not
repeat one unasked. When the output names a handle, media_result collects it: {"handle": "<handle>"}.`;

export interface MediaIo {
    write: (line: string) => void;
    writeError: (line: string) => void;
}

/** Registers `ac media`, which plugins/ac/bin/ac-media calls. */
export function registerMediaCommands(program: Command): void {
    program
        .command("media")
        .description("Generate an image, video or track from JSON arguments on stdin and print the saved path.")
        .addArgument(new Argument("<tool>", "the MCP tool to run").choices(MEDIA_TOOLS))
        .showHelpAfterError()
        // Commander exits 1 on a usage error, which here means the call failed.
        .exitOverride((error): never => process.exit(error.exitCode === 0 ? 0 : 2))
        .addHelpText("after", MEDIA_HELP)
        .action(async (tool: string): Promise<void> => {
            const input = process.stdin.isTTY ? "" : await readText(process.stdin);

            process.exitCode = await runMedia(tool, input, {}, {
                write: (line): void => {
                    process.stdout.write(`${line}\n`);
                },
                writeError: (line): void => {
                    process.stderr.write(`${line}\n`);
                },
            });
        });
}

/**
 * Runs one media tool through the proxy server in this process, so the shell gets the same reference pictures,
 * defaults, waiting and download as the MCP tool. A picture is printed as its path only.
 *
 * @returns 0, 1 when the call failed, or 2 when `input` is not one JSON object.
 */
export async function runMedia(
    tool: string,
    input: string,
    options: ProxyOptions,
    io: MediaIo,
): Promise<number> {
    const args = parseArguments(input);
    if (args === undefined) {
        io.writeError(`${tool} takes its arguments as one JSON object on stdin; run \`ac-media --help\` for the form`);

        return 2;
    }

    const proxy = createProxy({ ...options, collectsByCommand: true });
    const client = new Client(
        { name: "ac-media", version: AC_VERSION },
        { capabilities: {} },
    );
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();

    try {
        await proxy.server.connect(serverSide);
        await client.connect(clientSide);
        // The proxy learns from the listing whether the remote takes a model, and sends its default only then.
        await client.listTools();

        const result = await client.callTool(
            { name: tool, arguments: args },
            undefined,
            { timeout: CALL_TIMEOUT_MS },
        ) as CallToolResult;
        const failed = result.isError === true;

        for (const block of result.content) {
            if (block.type === "text") {
                (failed ? io.writeError : io.write)(block.text);
            }
        }

        return failed ? 1 : 0;
    } catch (err) {
        io.writeError(describeFailure(err));

        return 1;
    } finally {
        await client.close();
        await proxy.close();
    }
}

function parseArguments(input: string): Record<string, unknown> | undefined {
    let parsed: unknown;
    try {
        parsed = JSON.parse(input);
    } catch {
        return undefined;
    }

    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : undefined;
}
