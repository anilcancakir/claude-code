/**
 * How long the history archive keeps each kind of turn.
 *
 * Claude Code deletes its own transcripts after a while, so what the archive drops is gone for good. The ages
 * follow what a search still finds: a tool call answers "what did I run lately", while a conversation is looked
 * up weeks later, the user's own prompts longest of all.
 */

const DAY_MS = 86_400_000;

/** Overrides the ages, for example `tools=30,replies=180,all=365`; `0` keeps that kind for good. */
export const HISTORY_RETENTION_ENV = "AC_HISTORY_RETENTION";

/** Ages in days; `0` keeps that kind for good. */
export interface HistoryRetention {
    /** Tool calls and failed tool output. */
    readonly tools: number;
    /** What an agent wrote, in the main thread and in subagents. */
    readonly replies: number;
    /** Every turn, the user's own prompts included. */
    readonly all: number;
}

export const KEEP_FOREVER: HistoryRetention = {
    tools: 0,
    replies: 0,
    all: 0,
};

export const DEFAULT_HISTORY_RETENTION: HistoryRetention = {
    tools: 14,
    replies: 30,
    all: 90,
};

/** The parts of a turn its age limit depends on; `ts` is epoch milliseconds. */
export interface AgedTurn {
    readonly kind: string;
    readonly role: string;
    readonly ts: number | undefined;
}

/**
 * Reads {@link HISTORY_RETENTION_ENV}; a key it leaves out keeps its default, except that a missing `all` grows
 * to the longest age named, so `replies=0` alone does keep replies for good.
 *
 * @throws Error on an unknown key, a value that is not a whole number of days, or an `all` shorter than another
 *         age named beside it, because each would otherwise delete turns the user meant to keep.
 */
export function resolveRetention(env: Record<string, string | undefined> = process.env): HistoryRetention {
    const configured = (env[HISTORY_RETENTION_ENV] ?? "").trim();
    const ages: Record<keyof HistoryRetention, number> = { ...DEFAULT_HISTORY_RETENTION };
    if (configured === "") {
        return ages;
    }
    const named = new Set<string>();

    for (const part of configured.split(",")) {
        const match = /^\s*(tools|replies|all)\s*=\s*(\d+)\s*$/.exec(part);
        if (match === null) {
            throw new Error(
                `${HISTORY_RETENTION_ENV} has "${part.trim()}"; expected tools=<days>,replies=<days>,all=<days>`,
            );
        }
        const kind = match[1] as keyof HistoryRetention;
        ages[kind] = Number(match[2]);
        named.add(kind);
    }

    const reach = (days: number): number => (days === 0 ? Infinity : days);
    for (const kind of ["tools", "replies"] as const) {
        if (!named.has(kind) || reach(ages[kind]) <= reach(ages.all)) {
            continue;
        }
        if (named.has("all")) {
            throw new Error(
                `${HISTORY_RETENTION_ENV} keeps ${kind} for ${ages[kind]} days but everything for only ${ages.all}`,
            );
        }
        ages.all = ages[kind];
    }

    return ages;
}

/** The newest epoch millisecond that is already too old, or undefined when that kind is kept for good. */
export function cutoffOf(days: number, now: number): number | undefined {
    return days === 0 ? undefined : now - days * DAY_MS;
}

/** True once a turn is past its age limit. A turn without a timestamp has no age and is kept. */
export function isExpired(turn: AgedTurn, retention: HistoryRetention, now: number): boolean {
    const { ts } = turn;
    if (ts === undefined) {
        return false;
    }

    const limits = [retention.all];
    if (turn.kind !== "prose") {
        limits.push(retention.tools);
    } else if (turn.role === "assistant") {
        limits.push(retention.replies);
    }

    return limits.some((days) => {
        const cutoff = cutoffOf(days, now);

        return cutoff !== undefined && ts < cutoff;
    });
}
