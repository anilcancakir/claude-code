import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Command } from "commander";
import type { FetchLike } from "./stitch-client.ts";
import { registerStitchCommands } from "./stitch-cli.ts";

const KEY = "sk-test-secret-key";
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

/** A handler result that makes the fake answer with an `isError` tool result. */
class ToolFailure {
    constructor(readonly text: string) {}
}

type Handler = (args: Record<string, unknown>) => unknown;

interface ToolCall {
    tool: string;
    args: Record<string, unknown>;
}

let root: string;
let calls: ToolCall[];
let handlers: Record<string, Handler>;
let output: string[];
let failures: string[];

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ac-stitch-cli-"));
    calls = [];
    handlers = {
        download_file: (args) => String(args.name).endsWith("-shot")
            ? { image: Buffer.from(PNG).toString("base64"), imageMetadata: { mimeType: "png" } }
            : { html: `<html>${String(args.name)}</html>` },
    };
    output = [];
    failures = [];
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

const fakeFetch: FetchLike = async (url, init = {}) => {
    expect(url).toBe("https://stitch.googleapis.com/mcp");
    expect(init.method).toBe("POST");
    const request = JSON.parse(String(init.body)) as {
        id: number;
        params: { name: string; arguments: Record<string, unknown> };
    };
    const tool = request.params.name;
    calls.push({ tool, args: request.params.arguments });
    const answer = handlers[tool]?.(request.params.arguments);
    const result = answer instanceof ToolFailure
        ? { isError: true, content: [{ type: "text", text: answer.text }] }
        : { structuredContent: answer, content: [{ type: "text", text: JSON.stringify(answer) }] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
        headers: { "content-type": "application/json" },
    });
};

async function stitch(
    args: string[],
    env: Record<string, string | undefined> = { STITCH_API_KEY: KEY },
): Promise<void> {
    const program = new Command();
    registerStitchCommands(program, {
        fetch: fakeFetch,
        env,
        stdout: (line) => void output.push(line),
        fail: (message) => void failures.push(message),
    });
    await program.parseAsync(["node", "ac", "stitch", ...args]);
}

function screenOf(id: string): Record<string, unknown> {
    return {
        id,
        name: `projects/42/screens/${id}`,
        title: `Screen ${id}`,
        htmlCode: { name: `projects/42/files/${id}-html` },
        screenshot: { name: `projects/42/files/${id}-shot` },
    };
}

function generated(...ids: string[]): unknown {
    return {
        projectId: "42",
        outputComponents: [
            { design: { screens: ids.map(screenOf) } },
            { text: "done" },
            { suggestion: "next" },
        ],
    };
}

function readState(): Record<string, unknown> {
    return JSON.parse(readFileSync(join(root, ".ac", "design", "stitch.json"), "utf8"));
}

function seedState(state: Record<string, unknown>): void {
    mkdirSync(join(root, ".ac", "design"), { recursive: true });
    writeFileSync(join(root, ".ac", "design", "stitch.json"), `${JSON.stringify(state, null, 2)}\n`);
}

function seedProject(): void {
    seedState({
        projectId: "42",
        title: "demo",
        designSystem: { assetId: "asset-1", designMdSha256: "abc" },
        screens: {
            home: {
                screenId: "s1",
                title: "Home",
                html: ".ac/design/stitch/home.html",
                png: ".ac/design/stitch/home.png",
            },
        },
    });
}

function toolsCalled(): string[] {
    return calls.map((call) => call.tool);
}

describe("ac stitch project", () => {
    test("reuses the stored project when Stitch still knows it", async () => {
        seedState({ projectId: "42", title: "demo", screens: {} });
        handlers.get_project = () => ({ name: "projects/42", title: "demo renamed" });

        await stitch(["project", "--dir", root]);

        expect(toolsCalled()).toEqual(["get_project"]);
        expect(calls[0]?.args).toEqual({ name: "projects/42" });
        expect(output).toEqual(["project 42 demo renamed (reused)", "design system: none"]);
        expect(readState().title).toBe("demo renamed");
    });

    test("falls back to an exact title match across two pages when the stored id is gone", async () => {
        seedState({
            projectId: "gone",
            title: basename(root),
            designSystem: { assetId: "stale", designMdSha256: "x" },
            screens: { home: { screenId: "s", title: "t", html: "h", png: "p" } },
        });
        handlers.get_project = () => new ToolFailure("Requested entity was not found");
        handlers.list_projects = (args) => args.pageToken === undefined
            ? { projects: [{ name: "projects/1", title: `${basename(root)} copy` }], nextPageToken: "page-2" }
            : { projects: [{ name: "projects/77", title: basename(root) }] };

        await stitch(["project", "--dir", root]);

        expect(toolsCalled()).toEqual(["get_project", "list_projects", "list_projects"]);
        expect(calls[2]?.args.pageToken).toBe("page-2");
        expect(output[0]).toBe(`project 77 ${basename(root)} (found)`);
        const state = readState();
        expect(state.projectId).toBe("77");
        expect(state.designSystem).toBeUndefined();
        expect(state.screens).toEqual({});
    });

    test("searches by the recorded title, not the folder name, when the stored id is gone", async () => {
        seedState({ projectId: "gone", title: "Tidewater", screens: {} });
        handlers.get_project = () => new ToolFailure("Requested entity was not found");
        handlers.list_projects = () => ({ projects: [{ name: "projects/9", title: "Tidewater" }] });

        await stitch(["project", "--dir", root]);

        expect(toolsCalled()).toEqual(["get_project", "list_projects"]);
        expect(output[0]).toBe("project 9 Tidewater (found)");
        expect(readState()).toMatchObject({ projectId: "9", title: "Tidewater" });
    });

    test("falls back to the folder name when no title is recorded or given", async () => {
        handlers.list_projects = () => ({ projects: [{ name: "projects/3", title: basename(root) }] });

        await stitch(["project", "--dir", root]);

        expect(output[0]).toBe(`project 3 ${basename(root)} (found)`);
    });

    test("prefers --title over the recorded title for the search", async () => {
        seedState({ projectId: "gone", title: "Old name", screens: {} });
        handlers.get_project = () => new ToolFailure("Requested entity was not found");
        handlers.list_projects = () => ({ projects: [{ name: "projects/5", title: "New name" }] });

        await stitch(["project", "--dir", root, "--title", "New name"]);

        expect(output[0]).toBe("project 5 New name (found)");
    });

    test("creates a project titled after --title when none matches", async () => {
        handlers.list_projects = () => ({ projects: [{ name: "projects/1", title: "unrelated" }] });
        handlers.create_project = () => ({ name: "projects/555", title: "Tidewater" });

        await stitch(["project", "--dir", root, "--title", "Tidewater"]);

        expect(toolsCalled()).toEqual(["list_projects", "create_project"]);
        expect(calls[1]?.args).toEqual({ title: "Tidewater" });
        expect(output[0]).toBe("project 555 Tidewater (created)");
        expect(readState()).toEqual({ projectId: "555", title: "Tidewater", screens: {} });
    });

    test("imports DESIGN.md only when its hash changes, sending the exact screen instance", async () => {
        const designMd = "# Tidewater\n";
        writeFileSync(join(root, "DESIGN.md"), designMd);
        handlers.list_projects = () => ({ projects: [] });
        handlers.create_project = () => ({ name: "projects/42", title: "demo" });
        handlers.get_project = () => ({ name: "projects/42", title: "demo" });
        handlers.upload_design_md = () => ({
            id: "inst",
            sourceScreen: "projects/42/screens/src",
            width: 390,
            height: 884,
        });
        handlers.create_design_system_from_design_md = () => ({ assetId: "asset-9" });

        await stitch(["project", "--dir", root, "--title", "demo", "--device", "MOBILE"]);

        const upload = calls.find((call) => call.tool === "upload_design_md");
        expect(upload?.args).toEqual({ projectId: "42", designMdBase64: Buffer.from(designMd).toString("base64") });
        expect(calls.find((call) => call.tool === "create_design_system_from_design_md")?.args).toEqual({
            projectId: "42",
            selectedScreenInstance: { id: "inst", sourceScreen: "projects/42/screens/src" },
            deviceType: "MOBILE",
        });
        expect(output).toEqual(["project 42 demo (created)", "design system: imported asset-9"]);
        expect(readState().designSystem).toEqual({
            assetId: "asset-9",
            designMdSha256: createHash("sha256").update(designMd).digest("hex"),
        });

        calls.length = 0;
        output.length = 0;
        await stitch(["project", "--dir", root]);
        expect(toolsCalled()).toEqual(["get_project"]);
        expect(output).toEqual(["project 42 demo (reused)", "design system: unchanged asset-9"]);

        writeFileSync(join(root, "DESIGN.md"), "# Tidewater v2\n");
        calls.length = 0;
        handlers.create_design_system_from_design_md = () => ({ assetId: "asset-10" });
        await stitch(["project", "--dir", root]);
        expect(toolsCalled()).toEqual(["get_project", "upload_design_md", "create_design_system_from_design_md"]);
        expect(readState().designSystem).toMatchObject({ assetId: "asset-10" });
    });

    test("skips the import with --no-design-md", async () => {
        writeFileSync(join(root, "DESIGN.md"), "# x\n");
        handlers.list_projects = () => ({ projects: [] });
        handlers.create_project = () => ({ name: "projects/1", title: "demo" });

        await stitch(["project", "--dir", root, "--title", "demo", "--no-design-md"]);

        expect(toolsCalled()).toEqual(["list_projects", "create_project"]);
        expect(output[1]).toBe("design system: none");
    });
});

describe("ac stitch generate", () => {
    test("writes the HTML and PNG, records the screen, and passes the design system", async () => {
        seedProject();
        handlers.generate_screen_from_text = () => generated("abc");

        await stitch(["generate", "booking", "--dir", root, "--prompt", "A booking screen", "--device", "MOBILE"]);

        const generate = calls.find((call) => call.tool === "generate_screen_from_text");
        expect(generate?.args).toEqual({
            projectId: "42",
            prompt: "A booking screen",
            deviceType: "MOBILE",
            designSystem: "assets/asset-1",
        });
        expect(toolsCalled()).not.toContain("list_screens");
        expect(output).toEqual([
            "booking abc .ac/design/stitch/booking.html .ac/design/stitch/booking.png",
            "stitch: done",
            "suggestion: next",
        ]);
        expect(readFileSync(join(root, ".ac/design/stitch/booking.html"), "utf8"))
            .toContain("projects/42/files/abc-html");
        expect(Array.from(readFileSync(join(root, ".ac/design/stitch/booking.png")))).toEqual(Array.from(PNG));
        expect(readState().screens).toMatchObject({
            booking: {
                screenId: "abc",
                title: "Screen abc",
                html: ".ac/design/stitch/booking.html",
                png: ".ac/design/stitch/booking.png",
            },
            home: { screenId: "s1" },
        });
        expect(calls.filter((call) => call.tool === "download_file").map((call) => call.args)).toEqual([
            { name: "projects/42/files/abc-html" },
            { name: "projects/42/files/abc-shot" },
        ]);
        expect(readFileSync(join(root, ".ac/design/stitch.json"), "utf8")).toEndWith("}\n");
    });

    test("names extra screens <stem>-2 and <stem>-3 and reads the prompt from a file", async () => {
        seedProject();
        writeFileSync(join(root, "prompt.md"), "From a file");
        handlers.generate_screen_from_text = () => generated("a", "b", "c");

        await stitch(["generate", "flow", "--dir", root, "--prompt-file", "prompt.md", "--model", "GEMINI_3_8_FLASH"]);

        expect(output.map((line) => line.split(" ")[0]).slice(0, 3)).toEqual(["flow", "flow-2", "flow-3"]);
        expect(calls.find((call) => call.tool === "generate_screen_from_text")?.args).toMatchObject({
            prompt: "From a file",
            modelId: "GEMINI_3_8_FLASH",
        });
        expect(existsSync(join(root, ".ac/design/stitch/flow-3.png"))).toBe(true);
    });

    test("needs a resolved project and a valid stem and prompt before it calls Stitch", async () => {
        await stitch(["generate", "home", "--dir", root, "--prompt", "p"]);
        seedProject();
        await stitch(["generate", "Bad_Stem", "--dir", root, "--prompt", "p"]);
        await stitch(["generate", "home", "--dir", root]);
        await stitch(["generate", "home", "--dir", root, "--prompt", "p", "--prompt-file", "x"]);
        await stitch(["generate", "home", "--dir", root, "--prompt-file", "../outside.md"]);

        expect(failures).toEqual([
            "No Stitch project on record: run `ac stitch project` first",
            "A stem must match ^[a-z0-9][a-z0-9-]*$, got \"Bad_Stem\"",
            "Pass exactly one of --prompt and --prompt-file",
            "Pass exactly one of --prompt and --prompt-file",
            "--prompt-file must name a file inside the project, got \"../outside.md\"",
        ]);
        expect(calls).toEqual([]);
    });

    test("does not list or retry when the answer is lost, and says how to adopt the screen", async () => {
        seedProject();
        handlers.generate_screen_from_text = () => {
            throw new DOMException("timed out", "TimeoutError");
        };

        await stitch(["generate", "slow", "--dir", root, "--prompt", "p"]);

        expect(toolsCalled()).toEqual(["generate_screen_from_text"]);
        expect(failures).toHaveLength(1);
        expect(failures[0]).toContain("lost its answer");
        expect(failures[0]).toContain("project 42");
        expect(failures[0]).toContain("ac stitch adopt <stem> <screenId>");
        expect(output).toEqual([]);
        expect(readState().screens).not.toHaveProperty("slow");
    });
});

describe("ac stitch adopt", () => {
    beforeEach(seedProject);

    test("records the screen, then downloads it", async () => {
        handlers.get_screen = () => ({ ...screenOf("lost1") });

        await stitch(["adopt", "recovered", "lost1", "--dir", root]);

        expect(toolsCalled()).toEqual(["get_screen", "download_file", "download_file"]);
        expect(calls[0]?.args).toEqual({ name: "projects/42/screens/lost1" });
        expect(output).toEqual(["recovered lost1 .ac/design/stitch/recovered.html .ac/design/stitch/recovered.png"]);
        expect(readState().screens).toMatchObject({ recovered: { screenId: "lost1", title: "Screen lost1" } });
        expect(readFileSync(join(root, ".ac/design/stitch/recovered.html"), "utf8")).toContain("lost1-html");
    });

    test("keeps the record when the download fails", async () => {
        handlers.get_screen = () => screenOf("lost2");
        handlers.download_file = () => new ToolFailure("File not found");

        await stitch(["adopt", "kept", "lost2", "--dir", root]);

        expect(failures).toEqual(["Stitch download_file failed: File not found"]);
        expect(readState().screens).toMatchObject({ kept: { screenId: "lost2" } });
    });

    test("fails for a screen Stitch does not know, a document screen, a bad id and a bad stem", async () => {
        handlers.get_screen = (args) => args.name === "projects/42/screens/doc"
            ? { name: "projects/42/screens/doc", screenType: "DOCUMENT" }
            : new ToolFailure("Requested entity was not found.");

        await stitch(["adopt", "ghost", "nope", "--dir", root]);
        await stitch(["adopt", "ghost", "doc", "--dir", root]);
        await stitch(["adopt", "ghost", "a/../b", "--dir", root]);
        await stitch(["adopt", "Bad_Stem", "x1", "--dir", root]);

        expect(failures).toEqual([
            "Stitch get_screen failed: Requested entity was not found.",
            "Screen doc is a DESIGN.md document, not a drawn screen",
            "A screen id must match ^[A-Za-z0-9_-]+$, got \"a/../b\"",
            "A stem must match ^[a-z0-9][a-z0-9-]*$, got \"Bad_Stem\"",
        ]);
        expect(readState().screens).not.toHaveProperty("ghost");
    });

    test("needs a project on record", async () => {
        rmSync(join(root, ".ac"), { recursive: true });

        await stitch(["adopt", "x", "y1", "--dir", root]);

        expect(failures).toEqual(["No Stitch project on record: run `ac stitch project` first"]);
    });
});

describe("ac stitch generate, what Stitch returns", () => {
    beforeEach(() => {
        seedProject();
    });

    test("skips DOCUMENT screens, derives a missing id from the name, and prints notes and suggestions", async () => {
        const { id: _dropped, ...withoutId } = screenOf("derived");
        handlers.generate_screen_from_text = () => ({
            outputComponents: [
                { design: { screens: [{ ...screenOf("canvas"), screenType: "DOCUMENT" }, withoutId] } },
                { text: "Here is\n  your   screen." },
                { suggestion: "Add a tide chart" },
                { suggestion: "Adjust the cards" },
            ],
        });

        await stitch(["generate", "home-2", "--dir", root, "--prompt", "p"]);

        expect(output).toEqual([
            "home-2 derived .ac/design/stitch/home-2.html .ac/design/stitch/home-2.png",
            "stitch: Here is your screen.",
            "suggestion: Add a tide chart",
            "suggestion: Adjust the cards",
        ]);
        expect(readState().screens).toMatchObject({ "home-2": { screenId: "derived" } });
        expect(existsSync(join(root, ".ac/design/stitch/home-2-2.html"))).toBe(false);
    });

    test("records the screen in stitch.json even when the download fails, and pull recovers it", async () => {
        handlers.generate_screen_from_text = () => generated("kept");
        handlers.download_file = () => new ToolFailure("File not found");

        await stitch(["generate", "fresh", "--dir", root, "--prompt", "p"]);

        expect(failures).toEqual(["Stitch download_file failed: File not found"]);
        expect(output).toEqual([]);
        expect(readState().screens).toMatchObject({
            fresh: {
                screenId: "kept",
                title: "Screen kept",
                html: ".ac/design/stitch/fresh.html",
                png: ".ac/design/stitch/fresh.png",
            },
        });
        expect(existsSync(join(root, ".ac/design/stitch/fresh.html"))).toBe(false);

        const { id: _omitted, ...liveShape } = screenOf("kept");
        handlers.get_screen = () => liveShape;
        handlers.download_file = (args) => String(args.name).endsWith("-shot")
            ? { image: Buffer.from(PNG).toString("base64") }
            : { html: "<p>recovered</p>" };
        failures.length = 0;

        await stitch(["pull", "fresh", "--dir", root]);

        expect(failures).toEqual([]);
        expect(output[0]).toBe("fresh kept .ac/design/stitch/fresh.html .ac/design/stitch/fresh.png");
        expect(readFileSync(join(root, ".ac/design/stitch/fresh.html"), "utf8")).toBe("<p>recovered</p>");
    });

    test("reads the file names from get_screen when a screen came without them", async () => {
        handlers.generate_screen_from_text = () => ({
            outputComponents: [{ design: { screens: [{ id: "bare", name: "projects/42/screens/bare" }] } }],
        });
        handlers.get_screen = () => screenOf("bare");

        await stitch(["generate", "bare", "--dir", root, "--prompt", "p"]);

        expect(toolsCalled()).toEqual([
            "generate_screen_from_text",
            "get_screen",
            "download_file",
            "download_file",
        ]);
        expect(output[0]).toBe("bare bare .ac/design/stitch/bare.html .ac/design/stitch/bare.png");
    });

    test("reports a result with no drawn screen and writes nothing", async () => {
        handlers.generate_screen_from_text = () => ({
            outputComponents: [
                { design: { screens: [{ ...screenOf("canvas"), screenType: "DOCUMENT" }] } },
                { text: "I need more detail." },
            ],
        });

        await stitch(["generate", "nothing", "--dir", root, "--prompt", "p"]);

        expect(failures).toEqual(["Stitch generate_screen_from_text returned no screens: I need more detail."]);
        expect(readState().screens).not.toHaveProperty("nothing");
    });
});

describe("ac stitch variants, edit, pull and upload", () => {
    test("variants name screens <stem>-v1.. and send the variant options", async () => {
        seedProject();
        handlers.generate_variants = () => generated("v-a", "v-b");

        await stitch([
            "variants", "home", "--dir", root, "--prompt", "bolder", "--count", "2", "--range", "REIMAGINE",
            "--aspect", "LAYOUT", "--aspect", "COLOR_SCHEME",
        ]);

        expect(calls.find((call) => call.tool === "generate_variants")?.args).toEqual({
            projectId: "42",
            selectedScreenIds: ["s1"],
            prompt: "bolder",
            variantOptions: { variantCount: 2, creativeRange: "REIMAGINE", aspects: ["LAYOUT", "COLOR_SCHEME"] },
        });
        expect(output.map((line) => line.split(" ")[0]).slice(0, 2)).toEqual(["home-v1", "home-v2"]);
        expect(readState().screens).toMatchObject({ home: { screenId: "s1" }, "home-v1": { screenId: "v-a" } });
    });

    test("variants default to three EXPLORE variants and reject a bad count", async () => {
        seedProject();
        handlers.generate_variants = () => generated("v");

        await stitch(["variants", "home", "--dir", root, "--prompt", "p"]);
        await stitch(["variants", "home", "--dir", root, "--prompt", "p", "--count", "9"]);

        expect(calls.find((call) => call.tool === "generate_variants")?.args.variantOptions)
            .toEqual({ variantCount: 3, creativeRange: "EXPLORE" });
        expect(failures).toEqual(["--count must be an integer from 1 to 5"]);
    });

    test("edit replaces the stem's files and screen id", async () => {
        seedProject();
        handlers.edit_screens = () => generated("edited");

        await stitch(["edit", "home", "--dir", root, "--prompt", "tighten"]);

        expect(calls.find((call) => call.tool === "edit_screens")?.args).toEqual({
            projectId: "42",
            selectedScreenIds: ["s1"],
            prompt: "tighten",
        });
        expect(output).toEqual([
            "home edited .ac/design/stitch/home.html .ac/design/stitch/home.png",
            "stitch: done",
            "suggestion: next",
        ]);
        expect(readState().screens).toMatchObject({ home: { screenId: "edited" } });
    });

    test("edit refuses a stem that is not on record", async () => {
        seedProject();

        await stitch(["edit", "ghost", "--dir", root, "--prompt", "p"]);

        expect(failures).toEqual(["No screen \"ghost\" on record in .ac/design/stitch.json"]);
        expect(calls).toEqual([]);
    });

    test("pull re-downloads through get_screen", async () => {
        seedProject();
        handlers.get_screen = () => screenOf("s1");

        await stitch(["pull", "home", "--dir", root]);

        expect(calls[0]).toEqual({ tool: "get_screen", args: { name: "projects/42/screens/s1" } });
        expect(toolsCalled()).toEqual(["get_screen", "download_file", "download_file"]);
        expect(output).toEqual(["home s1 .ac/design/stitch/home.html .ac/design/stitch/home.png"]);
        expect(readFileSync(join(root, ".ac/design/stitch/home.html"), "utf8")).toContain("s1-html");
    });

    test("upload sends base64 with a mask matching the files given", async () => {
        seedProject();
        mkdirSync(join(root, "out"));
        writeFileSync(join(root, "out", "home.html"), "<p>edited</p>");
        writeFileSync(join(root, "out", "home.png"), PNG);
        handlers.update_screen = () => ({});

        await stitch(["upload", "home", "--dir", root, "--html", "out/home.html"]);
        await stitch(["upload", "home", "--dir", root, "--html", "out/home.html", "--png", "out/home.png"]);
        await stitch(["upload", "home", "--dir", root, "--html", "../elsewhere.html"]);

        expect(calls[0]?.args).toEqual({
            name: "projects/42/screens/s1",
            htmlCodeBase64: Buffer.from("<p>edited</p>").toString("base64"),
            updateMask: ["html_code"],
        });
        expect(calls[1]?.args).toEqual({
            name: "projects/42/screens/s1",
            htmlCodeBase64: Buffer.from("<p>edited</p>").toString("base64"),
            screenshotBase64: Buffer.from(PNG).toString("base64"),
            updateMask: ["html_code", "screenshot"],
        });
        expect(failures).toEqual(["--html must name a file inside the project, got \"../elsewhere.html\""]);
    });
});

describe("ac stitch status", () => {
    test("reports the key without calling Stitch when it is not set", async () => {
        await stitch(["status", "--dir", root], {});

        expect(output).toEqual(["key: not set", "project: none", "design system: none", "screens: 0"]);
        expect(calls).toEqual([]);
    });

    test("proves the key with one list_projects read and summarises the state", async () => {
        seedProject();
        handlers.list_projects = () => ({ projects: [] });

        await stitch(["status", "--dir", root]);

        expect(calls).toEqual([{ tool: "list_projects", args: { pageSize: 1 } }]);
        expect(output).toEqual(["key: set", "api: ok", "project: 42 (demo)", "design system: asset-1", "screens: 1"]);
    });
});

describe("secrecy", () => {
    test("the key never reaches the output, a failure message or the state file", async () => {
        seedProject();
        handlers.generate_screen_from_text = () => new ToolFailure("quota exceeded");
        handlers.list_projects = () => ({ projects: [] });
        handlers.get_screen = () => screenOf("s1");

        await stitch(["generate", "boom", "--dir", root, "--prompt", "p"]);
        await stitch(["status", "--dir", root]);
        await stitch(["pull", "home", "--dir", root]);
        await stitch(["status", "--dir", root], {});
        handlers.download_file = () => new ToolFailure("File not found");
        await stitch(["pull", "home", "--dir", root]);

        expect(failures).toEqual([
            "Stitch generate_screen_from_text failed: quota exceeded",
            "Stitch download_file failed: File not found",
        ]);
        const everything = [...output, ...failures, readFileSync(join(root, ".ac/design/stitch.json"), "utf8")];
        expect(everything.join("\n")).not.toContain(KEY);
    });
});
