import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runReplace } from "./replace.ts";

let scratch: string;
let out: string[];
let err: string[];

const io = {
    write: (line: string): void => {
        out.push(line);
    },
    writeError: (line: string): void => {
        err.push(line);
    },
};

beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "ac-replace-"));
    out = [];
    err = [];
});

afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
});

function put(path: string, content: string): void {
    mkdirSync(join(scratch, path, ".."), { recursive: true });
    writeFileSync(join(scratch, path), content);
}

function read(path: string): string {
    return readFileSync(join(scratch, path), "utf8");
}

function run(input: string): number {
    return runReplace(input, scratch, io);
}

function replaceCommand(input: string, env: NodeJS.ProcessEnv = process.env): SpawnSyncReturns<string> {
    return spawnSync(
        "bun",
        [
            join(import.meta.dir, "index.ts"),
            "replace",
        ],
        {
            cwd: scratch,
            env,
            input,
            encoding: "utf8",
        },
    );
}

describe("runReplace", () => {
    test("applies several blocks across files and reports each one", () => {
        put("lib/a.dart", "void a() {\n  one();\n  two();\n}\n\nvoid b() {\n  three();\n}\n");
        put("test/a_test.dart", "expect(x, 1);\n");

        const code = run([
            "=== lib/a.dart",
            "<<<<<<< SEARCH",
            "  one();",
            "  two();",
            "=======",
            "  one();",
            "  oneAndAHalf();",
            "  two();",
            ">>>>>>> REPLACE",
            "<<<<<<< SEARCH",
            "  three();",
            "=======",
            "  four();",
            ">>>>>>> REPLACE",
            "",
            "=== test/a_test.dart",
            "<<<<<<< SEARCH",
            "expect(x, 1);",
            "=======",
            "expect(x, 2);",
            ">>>>>>> REPLACE",
            "",
        ].join("\n"));

        expect(code).toBe(0);
        expect(read("lib/a.dart")).toBe(
            "void a() {\n  one();\n  oneAndAHalf();\n  two();\n}\n\nvoid b() {\n  four();\n}\n",
        );
        expect(read("test/a_test.dart")).toBe("expect(x, 2);\n");
        expect(out).toEqual([
            "lib/a.dart:2 replaced 2 lines with 3",
            "lib/a.dart:8 replaced 1 line with 1",
            "test/a_test.dart:1 replaced 1 line with 1",
        ]);
        expect(err).toEqual([]);
    });

    test("writes nothing when any block misses, and reports every miss", () => {
        put("a.txt", "alpha\nbeta\n");
        put("b.txt", "gamma\n");

        const code = run([
            "=== a.txt",
            "<<<<<<< SEARCH",
            "alpha",
            "=======",
            "ALPHA",
            ">>>>>>> REPLACE",
            "=== b.txt",
            "<<<<<<< SEARCH",
            "delta",
            "=======",
            "DELTA",
            ">>>>>>> REPLACE",
            "<<<<<<< SEARCH",
            "epsilon",
            "=======",
            "EPSILON",
            ">>>>>>> REPLACE",
        ].join("\n"));

        expect(code).toBe(1);
        expect(read("a.txt")).toBe("alpha\nbeta\n");
        expect(read("b.txt")).toBe("gamma\n");
        expect(out).toEqual([]);
        expect(err).toEqual([
            "ac replace: b.txt block 1: SEARCH not found",
            "ac replace: b.txt block 2: SEARCH not found",
            "ac replace: nothing written",
        ]);
    });

    test("refuses a SEARCH that matches more than once and names the lines", () => {
        put("a.txt", "x\ny\nx\n");

        const code = run("=== a.txt\n<<<<<<< SEARCH\nx\n=======\nz\n>>>>>>> REPLACE\n");

        expect(code).toBe(1);
        expect(read("a.txt")).toBe("x\ny\nx\n");
        expect(err[0]).toBe(
            "ac replace: a.txt block 1: SEARCH matches 2 times (lines 1, 3); add lines to make it unique "
                + "or end the block with >>>>>>> REPLACE ALL",
        );
    });

    test("REPLACE ALL replaces every occurrence and still fails on none", () => {
        put("a.txt", "x\ny\nx\n");

        expect(run("=== a.txt\n<<<<<<< SEARCH\nx\n=======\nz\n>>>>>>> REPLACE ALL\n")).toBe(0);
        expect(read("a.txt")).toBe("z\ny\nz\n");
        expect(out).toEqual([
            "a.txt:1,3 replaced 2 occurrences",
        ]);

        expect(run("=== a.txt\n<<<<<<< SEARCH\nx\n=======\nz\n>>>>>>> REPLACE ALL\n")).toBe(1);
    });

    test("matches whole lines only", () => {
        put("a.txt", "barfoo\nfoo bar\n");

        expect(run("=== a.txt\n<<<<<<< SEARCH\nfoo\n=======\nbaz\n>>>>>>> REPLACE\n")).toBe(1);
        expect(read("a.txt")).toBe("barfoo\nfoo bar\n");
    });

    test("an empty REPLACE deletes the lines without leaving a blank one", () => {
        put("a.txt", "keep\ndrop\nkeep too\n");
        put("b.txt", "keep\ndrop");

        expect(run("=== a.txt\n<<<<<<< SEARCH\ndrop\n=======\n>>>>>>> REPLACE\n"
            + "=== b.txt\n<<<<<<< SEARCH\ndrop\n=======\n>>>>>>> REPLACE\n")).toBe(0);
        expect(read("a.txt")).toBe("keep\nkeep too\n");
        expect(read("b.txt")).toBe("keep");
        expect(out[0]).toBe("a.txt:2 deleted 1 line");
    });

    test("an empty line in REPLACE is kept as a blank line", () => {
        put("a.txt", "one\ntwo\n");

        expect(run("=== a.txt\n<<<<<<< SEARCH\ntwo\n=======\n\n>>>>>>> REPLACE\n")).toBe(0);
        expect(read("a.txt")).toBe("one\n\n");
    });

    test("a later block sees the result of an earlier one in the same file", () => {
        put("a.txt", "a\n");

        expect(run([
            "=== a.txt",
            "<<<<<<< SEARCH",
            "a",
            "=======",
            "b",
            ">>>>>>> REPLACE",
            "=== ./a.txt",
            "<<<<<<< SEARCH",
            "b",
            "=======",
            "c",
            ">>>>>>> REPLACE",
        ].join("\n"))).toBe(0);
        expect(read("a.txt")).toBe("c\n");
    });

    test("takes the Aider shape: a bare path line and code fences around the block", () => {
        put("lib/a.py", "import os\n");

        expect(run([
            "lib/a.py",
            "```python",
            "<<<<<<< SEARCH",
            "import os",
            "=======",
            "import os",
            "import sys",
            ">>>>>>> REPLACE",
            "```",
        ].join("\n"))).toBe(0);
        expect(read("lib/a.py")).toBe("import os\nimport sys\n");
    });

    test("keeps CRLF line endings", () => {
        put("a.txt", "one\r\ntwo\r\nthree\r\n");

        expect(run("=== a.txt\n<<<<<<< SEARCH\none\ntwo\n=======\nuno\ndos\n>>>>>>> REPLACE\n")).toBe(0);
        expect(read("a.txt")).toBe("uno\r\ndos\r\nthree\r\n");
    });

    test("keeps each line's own ending in a file that mixes LF and CRLF", () => {
        put("a.txt", "one\r\ntwo\nthree\n");

        expect(run("=== a.txt\n<<<<<<< SEARCH\ntwo\n=======\n2\n2.5\n>>>>>>> REPLACE\n")).toBe(0);
        expect(read("a.txt")).toBe("one\r\n2\n2.5\nthree\n");
    });

    test("matches the first line of a file with a byte order mark and keeps the mark", () => {
        put("a.txt", "﻿first\nsecond\n");

        expect(run("=== a.txt\n<<<<<<< SEARCH\nfirst\n=======\n1st\n>>>>>>> REPLACE\n")).toBe(0);
        expect(read("a.txt")).toBe("﻿1st\nsecond\n");
    });

    test("points at the line when SEARCH is only part of it", () => {
        put("a.dart", "void main() {\n  run(fast: true);\n}\n");

        expect(run("=== a.dart\n<<<<<<< SEARCH\nfast: true\n=======\nfast: false\n>>>>>>> REPLACE\n")).toBe(1);
        expect(err[0]).toBe(
            "ac replace: a.dart block 1: SEARCH not found; it matches inside line 2, and SEARCH takes whole "
                + "lines; the file has:\n  run(fast: true);",
        );
    });

    test("shows every line a partial SEARCH runs through, up to five", () => {
        put("a.txt", "one 1\ntwo\nthree\nfour\nfive\nsix 6\n");

        expect(run("a.txt\n<<<<<<< SEARCH\n1\ntwo\nthree\nfour\nfive\nsix\n=======\nx\n>>>>>>> REPLACE\n")).toBe(1);
        expect(err[0]).toEndWith("the file has:\none 1\ntwo\nthree\nfour\nfive\n(1 more line)");
    });

    test("names every place a wrong indent could mean instead of printing the first", () => {
        put("a.ts", "a\n    x: 1,\nb\n        x: 1,\n");

        expect(run("a.ts\n<<<<<<< SEARCH\n  x: 1,\n=======\n  x: 2,\n>>>>>>> REPLACE\n")).toBe(1);
        expect(err[0]).toBe(
            "ac replace: a.ts block 1: SEARCH not found; lines 2, 4 match once whitespace at the line ends is "
                + "ignored; copy the one you mean in full, with a neighbouring line that makes it unique",
        );
    });

    test("names at most five places for a partial SEARCH that many lines hold", () => {
        put("a.txt", "x1\n".repeat(7));

        expect(run("a.txt\n<<<<<<< SEARCH\nx\n=======\ny\n>>>>>>> REPLACE\n")).toBe(1);
        expect(err[0]).toContain("it matches inside lines 1, 2, 3, 4, 5 and 2 more, and SEARCH takes whole lines;");
    });

    test("prints no line that would flood the caller", () => {
        put("a.min.js", `${"x".repeat(5_000)}needle\n`);

        expect(run("a.min.js\n<<<<<<< SEARCH\nneedle\n=======\ny\n>>>>>>> REPLACE\n")).toBe(1);
        expect(err[0]).toEndWith("inside line 1, and SEARCH takes whole lines; it is too long to print, so copy it "
            + "from the file");
    });

    test("refuses a file that is not UTF-8 instead of rewriting it", () => {
        writeFileSync(join(scratch, "latin1.txt"), Buffer.from([
            0x63,
            0x61,
            0x66,
            0xe9,
            0x0a,
        ]));

        expect(run("=== latin1.txt\n<<<<<<< SEARCH\nx\n=======\ny\n>>>>>>> REPLACE\n")).toBe(2);
        expect(err).toEqual([
            "ac replace: latin1.txt: not valid UTF-8; edit it with the Edit tool",
        ]);
        expect([...readFileSync(join(scratch, "latin1.txt"))]).toEqual([
            0x63,
            0x61,
            0x66,
            0xe9,
            0x0a,
        ]);
    });

    test("refuses a read-only file before writing any other", () => {
        put("a.txt", "a\n");
        put("b.txt", "b\n");
        chmodSync(join(scratch, "b.txt"), 0o444);

        expect(run("=== a.txt\n<<<<<<< SEARCH\na\n=======\nA\n>>>>>>> REPLACE\n"
            + "=== b.txt\n<<<<<<< SEARCH\nb\n=======\nB\n>>>>>>> REPLACE\n")).toBe(2);
        expect(err).toEqual([
            "ac replace: b.txt: not writable",
        ]);
        expect(read("a.txt")).toBe("a\n");
    });

    test("points at the line when only the indentation differs", () => {
        put("a.dart", "class A {\n    final int x;\n}\n");

        expect(run("=== a.dart\n<<<<<<< SEARCH\n  final int x;\n=======\n  final int y;\n>>>>>>> REPLACE\n")).toBe(1);
        expect(err[0]).toBe(
            "ac replace: a.dart block 1: SEARCH not found; line 2 matches once whitespace at the line ends "
                + "is ignored; the file has:\n    final int x;",
        );
    });

    test.each([
        [
            "no file header",
            "<<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE\n",
            "ac replace: line 1: a block needs its file path on a line before it",
        ],
        [
            "an unterminated block",
            "=== a.txt\n<<<<<<< SEARCH\na\n=======\nb\n",
            "ac replace: line 2: block is not closed with >>>>>>> REPLACE",
        ],
        [
            "a path line with no block after it",
            "=== a.txt\n<<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE\nb.txt\n",
            "ac replace: line 7: b.txt has no SEARCH block after it",
        ],
        [
            "an empty SEARCH",
            "=== a.txt\n<<<<<<< SEARCH\n=======\nb\n>>>>>>> REPLACE\n",
            "ac replace: line 2: SEARCH is empty; to create a file use the Write tool",
        ],
        [
            "a SEARCH of blank lines only",
            "=== a.txt\n<<<<<<< SEARCH\n\n=======\n>>>>>>> REPLACE\n",
            "ac replace: line 2: SEARCH holds only blank lines; add a neighbouring line to anchor it",
        ],
        [
            "a block missing its divider",
            "=== a.txt\n<<<<<<< SEARCH\na\n>>>>>>> REPLACE\n<<<<<<< SEARCH\nb\n=======\nc\n>>>>>>> REPLACE\n",
            "ac replace: line 2: block has no ======= line before its >>>>>>> REPLACE",
        ],
        [
            "a block missing its closing marker",
            "=== a.txt\n<<<<<<< SEARCH\na\n=======\nb\n<<<<<<< SEARCH\nc\n=======\nd\n>>>>>>> REPLACE\n",
            "ac replace: line 2: block is not closed with >>>>>>> REPLACE before the next <<<<<<< SEARCH",
        ],
        [
            "a SEARCH equal to its REPLACE",
            "=== a.txt\n<<<<<<< SEARCH\na\n=======\na\n>>>>>>> REPLACE\n",
            "ac replace: line 2: SEARCH and REPLACE are identical",
        ],
        [
            "a missing file",
            "=== nope.txt\n<<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE\n",
            "ac replace: nope.txt: no such file; to create one use the Write tool",
        ],
        [
            "empty input",
            "\n",
            "ac replace: no blocks on stdin; run `ac-replace --help` for the format",
        ],
    ])("rejects %s with exit 2", (_name, input, message) => {
        put("a.txt", "a\n");

        expect(run(input)).toBe(2);
        expect(err).toEqual([
            message,
        ]);
        expect(read("a.txt")).toBe("a\n");
    });
});

describe("ac replace command", () => {
    test("reads the blocks from stdin and edits relative to the working directory", () => {
        put("a.txt", "old\n");

        const result = replaceCommand("=== a.txt\n<<<<<<< SEARCH\nold\n=======\nnew\n>>>>>>> REPLACE\n");

        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("a.txt:1 replaced 1 line with 1\n");
        expect(result.status).toBe(0);
        expect(read("a.txt")).toBe("new\n");
    });

    test("keeps a refused batch in a file that can be corrected and sent again", () => {
        put("a.txt", "a\nb\n");

        const refused = replaceCommand("a.txt\n<<<<<<< SEARCH\na\n=======\nA\n>>>>>>> REPLACE\n"
            + "<<<<<<< SEARCH\nc\n=======\nC\n>>>>>>> REPLACE\n");
        const kept = /kept in (\S+);/.exec(refused.stderr)?.[1] ?? "";

        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain(`run: cd '${realpathSync(scratch)}' && ac-replace < '${kept}'`);
        expect(kept).toMatch(/\/ac-probe\.\w{6}\//);
        expect(read("a.txt")).toBe("a\nb\n");

        const corrected = readFileSync(kept, "utf8").replace("SEARCH\nc\n", "SEARCH\nb\n");
        rmSync(join(kept, ".."), { recursive: true });

        expect(replaceCommand(corrected).status).toBe(0);
        expect(read("a.txt")).toBe("A\nC\n");
    });

    test("keeps the refusal and its exit code when the copy cannot be saved", () => {
        const refused = replaceCommand(
            "gone.txt\n<<<<<<< SEARCH\na\n=======\nA\n>>>>>>> REPLACE\n"
                + "<<<<<<< SEARCH\nb\n=======\nB\n>>>>>>> REPLACE\n",
            {
                ...process.env,
                TMPDIR: join(scratch, "missing"),
            },
        );

        expect(refused.status).toBe(2);
        expect(refused.stderr).toMatch(/^ac replace: gone\.txt: no such file.*\nac replace: input not kept: .*\n$/);
    });

    test("keeps no file for a single refused block", () => {
        put("a.txt", "a\n");

        const refused = replaceCommand("a.txt\n<<<<<<< SEARCH\nc\n=======\nC\n>>>>>>> REPLACE\n");

        expect(refused.status).toBe(1);
        expect(refused.stderr).not.toContain("kept in");
    });
});
