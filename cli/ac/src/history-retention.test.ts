import { describe, expect, test } from "bun:test";
import { DEFAULT_HISTORY_RETENTION, KEEP_FOREVER, isExpired, resolveRetention } from "./history-retention.ts";

const NOW = 1_800_000_000_000;
const daysAgo = (days: number): number => NOW - days * 86_400_000;

describe("resolveRetention", () => {
    test("reads the ages it is given and keeps the defaults of the rest", () => {
        expect(resolveRetention({})).toEqual(DEFAULT_HISTORY_RETENTION);
        expect(resolveRetention({ AC_HISTORY_RETENTION: "tools=14, all=0" })).toEqual({
            ...DEFAULT_HISTORY_RETENTION,
            tools: 14,
            all: 0,
        });
    });

    test("an age longer than the default for everything raises that one too", () => {
        expect(resolveRetention({ AC_HISTORY_RETENTION: "replies=365" })).toEqual({ tools: 14, replies: 365, all: 365 });
        expect(resolveRetention({ AC_HISTORY_RETENTION: "tools=0" })).toEqual({ tools: 0, replies: 30, all: 0 });
        expect(resolveRetention({ AC_HISTORY_RETENTION: "tools=5" })).toEqual({ tools: 5, replies: 30, all: 90 });
    });

    test("refuses an age for everything that cuts a longer one short", () => {
        expect(() => resolveRetention({ AC_HISTORY_RETENTION: "replies=0,all=90" })).toThrow("keeps replies for 0 days");
        expect(() => resolveRetention({ AC_HISTORY_RETENTION: "all=60,tools=90" })).toThrow("keeps tools for 90 days");
    });

    test("refuses a value it cannot read rather than deleting by a guess", () => {
        expect(() => resolveRetention({ AC_HISTORY_RETENTION: "tool=14" })).toThrow('has "tool=14"');
        expect(() => resolveRetention({ AC_HISTORY_RETENTION: "all=-1" })).toThrow('has "all=-1"');
    });
});

describe("isExpired", () => {
    const retention = { tools: 14, replies: 30, all: 90 };

    test("gives each kind its own age", () => {
        const at = (kind: string, role: string, days: number): boolean => (
            isExpired({ kind, role, ts: daysAgo(days) }, retention, NOW)
        );

        expect([at("tool_use", "assistant", 13), at("tool_use", "assistant", 15)]).toEqual([false, true]);
        expect([at("tool_error", "user", 13), at("tool_error", "user", 15)]).toEqual([false, true]);
        expect([at("prose", "assistant", 29), at("prose", "assistant", 31)]).toEqual([false, true]);
        expect([at("prose", "user", 89), at("prose", "user", 91)]).toEqual([false, true]);
    });

    test("the age for every turn also bounds a kind that is otherwise kept for good", () => {
        const turn = { kind: "tool_use", role: "assistant", ts: daysAgo(91) };

        expect(isExpired(turn, { tools: 0, replies: 0, all: 90 }, NOW)).toBe(true);
        expect(isExpired(turn, KEEP_FOREVER, NOW)).toBe(false);
    });

    test("keeps a turn whose age is unknown", () => {
        expect(isExpired({ kind: "tool_use", role: "assistant", ts: undefined }, retention, NOW)).toBe(false);
    });
});
