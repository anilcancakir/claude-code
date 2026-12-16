import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import type { GhResult } from "./pr-watch.ts";
import { defaultRepoDeps, registerRepoCommands, runRepo } from "./repo.ts";
import type { RepoDeps } from "./repo.ts";

const SHA = "b".repeat(40);
const OPTIONS = { maxMb: 200 };

// A fake `gh` answers the three calls `ac repo` makes; FAKE_GH_DIR holds its fixtures and its call log.
const FAKE_GH = `#!/bin/sh
echo "$*" >> "$FAKE_GH_DIR/calls.log"
case "$2" in
  repos/*/commits/*)
    [ -f "$FAKE_GH_DIR/fail-commits" ] && { echo "HTTP 404: Not Found" >&2; exit 1; }
    echo "$FAKE_GH_SHA" ;;
  repos/*/tarball/*) cat "$FAKE_GH_DIR/tarball.tgz" ;;
  repos/*) echo "$FAKE_GH_SIZE" ;;
esac
`;

const ENV_KEYS = ["PATH", "TMPDIR", "FAKE_GH_DIR", "FAKE_GH_SHA", "FAKE_GH_SIZE"];

let scratch: string;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "ac-repo-"));
    writeFileSync(join(scratch, "gh"), FAKE_GH);
    chmodSync(join(scratch, "gh"), 0o755);
    savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
});

afterEach(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }
    process.exitCode = 0;
    rmSync(scratch, { recursive: true, force: true });
});

/** A gzip tarball with one top-level folder, the shape GitHub serves. */
function buildTarball(): string {
    const content = join(scratch, "content");
    mkdirSync(join(content, "o-r-bbbbbbb", "src"), { recursive: true });
    writeFileSync(join(content, "o-r-bbbbbbb", "README.md"), "# fixture\n");
    writeFileSync(join(content, "o-r-bbbbbbb", "src", "a.ts"), "export const a = 1;\n");
    const target = join(scratch, "tarball.tgz");
    const result = spawnSync("tar", ["-czf", target, "-C", content, "o-r-bbbbbbb"]);
    expect(result.status).toBe(0);

    return target;
}

function useFakeGh(size = "42"): void {
    process.env.PATH = `${scratch}:${process.env.PATH ?? ""}`;
    process.env.FAKE_GH_DIR = scratch;
    process.env.FAKE_GH_SHA = SHA;
    process.env.FAKE_GH_SIZE = size;
}

function ghCalls(): string[] {
    const log = join(scratch, "calls.log");

    return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line !== "") : [];
}

interface Recorder {
    readonly deps: RepoDeps;
    readonly out: string[];
    readonly err: string[];
    readonly calls: string[][];
}

/** Real filesystem under `scratch`, scripted gh answers, and an extractor the test supplies. */
function recorder(
    extract: RepoDeps["extract"] = () => Promise.reject(new Error("extract must not run")),
    size = "42",
): Recorder {
    const out: string[] = [];
    const err: string[] = [];
    const calls: string[][] = [];
    const deps: RepoDeps = {
        ...defaultRepoDeps(),
        gh: (args): Promise<GhResult> => {
            calls.push([...args]);
            const path = args[1] ?? "";
            const stdout = path.includes("/commits/") ? `${SHA}\n` : `${size}\n`;

            return Promise.resolve({ code: 0, stdout, stderr: "" });
        },
        extract,
        tmpRoot: join(scratch, "tmp"),
        pid: 4242,
        write: (line) => out.push(line),
        writeError: (line) => err.push(line),
    };

    return { deps, out, err, calls };
}

const cacheDir = (owner = "o", repo = "r"): string => join(scratch, "tmp", "ac-repos", owner, repo, SHA);

describe("ac repo spec validation", () => {
    for (const spec of ["", "owner", "a/b/c", "a/b c", "a/b;rm", "a/b@", "../..", "./x", "a/..@main", "-x/y z"]) {
        test(`rejects ${JSON.stringify(spec)} with exit 2 before any gh call`, async () => {
            const run = recorder();

            expect(await runRepo(spec, OPTIONS, run.deps)).toBe(2);
            expect(run.err).toHaveLength(1);
            expect(run.err[0]).toStartWith("ac repo: ");
            expect(run.calls).toEqual([]);
            expect(run.out).toEqual([]);
        });
    }

    test("rejects a --max-mb that is not a positive number", async () => {
        const run = recorder();

        expect(await runRepo("o/r", { maxMb: Number.NaN }, run.deps)).toBe(2);
        expect(await runRepo("o/r", { maxMb: 0 }, run.deps)).toBe(2);
        expect(run.calls).toEqual([]);
    });

    test("resolves HEAD without a ref and URL-encodes one", async () => {
        const run = recorder();
        mkdirSync(cacheDir(), { recursive: true });
        writeFileSync(join(cacheDir(), ".ac-complete"), "");

        await runRepo("o/r", OPTIONS, run.deps);
        await runRepo("o/r@feature/x", OPTIONS, run.deps);

        expect(run.calls[0]).toEqual(["api", "repos/o/r/commits/HEAD", "--jq", ".sha"]);
        expect(run.calls.at(-1)).toEqual(["api", "repos/o/r/commits/feature%2Fx", "--jq", ".sha"]);
    });
});

describe("ac repo", () => {
    test("a cache hit prints the REPO line and downloads nothing", async () => {
        mkdirSync(cacheDir(), { recursive: true });
        writeFileSync(join(cacheDir(), ".ac-complete"), "");
        const run = recorder();

        expect(await runRepo("o/r@main", OPTIONS, run.deps)).toBe(0);
        expect(run.out).toEqual([`REPO ${cacheDir()} sha=${SHA}`]);
        expect(run.calls).toHaveLength(1);
    });

    test("a repository over --max-mb exits 3 without downloading", async () => {
        const run = recorder(undefined, String(300 * 1024));

        expect(await runRepo("o/r", { maxMb: 200 }, run.deps)).toBe(3);
        expect(run.err).toEqual(["ac repo: o/r is 300 MB, over --max-mb 200; raise --max-mb or clone with git"]);
        expect(run.out).toEqual([]);
        expect(existsSync(join(scratch, "tmp"))).toBe(false);
    });

    test("a failing SHA lookup exits 1 with the tail of gh's stderr", async () => {
        const run = recorder();
        run.deps.gh = () => Promise.resolve({ code: 1, stdout: "", stderr: "HTTP 404: Not Found\n" });

        expect(await runRepo("o/r@nope", OPTIONS, run.deps)).toBe(1);
        expect(run.err).toEqual(["ac repo: cannot resolve o/r@nope: HTTP 404: Not Found"]);
    });

    test("a failed download removes the partial dir and leaves no cache", async () => {
        const run = recorder((_args, dir) => {
            writeFileSync(join(dir, "half.txt"), "partial");

            return Promise.resolve({ code: 1, stdout: "", stderr: "tar: unexpected EOF" });
        });

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(1);
        expect(run.err).toEqual([`ac repo: cannot download o/r@${SHA}: tar: unexpected EOF`]);
        expect(readdirSync(join(scratch, "tmp", "ac-repos", "o", "r"))).toEqual([]);
    });

    test("losing the rename race to another process uses its cache and cleans up", async () => {
        const run = recorder((_args, dir) => {
            writeFileSync(join(dir, "mine.txt"), "mine");
            mkdirSync(cacheDir(), { recursive: true });
            writeFileSync(join(cacheDir(), "theirs.txt"), "theirs");
            writeFileSync(join(cacheDir(), ".ac-complete"), "");

            return Promise.resolve({ code: 0, stdout: "", stderr: "" });
        });

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect(run.out).toEqual([`REPO ${cacheDir()} sha=${SHA}`]);
        expect(readdirSync(join(scratch, "tmp", "ac-repos", "o", "r"))).toEqual([SHA]);
        expect(existsSync(join(cacheDir(), "mine.txt"))).toBe(false);
    });

    test("extracts a real tarball with the top-level folder stripped, then hits the cache", async () => {
        buildTarball();
        useFakeGh();
        const out: string[] = [];
        const deps: RepoDeps = { ...defaultRepoDeps(), tmpRoot: join(scratch, "tmp"), write: (line) => out.push(line) };

        expect(await runRepo("o/r@main", OPTIONS, deps)).toBe(0);
        expect(out).toEqual([`REPO ${cacheDir()} sha=${SHA}`]);
        expect(readFileSync(join(cacheDir(), "README.md"), "utf8")).toBe("# fixture\n");
        expect(readFileSync(join(cacheDir(), "src", "a.ts"), "utf8")).toBe("export const a = 1;\n");
        expect(existsSync(join(cacheDir(), ".ac-complete"))).toBe(true);
        expect(readdirSync(join(scratch, "tmp", "ac-repos", "o", "r"))).toEqual([SHA]);
        expect(ghCalls().some((call) => call.includes(`repos/o/r/tarball/${SHA}`))).toBe(true);

        expect(await runRepo("o/r@main", OPTIONS, deps)).toBe(0);
        expect(out).toHaveLength(2);
        expect(ghCalls().filter((call) => call.includes("/tarball/"))).toHaveLength(1);
    });

    test("a download that is not a tarball exits 1 and cleans the partial dir", async () => {
        writeFileSync(join(scratch, "tarball.tgz"), "this is not gzip data");
        useFakeGh();
        const err: string[] = [];
        const deps: RepoDeps = { ...defaultRepoDeps(), tmpRoot: join(scratch, "tmp"), writeError: (line) => err.push(line) };

        expect(await runRepo("o/r", OPTIONS, deps)).toBe(1);
        expect(err[0]).toStartWith("ac repo: cannot download");
        expect(readdirSync(join(scratch, "tmp", "ac-repos", "o", "r"))).toEqual([]);
    });
});

describe("ac repo through commander", () => {
    function program(): Command {
        const root = new Command().exitOverride();
        registerRepoCommands(root);

        return root;
    }

    function captureStdout(): { lines: () => string[]; restore: () => void } {
        const original = process.stdout.write.bind(process.stdout);
        const chunks: string[] = [];
        process.stdout.write = ((chunk: string | Uint8Array): boolean => {
            chunks.push(String(chunk));

            return true;
        }) as typeof process.stdout.write;

        return {
            lines: () => chunks.join("").split("\n").filter((line) => line !== ""),
            restore: () => {
                process.stdout.write = original;
            },
        };
    }

    test("prints the REPO line for a spec and sets exit code 0", async () => {
        buildTarball();
        useFakeGh();
        process.env.TMPDIR = join(scratch, "tmp");
        const capture = captureStdout();
        try {
            await program().parseAsync(["repo", "o/r@main"], { from: "user" });
        } finally {
            capture.restore();
        }

        expect(process.exitCode).toBe(0);
        expect(capture.lines()).toEqual([`REPO ${cacheDir()} sha=${SHA}`]);
    });

    test("exits 2 on a bad spec and on a bad --max-mb", async () => {
        await program().parseAsync(["repo", "not a spec"], { from: "user" });
        expect(process.exitCode).toBe(2);

        process.exitCode = 0;
        await program().parseAsync(["repo", "o/r", "--max-mb", "abc"], { from: "user" });
        expect(process.exitCode).toBe(2);
    });
});
