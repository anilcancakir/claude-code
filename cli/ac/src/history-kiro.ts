import { homedir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { toolUseBody } from "./history-distill.ts";
import type { DistillContext, DistillOutcome, DistillRole, DistillRowKind } from "./history-distill.ts";
import { isEnoentError } from "./history-sync.ts";
import type {
    ClassifiedTranscript,
    HistoryTranscriptFormat,
    HistoryTranscriptIo,
    TranscriptMeta,
    TranscriptMetaRequest,
} from "./history-sync.ts";

/**
 * Kiro CLI's V3 session layout as a {@link HistoryTranscriptFormat}, so `syncArchive` indexes it with
 * the same cursor, fingerprint and ingest loop it runs over Claude Code transcripts.
 *
 * Layout (kiro-cli 3.10.1): `<root>/<hash16>/sess_<uuid>/messages.jsonl` beside `session.json`, and
 * subagent runs at `<session dir>/sub-executions/<subSessionId>.jsonl`. `<root>/cli/*.jsonl` is the
 * legacy V2 engine's format and is not a transcript here. Every byte read from the Kiro root is
 * untrusted JSON; no path is built from a field in it.
 *
 * Manifest keys and row ids carry a `kiro:` prefix so they cannot collide with a Claude Code key or
 * turn uuid in the shared archive.
 */

const KIRO_PREFIX = "kiro:";
const SESSION_DIR_PREFIX = "sess_";
const MAIN_TRANSCRIPT_NAME = "messages.jsonl";
const SUBAGENT_DIR_NAME = "sub-executions";
const FIRST_PROMPT_MAX_CHARS = 200;

/**
 * Resolves the Kiro sessions root a sync walks: `$KIRO_HOME/sessions` when `KIRO_HOME` is set,
 * else `~/.kiro/sessions`.
 */
export function resolveKiroSessionsRoot(options: {
    readonly env?: Record<string, string | undefined>;
    readonly home?: string;
} = {}): string {
    const env = options.env ?? process.env;
    const configured = (env["KIRO_HOME"] ?? "").trim();
    const base = configured === "" ? join(options.home ?? homedir(), ".kiro") : configured;

    return join(base, "sessions");
}

/**
 * Recognises a main transcript (`<hash>/sess_<id>/messages.jsonl`) or a subagent transcript
 * (`<hash>/sess_<id>/sub-executions/<subSessionId>.jsonl`) by path position alone. A subagent file
 * carries its parent's `sess_` id, the same way a Claude Code subagent transcript does.
 */
function classifyKiroTranscript(path: string, root: string): ClassifiedTranscript | undefined {
    const relativePath = relative(root, path);
    const segments = relativePath.split(sep);
    const sessionDir = segments[1];
    if (sessionDir === undefined || !sessionDir.startsWith(SESSION_DIR_PREFIX)) {
        return undefined;
    }

    if (segments.length === 3 && segments[2] === MAIN_TRANSCRIPT_NAME) {
        return {
            isSubagent: false,
            transcriptKey: `${KIRO_PREFIX}${relativePath}`,
            sessionId: sessionDir,
        };
    }

    if (segments.length === 4 && segments[2] === SUBAGENT_DIR_NAME) {
        return {
            isSubagent: true,
            transcriptKey: `${KIRO_PREFIX}${relativePath}`,
            sessionId: sessionDir,
        };
    }

    return undefined;
}

/** Reads a whole file through the injected IO; a missing file is `undefined`, any other failure propagates. */
async function readOptionalFile(io: HistoryTranscriptIo, path: string): Promise<string | undefined> {
    try {
        const stat = await io.statFile(path);
        const buffer = await io.readFileRange(path, 0, stat.size);
        return buffer.toString("utf8");
    } catch (err) {
        if (isEnoentError(err)) {
            return undefined;
        }
        throw err;
    }
}

/**
 * Parses one JSON document, answering `undefined` for text that is not valid JSON.
 *
 * Kiro rewrites `session.json` while a session runs, so half a document is a routine race rather than
 * a failure; the cost of ignoring it is one pass without a title, the cost of throwing is the pass.
 */
function parseJsonOrUndefined(raw: string): unknown {
    try {
        return JSON.parse(raw) as unknown;
    } catch (err) {
        if (err instanceof SyntaxError) {
            return undefined;
        }
        throw err;
    }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

/** A plain string, or the `text` of every part in an array, joined; `undefined` for any other shape. */
function textOf(content: unknown): string | undefined {
    if (typeof content === "string") {
        return content;
    }
    if (!Array.isArray(content)) {
        return undefined;
    }

    const texts: string[] = [];
    for (const part of content) {
        const text = asRecord(part)?.["text"];
        if (typeof text === "string") {
            texts.push(text);
        }
    }

    return texts.length > 0 ? texts.join("\n") : undefined;
}

/** The project path and title `session.json` states; both `undefined` when the file is absent or torn. */
async function readSessionJson(
    io: HistoryTranscriptIo,
    sessionDir: string,
): Promise<{ readonly projectPath: string | undefined; readonly title: string | undefined }> {
    const raw = await readOptionalFile(io, join(sessionDir, "session.json"));
    const parsed = raw === undefined ? undefined : asRecord(parseJsonOrUndefined(raw));
    const workspacePaths = parsed?.["workspacePaths"];
    const firstWorkspace = Array.isArray(workspacePaths) ? workspacePaths[0] : undefined;
    const title = parsed?.["title"];

    return {
        projectPath: typeof firstWorkspace === "string" ? firstWorkspace : undefined,
        title: typeof title === "string" && title !== "" ? title : undefined,
    };
}

/** True for a user line Kiro injected (a background job notification) rather than one the user typed. */
function isSteerLine(payload: Record<string, unknown>): boolean {
    return payload["source"] === "steer";
}

/**
 * The first typed user prompt in the head window, newlines folded and capped at 200 characters the way
 * `resolveSessionMeta` caps a Claude Code first prompt. A first prompt longer than the head window is
 * torn there, fails to parse, and yields an empty string rather than a guess.
 */
function firstPromptFromHead(head: string): string {
    for (const line of head.split("\n")) {
        if (!line.includes('"user"')) {
            continue;
        }

        const payload = asRecord(asRecord(parseJsonOrUndefined(line))?.["payload"]);
        if (payload === undefined || payload["type"] !== "user" || isSteerLine(payload)) {
            continue;
        }

        const prompt = (textOf(payload["content"]) ?? "").replace(/\n/g, " ").trim();
        if (prompt === "") {
            continue;
        }

        return prompt.length > FIRST_PROMPT_MAX_CHARS
            ? `${prompt.slice(0, FIRST_PROMPT_MAX_CHARS).trim()}…`
            : prompt;
    }

    return "";
}

/**
 * The `subAgentName` the parent transcript's `sub_agent_start` line gives this sub-execution, matched on
 * the file's basename. The whole parent file is scanned, but only when the append-only subagent file
 * itself changed, and only lines carrying both markers are parsed.
 */
async function subAgentNameFor(io: HistoryTranscriptIo, subagentPath: string): Promise<string | undefined> {
    const subSessionId = basename(subagentPath, ".jsonl");
    const parentPath = join(dirname(dirname(subagentPath)), MAIN_TRANSCRIPT_NAME);
    const parent = await readOptionalFile(io, parentPath);
    if (parent === undefined) {
        return undefined;
    }

    for (const line of parent.split("\n")) {
        if (!line.includes('"sub_agent_start"') || !line.includes(subSessionId)) {
            continue;
        }

        const payload = asRecord(asRecord(parseJsonOrUndefined(line))?.["payload"]);
        const name = payload?.["subAgentName"];
        if (payload?.["type"] === "sub_agent_start" && payload["subSessionId"] === subSessionId
            && typeof name === "string") {
            return name;
        }
    }

    return undefined;
}

async function resolveKiroMeta(request: TranscriptMetaRequest): Promise<TranscriptMeta> {
    const sessionDir = request.transcript.isSubagent
        ? dirname(dirname(request.path))
        : dirname(request.path);
    const sessionJson = await readSessionJson(request.io, sessionDir);

    if (request.transcript.isSubagent) {
        return {
            projectPath: sessionJson.projectPath,
            title: sessionJson.title,
            firstPrompt: "",
            agentType: await subAgentNameFor(request.io, request.path),
        };
    }

    return {
        projectPath: sessionJson.projectPath,
        title: sessionJson.title,
        firstPrompt: firstPromptFromHead(request.head.toString("utf8")),
        agentType: undefined,
    };
}

function rowOutcome(
    id: string,
    ts: number | undefined,
    role: DistillRole,
    kind: DistillRowKind,
    body: string,
    ctx: DistillContext,
    transcript: ClassifiedTranscript,
): DistillOutcome {
    return {
        outcome: "rows",
        rows: [
            {
                id: `${KIRO_PREFIX}${id}`,
                sessionId: transcript.sessionId,
                projectPath: ctx.projectPath,
                ts,
                role,
                kind,
                isSubagent: ctx.isSubagent,
                agentType: ctx.agentType,
                body,
            },
        ],
    };
}

/**
 * Maps one Kiro line to at most one row, with the same outcome contract as Claude Code's `distillLine`:
 * an unparseable line, one missing `id` or `payload`, or a conversational payload of a shape never seen
 * is `quarantine`; a known but deliberately unindexed one (reasoning, a steer notification, a successful
 * tool result, empty prose) is `skipped`; every other payload type is Kiro bookkeeping and is `control`.
 */
function distillKiroLine(line: string, ctx: DistillContext, transcript: ClassifiedTranscript): DistillOutcome {
    // 1. Parse; a malformed line or an envelope without an id or payload is kept for a later parser fix.
    const envelope = asRecord(parseJsonOrUndefined(line));
    const id = envelope?.["id"];
    const payload = asRecord(envelope?.["payload"]);
    if (typeof id !== "string" || payload === undefined || typeof payload["type"] !== "string") {
        return { outcome: "quarantine", raw: line };
    }

    const timestamp = envelope?.["timestamp"];
    const parsedTs = typeof timestamp === "string" ? Date.parse(timestamp) : NaN;
    const ts = Number.isNaN(parsedTs) ? undefined : parsedTs;
    const row = (role: DistillRole, kind: DistillRowKind, body: string): DistillOutcome =>
        rowOutcome(id, ts, role, kind, body, ctx, transcript);

    // 2. One row per conversational payload type; everything else is bookkeeping.
    switch (payload["type"]) {
        case "user": {
            if (isSteerLine(payload)) {
                return { outcome: "skipped" };
            }
            const text = textOf(payload["content"]);
            if (text === undefined) {
                return { outcome: "quarantine", raw: line };
            }
            return text === "" ? { outcome: "skipped" } : row("user", "prose", text);
        }

        case "assistant": {
            const operation = payload["operationType"];
            if (operation === "Reasoning") {
                return { outcome: "skipped" };
            }
            const text = textOf(payload["content"]);
            if ((operation !== "Say" && operation !== "Summary") || text === undefined) {
                return { outcome: "quarantine", raw: line };
            }
            return text === "" ? { outcome: "skipped" } : row("assistant", "prose", text);
        }

        case "tool_call": {
            const body = toolUseBody(
                typeof payload["toolName"] === "string" ? payload["toolName"] : "",
                payload["args"],
            );
            return body === undefined ? { outcome: "skipped" } : row("assistant", "tool_use", body);
        }

        case "tool_result": {
            if (payload["success"] !== false) {
                return { outcome: "skipped" };
            }
            const text = textOf(payload["content"]) ?? "";
            return text === "" ? { outcome: "skipped" } : row("user", "tool_error", text);
        }

        default:
            return { outcome: "control" };
    }
}

/** Kiro CLI V3 sessions under {@link resolveKiroSessionsRoot}; pass as `format` to `syncArchive`. */
export const kiroTranscriptFormat: HistoryTranscriptFormat = {
    source: "kiro",
    // Copies of the project files each session touched: 26,662 of the 27,870 directories on one machine.
    skippedDirectories: new Set(["snapshots"]),
    classify: classifyKiroTranscript,
    resolveMeta: resolveKiroMeta,
    distillLine: distillKiroLine,
};
