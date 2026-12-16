import { describe, expect, test } from "bun:test";
import { readTurns } from "./run-stats.ts";

/** Builds one transcript line for an assistant record carrying `blocks` content entries. */
function assistantLine(
    id: string,
    usage: { cacheRead: number; output: number } | null,
    blocks: readonly unknown[],
): string {
    return JSON.stringify({
        type: "assistant",
        message: {
            id,
            content: blocks,
            ...(usage === null
                ? {}
                : {
                    usage: {
                        output_tokens: usage.output,
                        cache_read_input_tokens: usage.cacheRead,
                    },
                }),
        },
    });
}

function toolUse(name: string, input: Record<string, unknown> = {}): unknown {
    return { type: "tool_use", name, input };
}

describe("readTurns", () => {
    test("takes the largest output count a message id reports, not the first streamed copy", () => {
        // Each streamed copy of a record repeats the id, and only the last carries the final
        // output_tokens. Keeping the first copy undercounted ac:explore output by about 14x
        // (555 against 8,042 per run, measured 2026-10-12).
        const lines = [
            assistantLine("m1", { cacheRead: 1000, output: 3 }, [toolUse("Bash")]),
            assistantLine("m1", { cacheRead: 1000, output: 480 }, [toolUse("Read")]),
            assistantLine("m2", { cacheRead: 2000, output: 20 }, []),
        ];

        const turns = readTurns(lines);

        expect(turns.map((turn) => turn.usage.output)).toEqual([480, 20]);
        expect(turns.map((turn) => turn.usage.cacheRead)).toEqual([1000, 2000]);
    });

    test("counts one turn per message id even when the record spans many lines", () => {
        // Claude Code writes one transcript line per streamed content block, repeating the same
        // message id and the same usage object on each. Summing without deduping multiplies every
        // token total by the block count.
        const lines = [
            assistantLine("m1", { cacheRead: 1000, output: 10 }, [toolUse("Bash")]),
            assistantLine("m1", { cacheRead: 1000, output: 10 }, [toolUse("Bash")]),
            assistantLine("m2", { cacheRead: 2000, output: 20 }, [toolUse("Read")]),
        ];

        expect(readTurns(lines).map((turn) => turn.id)).toEqual(["m1", "m2"]);
    });

    test("skips records that are not assistant turns, and lines that do not parse", () => {
        const lines = [
            JSON.stringify({ type: "mode", mode: "normal" }),
            JSON.stringify({ type: "user", message: { role: "user", content: "hi" } }),
            "{ not json",
            "",
            assistantLine("m1", { cacheRead: 10, output: 2 }, [toolUse("Read")]),
        ];

        expect(readTurns(lines).map((turn) => turn.id)).toEqual(["m1"]);
    });

    test("tolerates an assistant record with no usage block", () => {
        const lines = [
            assistantLine("m1", null, [toolUse("Bash")]),
            assistantLine("m2", { cacheRead: 100, output: 5 }, []),
        ];

        const turns = readTurns(lines);

        expect(turns).toHaveLength(2);
        expect(turns[0]?.usage.output).toBe(0);
        expect(turns[1]?.usage.output).toBe(5);
    });
});
