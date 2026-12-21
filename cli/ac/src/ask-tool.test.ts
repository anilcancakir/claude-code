import { expect, test } from "bun:test";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import type { ElicitRequestFormParams, ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { ASK_TIMEOUT_MS, buildAskRequest, runAsk } from "./ask-tool.ts";

const ROUTE = {
    question: "Which route should the port take?",
    header: "Route",
    options: [
        {
            label: "Generator (Recommended)",
            description: "One source, generated Kiro files.",
        },
        {
            label: "Hand-written copy",
            description: "Kiro files written by hand.",
        },
    ],
};

const SKILLS = {
    question: "Which skills should it carry?",
    multiSelect: true,
    options: [
        { label: "commit" },
        { label: "github-cli" },
        { label: "qa" },
    ],
};

const ARGS = { questions: [ROUTE, SKILLS] };

function textOf(result: Awaited<ReturnType<typeof runAsk>>): string {
    const first = result.content[0];

    return first !== undefined && first.type === "text" ? first.text : "";
}

test("buildAskRequest sends every question as one field of a single form", () => {
    const request = buildAskRequest([
        { ...ROUTE, multiSelect: false },
        { ...SKILLS, header: undefined },
    ]);

    expect(request.mode).toBe("form");
    expect(request.message).toContain("1. Which route should the port take?");
    expect(request.message).toContain("   - Generator (Recommended): One source, generated Kiro files.");
    expect(request.message).toContain("2. Which skills should it carry? (pick any)");
    expect(request.requestedSchema.properties["q1"]).toMatchObject({
        type: "string",
        title: "Route",
        enum: [
            "Generator (Recommended)",
            "Hand-written copy",
        ],
    });
    expect(request.requestedSchema.properties["q2"]).toBeUndefined();
    expect(request.requestedSchema.properties["q2_1"]).toEqual({
        type: "boolean",
        title: "Question 2: commit",
        description: "Which skills should it carry?",
    });
    expect(request.requestedSchema.properties["q2_3"]).toMatchObject({
        type: "boolean",
        title: "Question 2: qa",
    });
    expect(request.requestedSchema.properties["note"]).toMatchObject({ type: "string" });
    expect(request.requestedSchema.required ?? []).toEqual([]);
});

test("runAsk returns every answer of the round in one result", async () => {
    const result = await runAsk(ARGS, async () => ({
        action: "accept",
        content: {
            q1: "Hand-written copy",
            q2_1: true,
            q2_2: false,
            q2_3: true,
        },
    }));

    expect(result.isError).toBeUndefined();
    expect(textOf(result)).toBe([
        "The user answered:",
        "1. Which route should the port take? -> \"Hand-written copy\"",
        "2. Which skills should it carry? -> \"commit\", \"qa\"",
    ].join("\n"));
});

test("runAsk marks an unanswered question and passes the note on", async () => {
    const result = await runAsk(ARGS, async () => ({
        action: "accept",
        content: {
            q1: "Generator (Recommended)",
            note: "Keep it small",
        },
    }));

    expect(textOf(result)).toContain("2. Which skills should it carry? -> (no answer)");
    expect(textOf(result)).toContain("Note from the user: \"Keep it small\"");
});

test("runAsk tells the model to ask in plain text when the form is cancelled, as in a headless run", async () => {
    const result = await runAsk(ARGS, async () => ({ action: "cancel" }));

    expect(textOf(result)).toContain("No answer");
    expect(textOf(result)).toContain("in one message");
});

test("runAsk treats an accepted empty form as no answer", async () => {
    const result = await runAsk(ARGS, async () => ({
        action: "accept",
        content: {},
    }));

    expect(textOf(result)).toContain("No answer");
});

test("runAsk reports declined questions as declined", async () => {
    const result = await runAsk(ARGS, async () => ({ action: "decline" }));

    expect(textOf(result)).toContain("declined");
});

test("runAsk proceeds on the first options when the user does not answer in time", async () => {
    const result = await runAsk(ARGS, async () => {
        throw new McpError(-32001, "Request timed out");
    });

    expect(textOf(result)).toContain("first option of each question");
    expect(textOf(result)).toContain(`${ASK_TIMEOUT_MS / 60_000} minutes`);
});

test("runAsk falls back to plain text when the host cannot show a form", async () => {
    for (const error of [
        new McpError(-32603, "Client does not support form elicitation."),
        new Error("Client does not support form elicitation."),
    ]) {
        const result = await runAsk(ARGS, async () => {
            throw error;
        });

        expect(result.isError).toBeUndefined();
        expect(textOf(result)).toContain("plain text");
    }
});

test("runAsk passes the long timeout and the whole round to one elicitation", async () => {
    const seen: Array<{ request: ElicitRequestFormParams; timeoutMs: number }> = [];

    await runAsk(ARGS, async (request, timeoutMs): Promise<ElicitResult> => {
        seen.push({ request, timeoutMs });

        return { action: "cancel" };
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.timeoutMs).toBe(ASK_TIMEOUT_MS);
    expect(Object.keys(seen[0]?.request.requestedSchema.properties ?? {})).toEqual([
        "q1",
        "q2_1",
        "q2_2",
        "q2_3",
        "note",
    ]);
});

test("runAsk rejects a malformed round", async () => {
    const elicit = async (): Promise<ElicitResult> => ({ action: "cancel" });
    const bad = [
        {},
        { questions: [] },
        { questions: [ROUTE, ROUTE, ROUTE, ROUTE, ROUTE] },
        { questions: [{ options: ROUTE.options }] },
        { questions: [{ question: "Q?", options: [ROUTE.options[0]] }] },
        { questions: [{ question: "Q?", options: [{ label: "" }, { label: "B" }] }] },
    ];

    for (const args of bad) {
        await expect(runAsk(args, elicit)).rejects.toBeInstanceOf(McpError);
    }
});
