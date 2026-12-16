/** One name plus how many times it appeared, sorted by count descending then name ascending. */
export interface NameCount {
    readonly count: number;
    readonly name: string;
}

/** Token counts one API round trip reported. */
export interface Usage {
    readonly input: number;
    readonly cacheRead: number;
    /** Cache writes at the five-minute TTL. */
    readonly cacheWrite5m: number;
    /** Cache writes at the one-hour TTL, priced higher than five-minute writes. */
    readonly cacheWrite1h: number;
    readonly output: number;
}

/** One API round trip: a distinct assistant message id with its final usage. */
export interface Turn {
    readonly id: string;
    readonly model: string;
    /** ISO timestamp of the first transcript line carrying this id, or "" when absent. */
    readonly timestamp: string;
    /** The effort level the request ran at, or "" when the transcript predates the field. */
    readonly effort: string;
    readonly usage: Usage;
}

const ZERO_USAGE: Usage = {
    cacheRead: 0,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    input: 0,
    output: 0,
};

/**
 * Reads the distinct API round trips from raw transcript lines, in transcript order.
 *
 * Claude Code writes one line per streamed content block and repeats the message id and usage on
 * each, so a round trip is one id. The copies differ in one field: only the last carries the final
 * `output_tokens`, so the largest count wins. Input and cache fields are complete on every copy.
 * An assistant record with no usage block still cost a round trip and counts with zeroes.
 *
 * @param lines Raw JSONL lines from a session or subagent transcript. Unparseable lines are skipped.
 */
export function readTurns(lines: readonly string[]): Turn[] {
    const byId = new Map<string, Turn>();

    for (const line of lines) {
        const record = parseRecord(line);
        if (record?.id === undefined) {
            continue;
        }

        const seen = byId.get(record.id);
        if (seen === undefined) {
            byId.set(record.id, {
                effort: record.effort,
                id: record.id,
                model: record.model,
                timestamp: record.timestamp,
                usage: record.usage ?? ZERO_USAGE,
            });
        } else if (record.usage !== undefined && record.usage.output > seen.usage.output) {
            byId.set(record.id, { ...seen, usage: { ...seen.usage, output: record.usage.output } });
        }
    }

    return [...byId.values()];
}

interface ParsedRecord {
    readonly effort: string;
    readonly id: string | undefined;
    readonly model: string;
    readonly timestamp: string;
    readonly usage: Usage | undefined;
}

/** Parses one transcript line, returning undefined for anything that is not an assistant turn. */
function parseRecord(line: string): ParsedRecord | undefined {
    if (line.trim() === "") {
        return undefined;
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(line);
    } catch {
        // A truncated final line is normal on a live transcript; it is not worth failing the run.
        return undefined;
    }

    if (typeof parsed !== "object" || parsed === null) {
        return undefined;
    }
    const record = parsed as Record<string, unknown>;
    if (record["type"] !== "assistant") {
        return undefined;
    }

    const message = record["message"];
    if (typeof message !== "object" || message === null) {
        return undefined;
    }
    const messageRecord = message as Record<string, unknown>;

    const rawId = messageRecord["id"];
    const id = typeof rawId === "string" ? rawId : undefined;

    const model = messageRecord["model"];
    const timestamp = record["timestamp"];
    const effort = record["effort"];
    return {
        effort: typeof effort === "string" ? effort : "",
        id,
        model: typeof model === "string" ? model : "",
        timestamp: typeof timestamp === "string" ? timestamp : "",
        usage: readUsage(messageRecord["usage"]),
    };
}

function readUsage(raw: unknown): Usage | undefined {
    if (typeof raw !== "object" || raw === null) {
        return undefined;
    }
    const usage = raw as Record<string, unknown>;
    const split = usage["cache_creation"];
    const splitRecord = typeof split === "object" && split !== null ? split as Record<string, unknown> : undefined;
    const cacheWrite = count(usage["cache_creation_input_tokens"]);
    const cacheWrite1h = count(splitRecord?.["ephemeral_1h_input_tokens"]);

    // Older transcripts carry no TTL split; their writes were all five-minute ones.
    return {
        cacheRead: count(usage["cache_read_input_tokens"]),
        cacheWrite1h,
        cacheWrite5m: splitRecord === undefined ? cacheWrite : count(splitRecord["ephemeral_5m_input_tokens"]),
        input: count(usage["input_tokens"]),
        output: count(usage["output_tokens"]),
    };
}

function count(value: unknown): number {
    return typeof value === "number" ? value : 0;
}
