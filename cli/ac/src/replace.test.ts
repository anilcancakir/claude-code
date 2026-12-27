import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import {
    chmodSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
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

    test("replaces a part of a line that stands in one place, and says what it kept around it", () => {
        put("a.dart", "void main() {\n  run(fast: true);\n}\n");

        expect(run("=== a.dart\n<<<<<<< SEARCH\nfast: true\n=======\nfast: false\n>>>>>>> REPLACE\n")).toBe(0);
        expect(read("a.dart")).toBe("void main() {\n  run(fast: false);\n}\n");
        expect(out).toEqual([
            "a.dart:2 replaced part of 1 line with 1; kept \"  run(\" before it, \");\" after it",
        ]);
    });

    test("replaces from inside one line to inside another, line endings included", () => {
        put("a.txt", "one 1\r\ntwo\r\nsix 6\r\n");

        expect(run("a.txt\n<<<<<<< SEARCH\n1\ntwo\nsix\n=======\nx\ny\n>>>>>>> REPLACE\n")).toBe(0);
        expect(read("a.txt")).toBe("one x\r\ny 6\r\n");
    });

    test("an empty REPLACE takes a part of a line out, and the whole line when only its indent is left", () => {
        put("a.txt", "  keep(this, that);\n  gone();\nend\n");

        expect(run("a.txt\n<<<<<<< SEARCH\n, that\n=======\n>>>>>>> REPLACE\n"
            + "<<<<<<< SEARCH\ngone();\n=======\n>>>>>>> REPLACE\n")).toBe(0);
        expect(read("a.txt")).toBe("  keep(this);\nend\n");
    });

    test("a missed indent is kept for a one-line block, and refused when REPLACE has more lines to indent", () => {
        put("a.py", "def f():\n    a = 1\n");

        expect(run("a.py\n<<<<<<< SEARCH\na = 1\n=======\na = 2\n>>>>>>> REPLACE\n")).toBe(0);
        expect(read("a.py")).toBe("def f():\n    a = 2\n");

        expect(run("a.py\n<<<<<<< SEARCH\na = 2\n=======\na = 3\nb = 4\n>>>>>>> REPLACE\n")).toBe(1);
        expect(read("a.py")).toBe("def f():\n    a = 2\n");
    });

    test.each([
        ["cuts a word", "count", "counter = 1\n"],
        ["cuts a word at its start", "ter = 1", "counter = 1\n"],
        ["cuts a letter from its accent", "cafe", "a cafe\u0301 b\n"],
        ["cuts a decimal", "t = 1", "t = 1.5\n"],
    ])("refuses a part of a line that %s", (_name, search, content) => {
        put("a.txt", content);

        expect(run(`a.txt\n<<<<<<< SEARCH\n${search}\n=======\nnew\n>>>>>>> REPLACE\n`)).toBe(1);
        expect(read("a.txt")).toBe(content);
        expect(err[0]).toContain("it matches inside line 1, but it cuts a word or number there; the file has:\n");
    });

    test.each([
        ["twice in one line", "{a: 1, b: {a: 1}}\n", "it matches inside line 1, but it stands there more than once;"],
        ["in two lines", "(a: 1)\n[a: 1]\n", "it matches inside lines 1, 2; copy the one you mean"],
    ])("refuses a part of a line that stands %s", (_name, content, reason) => {
        put("a.txt", content);

        expect(run("a.txt\n<<<<<<< SEARCH\na: 1\n=======\nnew\n>>>>>>> REPLACE\n")).toBe(1);
        expect(read("a.txt")).toBe(content);
        expect(err[0]).toContain(reason);
    });

    test.each([
        ["the text after it", "run(fast: true, x);\n", "run(fast: true", "run(fast: false, x);"],
        ["the text before it", "final a = 1, b = 2;\n", "b = 2", "final a = 1, b = 3"],
        ["the indent", "def f():\n    a = 1\n", "a = 1", "    a = 2"],
    ])("refuses a REPLACE that would double %s", (_name, content, search, replace) => {
        put("a.txt", content);

        expect(run(`a.txt\n<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE\n`)).toBe(1);
        expect(read("a.txt")).toBe(content);
        expect(err[0]).toContain("but REPLACE repeats text that would stay around it;");
    });

    test("a closing bracket at the end of REPLACE is not a doubled tail", () => {
        put("a.txt", "run(fast: true)\n");

        expect(run("a.txt\n<<<<<<< SEARCH\nfast: true\n=======\nfast: isFast(x)\n>>>>>>> REPLACE\n")).toBe(0);
        expect(read("a.txt")).toBe("run(fast: isFast(x))\n");
    });

    test("the same call sent twice is refused the second time", () => {
        put("a.txt", "  x = foo();\n");
        const call = "a.txt\n<<<<<<< SEARCH\nfoo()\n=======\nawait foo()\n>>>>>>> REPLACE\n";

        expect(run(call)).toBe(0);
        expect(run(call)).toBe(1);
        expect(read("a.txt")).toBe("  x = await foo();\n");
        expect(err[0]).toContain("but REPLACE already stands there;");
    });

    test("leaves a file alone when all its blocks were skipped", () => {
        put("a.txt", "a\n");
        put("b.txt", "b\n");
        const past = new Date("2026-01-01T00:00:00Z");
        utimesSync(join(scratch, "a.txt"), past, past);

        expect(run("a.txt\n<<<<<<< SEARCH\na\n=======\na\n>>>>>>> REPLACE\n"
            + "b.txt\n<<<<<<< SEARCH\nb\n=======\nB\n>>>>>>> REPLACE\n")).toBe(0);
        expect(statSync(join(scratch, "a.txt")).mtimeMs).toBe(past.getTime());
        expect(read("b.txt")).toBe("B\n");
    });

    test("REPLACE ALL never touches a part of a line", () => {
        put("a.txt", "run(fast: true);\n");

        expect(run("a.txt\n<<<<<<< SEARCH\nfast: true\n=======\nfast: false\n>>>>>>> REPLACE ALL\n")).toBe(1);
        expect(err[0]).toBe(
            "ac replace: a.txt block 1: SEARCH not found; it matches inside line 1, and SEARCH takes whole "
                + "lines with >>>>>>> REPLACE ALL; the file has:\nrun(fast: true);",
        );
    });

    test("a whole line wins over the same text inside another line", () => {
        put("a.txt", "call(x);\nx\n");

        expect(run("a.txt\n<<<<<<< SEARCH\nx\n=======\ny\n>>>>>>> REPLACE\n")).toBe(0);
        expect(read("a.txt")).toBe("call(x);\ny\n");
    });

    test("skips a block that changes nothing and applies the others", () => {
        put("a.txt", "a\nb\n");

        expect(run("a.txt\n<<<<<<< SEARCH\na\n=======\na\n>>>>>>> REPLACE\n"
            + "<<<<<<< SEARCH\nb\n=======\nB\n>>>>>>> REPLACE\n")).toBe(0);
        expect(read("a.txt")).toBe("a\nB\n");
        expect(out).toEqual([
            "a.txt block 1 skipped: SEARCH and REPLACE are identical",
            "a.txt:2 replaced 1 line with 1",
        ]);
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
        expect(err[0]).toContain("it matches inside lines 1, 2, 3, 4, 5 and 2 more; copy the one you mean");
    });

    test("prints no line that would flood the caller", () => {
        put("a.min.js", `${"x".repeat(5_000)}needle\n`);

        expect(run("a.min.js\n<<<<<<< SEARCH\nneedle\n=======\ny\n>>>>>>> REPLACE ALL\n")).toBe(1);
        expect(err[0]).toEndWith("inside line 1, and SEARCH takes whole lines with >>>>>>> REPLACE ALL; it is too "
            + "long to print, so copy it from the file");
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

        expect(run("=== a.dart\n<<<<<<< SEARCH\n  final int x;\n=======\n  final int y;\n  final int z;\n"
            + ">>>>>>> REPLACE\n")).toBe(1);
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

    test("the shipped ac-replace finds its own bundle", () => {
        const result = spawnSync(join(import.meta.dir, "../../../plugins/ac/bin/ac-replace"), ["--help"], {
            encoding: "utf8",
        });

        expect(result.stderr).toBe("");
        expect(result.stdout).toContain("Usage: ac replace");
        expect(result.status).toBe(0);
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
