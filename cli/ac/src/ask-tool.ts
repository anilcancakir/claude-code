import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type {
    CallToolResult,
    ElicitRequestFormParams,
    ElicitResult,
    PrimitiveSchemaDefinition,
    Tool,
} from "@modelcontextprotocol/sdk/types.js";

/**
 * The `ask` tool: Claude Code's AskUserQuestion for hosts without one. Kiro CLI renders an MCP elicitation form
 * in its interactive UI and answers a headless run's form with `cancel`, so the tool sends one to four questions
 * as a single form (one field per question) and returns every answer in one result: one model turn for a round
 * of questions, not one per question. Served only to the `kiro` client.
 */

/** Wire name for the tool, also used by `mcp.ts`'s dispatch branch. */
export const ASK_TOOL_NAME = "ask" as const;

/**
 * How long the form waits for the user. The SDK's 60 s request default would cancel a question the user is
 * still reading; past this bound the model goes on with the recommended options. It stays under Kiro's
 * 30 minute request timeout, so the answer reaches the model before Kiro abandons the call.
 */
export const ASK_TIMEOUT_MS = 25 * 60_000;

/** Upper bound on questions per call, as in Claude Code. */
const MAX_QUESTIONS = 4;

/** One answer the user can pick. */
export interface AskOption {
    label: string;
    description?: string;
}

/** One question of an `ask` call. */
export interface AskQuestion {
    question: string;
    header?: string;
    options: AskOption[];
    multiSelect: boolean;
}

/** Sends one elicitation form and resolves with the user's answer. */
export type Elicit = (request: ElicitRequestFormParams, timeoutMs: number) => Promise<ElicitResult>;

export const ASK_TOOL_DEFINITION: Tool = {
    name: ASK_TOOL_NAME,
    description: "Ask the user one to four decisions only they can make, in one form, and get every answer back "
        + "in one result. Put all the questions of a round in a single call. Put your recommendation first in "
        + "each question and end its label with \"(Recommended)\"; each option's description carries the "
        + "concrete consequence. The user can also add a note in their own words. Finish every part of the work "
        + "that does not depend on the answers before calling it. Through tool_call, pass arguments as a JSON "
        + "object ({\"questions\": [...]}), never as a JSON-encoded string, which the host rejects.",
    inputSchema: {
        type: "object",
        properties: {
            questions: {
                type: "array",
                minItems: 1,
                maxItems: MAX_QUESTIONS,
                items: {
                    type: "object",
                    properties: {
                        question: {
                            type: "string",
                            description: "The complete question, ending with a question mark.",
                        },
                        header: {
                            type: "string",
                            description: "A short label for the field, at most 12 characters.",
                        },
                        options: {
                            type: "array",
                            minItems: 2,
                            maxItems: 4,
                            items: {
                                type: "object",
                                properties: {
                                    label: {
                                        type: "string",
                                        description: "The choice as the user sees it, one to five words.",
                                    },
                                    description: {
                                        type: "string",
                                        description: "What picking it means: the artifact, value or consequence.",
                                    },
                                },
                                required: ["label"],
                            },
                        },
                        multiSelect: {
                            type: "boolean",
                            description: "True when several options can be picked together.",
                        },
                    },
                    required: [
                        "question",
                        "options",
                    ],
                },
            },
        },
        required: ["questions"],
    },
};

/** Build the form: the questions and option descriptions in the message, one picker field per question. */
export function buildAskRequest(questions: AskQuestion[]): ElicitRequestFormParams {
    const properties: Record<string, PrimitiveSchemaDefinition> = {};
    const lines: string[] = [];

    questions.forEach((q, index) => {
        const labels = q.options.map((option) => option.label);
        const title = q.header ?? `Question ${index + 1}`;

        lines.push(`${index + 1}. ${q.question}${q.multiSelect ? " (pick any)" : ""}`);
        for (const option of q.options) {
            lines.push(option.description === undefined
                ? `   - ${option.label}`
                : `   - ${option.label}: ${option.description}`);
        }

        if (!q.multiSelect) {
            properties[fieldName(index)] = {
                type: "string",
                title,
                description: q.question,
                enum: labels,
            };

            return;
        }

        // Kiro 3.10 does not draw an array (multi-select) field, so each option is its own checkbox.
        labels.forEach((label, optionIndex) => {
            properties[fieldName(index, optionIndex)] = {
                type: "boolean",
                title: `${title}: ${label}`,
                description: q.question,
            };
        });
    });

    properties["note"] = {
        type: "string",
        title: "Note",
        description: "Optional: your own answer or anything to add.",
    };

    return {
        mode: "form",
        message: lines.join("\n"),
        requestedSchema: {
            type: "object",
            properties,
            required: [],
        },
    };
}

/**
 * Ask the questions and render the answers for the model. A thrown elicitation is not a failure the model
 * should see: past the long timeout the turn goes on with the recommended options, and a host that rejects
 * the form gets the same plain-text fallback as a cancelled form.
 */
export async function runAsk(rawArgs: unknown, elicit: Elicit): Promise<CallToolResult> {
    const questions = parseQuestions(rawArgs);

    let result: ElicitResult;
    try {
        result = await elicit(buildAskRequest(questions), ASK_TIMEOUT_MS);
    } catch (err) {
        // The SDK refuses a form to a client without elicitation support with a plain Error, and a transport
        // failure arrives as an McpError; either way the model asks in plain text instead.
        if (!(err instanceof McpError) || err.code !== ErrorCode.RequestTimeout) {
            return textResult(NO_FORM);
        }

        return textResult(`No answer within ${ASK_TIMEOUT_MS / 60_000} minutes. Proceed with the first option `
            + "of each question and state those assumptions in your reply.");
    }

    return textResult(describeAnswers(questions, result));
}

const NO_FORM = "No answer: the form was cancelled or this session cannot show one (a headless run). Ask all the "
    + "questions in plain text in one message, each with its numbered options, and end your turn.";

function describeAnswers(questions: AskQuestion[], result: ElicitResult): string {
    if (result.action === "decline") {
        return "The user declined to answer. Do not ask again; continue without these decisions or end the turn "
            + "and say what is blocked.";
    }

    const content = result.action === "accept" ? result.content ?? {} : {};
    const answers = questions.map((q, index) => q.multiSelect
        ? quote(q.options.map((option) => option.label).filter((_, k) => content[fieldName(index, k)] === true))
        : quote([stringField(content[fieldName(index)])].filter((label): label is string => label !== undefined)));
    const note = stringField(content["note"]);
    if (answers.every((answer) => answer === undefined) && note === undefined) {
        return NO_FORM;
    }

    const lines = questions.map((q, index) => `${index + 1}. ${q.question} -> ${answers[index] ?? "(no answer)"}`);
    if (note !== undefined) {
        lines.push(`Note from the user: "${note}"`);
    }

    return ["The user answered:", ...lines].join("\n");
}

function quote(labels: string[]): string | undefined {
    return labels.length === 0 ? undefined : labels.map((label) => `"${label}"`).join(", ");
}

/** `q1` for a single-choice question, `q1_2` for the second option of a multi-select one. */
function fieldName(index: number, optionIndex?: number): string {
    return optionIndex === undefined ? `q${index + 1}` : `q${index + 1}_${optionIndex + 1}`;
}

function stringField(value: unknown): string | undefined {
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function textResult(text: string): CallToolResult {
    return { content: [{ type: "text", text }] };
}

function parseQuestions(raw: unknown): AskQuestion[] {
    const args = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
    const rawQuestions = Array.isArray(args["questions"]) ? args["questions"] : [];
    if (rawQuestions.length === 0 || rawQuestions.length > MAX_QUESTIONS) {
        throw new McpError(ErrorCode.InvalidParams, `ask requires one to ${MAX_QUESTIONS} questions`);
    }

    return rawQuestions.map(parseQuestion);
}

function parseQuestion(raw: unknown): AskQuestion {
    const q = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
    const question = stringField(q["question"]);
    if (question === undefined) {
        throw new McpError(ErrorCode.InvalidParams, "each ask question needs a non-empty question");
    }

    const rawOptions = Array.isArray(q["options"]) ? q["options"] : [];
    const options = rawOptions.map(parseOption);
    if (options.length < 2 || options.length > 4 || options.some((option) => option === undefined)) {
        throw new McpError(ErrorCode.InvalidParams, "each ask question needs two to four options with a label");
    }

    return {
        question,
        header: stringField(q["header"]),
        options: options.filter((option): option is AskOption => option !== undefined),
        multiSelect: q["multiSelect"] === true,
    };
}

function parseOption(raw: unknown): AskOption | undefined {
    const option = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
    const label = stringField(option["label"]);
    if (label === undefined) {
        return undefined;
    }

    return {
        label,
        description: stringField(option["description"]),
    };
}
