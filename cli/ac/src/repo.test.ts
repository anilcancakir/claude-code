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
    statSync,
    symlinkSync,
    utimesSync,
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

describe("ac repo cache eviction", () => {
    const NOW = Date.now();
    const HOUR = 60 * 60_000;
    const MB = 1024 * 1024;
    const repoDir = (): string => join(scratch, "tmp", "ac-repos", "o", "r");
    const entryDir = (digit: string): string => join(repoDir(), digit.repeat(40));
    const markerOf = (dir: string): string => join(dir, ".ac-complete");
    const lastUsedHoursAgo = (dir: string): number => (NOW - statSync(markerOf(dir)).mtimeMs) / HOUR;

    function age(path: string, hours: number): void {
        const seconds = (NOW - hours * HOUR) / 1000;
        utimesSync(path, seconds, seconds);
    }

    /** A finished cache entry last used `hours` ago. */
    function seed(dir: string, hours: number): string {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "old.txt"), "old");
        writeFileSync(markerOf(dir), "");
        age(markerOf(dir), hours);

        return dir;
    }

    /** `recorder` with a fixed clock, no live pid, and entry sizes by SHA digit in MB (1 when unlisted). */
    function evictor(sizesMb: Record<string, number> = {}): Recorder & { readonly measured: string[] } {
        const run = recorder((_args, dir) => {
            writeFileSync(join(dir, "new.txt"), "new");

            return Promise.resolve({ code: 0, stdout: "", stderr: "" });
        });
        const measured: string[] = [];
        run.deps.now = () => NOW;
        run.deps.isAlive = () => false;
        run.deps.fs.size = (path) => {
            const digit = path.slice(-1);
            measured.push(digit);

            return (sizesMb[digit] ?? 1) * MB;
        };

        return { ...run, measured };
    }

    const downloads = (run: Recorder): number => run.calls.filter((call) => call.includes(".size")).length;

    test("a hit refreshes the marker and measures no sizes", async () => {
        seed(cacheDir(), 47);
        const run = evictor();

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect(lastUsedHoursAgo(cacheDir())).toBeCloseTo(0);
        expect(downloads(run)).toBe(0);
        expect(run.measured).toEqual([]);
        expect(run.err).toEqual([]);
    });

    test("a hit and a download both remove an entry unused for 49 hours and keep one unused for 47", async () => {
        for (const cached of [true, false]) {
            rmSync(cacheDir(), { recursive: true, force: true });
            if (cached) {
                seed(cacheDir(), 1);
            }
            seed(entryDir("1"), 49);
            seed(entryDir("2"), 47);
            const otherRepo = seed(join(scratch, "tmp", "ac-repos", "x", "y", "3".repeat(40)), 49);
            const run = evictor();

            expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
            expect(downloads(run)).toBe(cached ? 0 : 1);
            expect(readdirSync(repoDir()).sort()).toEqual(["2".repeat(40), SHA]);
            expect(existsSync(otherRepo)).toBe(false);
        }
    });

    test("over 1 GB the least recently used entries go first, until the cache is under the limit", async () => {
        seed(entryDir("1"), 5);
        seed(entryDir("2"), 20);
        seed(entryDir("3"), 10);
        const run = evictor({ 1: 400, 2: 400, 3: 400, b: 400 });

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect(readdirSync(repoDir()).sort()).toEqual(["1".repeat(40), SHA]);
    });

    test("exactly 1 GB evicts nothing", async () => {
        seed(entryDir("1"), 5);
        const run = evictor({ 1: 512, b: 512 });

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect(existsSync(entryDir("1"))).toBe(true);
    });

    test("an entry used an hour ago survives while the cache stays over 1 GB", async () => {
        seed(entryDir("1"), 1);
        seed(entryDir("2"), 3);
        const run = evictor({ 1: 2000, 2: 10 });

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect(readdirSync(repoDir()).sort()).toEqual(["1".repeat(40), SHA]);
    });

    test("the returned entry survives when it alone is over the limit", async () => {
        const run = evictor({ b: 5000 });

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect(readdirSync(cacheDir()).sort()).toEqual([".ac-complete", "new.txt"]);
    });

    test("a dead pid's partial directories go and a live pid's stays", async () => {
        seed(cacheDir(), 1);
        const live = `${entryDir("1")}.partial-111`;
        const dead = `${entryDir("1")}.partial-222`;
        const deadStale = `${entryDir("1")}.partial-222-stale`;
        for (const dir of [live, dead, deadStale]) {
            mkdirSync(dir);
        }
        const run = evictor();
        run.deps.isAlive = (pid) => pid === 111;

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect([live, dead, deadStale].map((dir) => existsSync(dir))).toEqual([true, false, false]);
    });

    test("a directory that lost its marker is replaced by the download", async () => {
        mkdirSync(cacheDir(), { recursive: true });
        writeFileSync(join(cacheDir(), "old.txt"), "old");
        const run = evictor();

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect(run.out).toEqual([`REPO ${cacheDir()} sha=${SHA}`]);
        expect(readdirSync(cacheDir()).sort()).toEqual([".ac-complete", "new.txt"]);
        expect(readdirSync(repoDir())).toEqual([SHA]);
    });

    test("an entry another process finishes while its marker-less predecessor is cleared is kept", async () => {
        mkdirSync(cacheDir(), { recursive: true });
        const run = evictor();
        const { rename } = run.deps.fs;
        run.deps.fs.rename = (from, to) => {
            if (from === cacheDir()) {
                seed(cacheDir(), 0);
            }
            rename(from, to);
        };

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect(readdirSync(cacheDir()).sort()).toEqual([".ac-complete", "old.txt"]);
        expect(readdirSync(repoDir())).toEqual([SHA]);
    });

    test("an entry evicted between the check and the touch is downloaded again", async () => {
        seed(cacheDir(), 1);
        const run = evictor();
        const { touch } = run.deps.fs;
        let evicted = false;
        run.deps.fs.touch = (path, time) => {
            if (!evicted) {
                evicted = true;
                rmSync(cacheDir(), { recursive: true });
            }
            touch(path, time);
        };

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect(downloads(run)).toBe(1);
        expect(run.out).toEqual([`REPO ${cacheDir()} sha=${SHA}`]);
        expect(existsSync(join(cacheDir(), "new.txt"))).toBe(true);
    });

    test("an entry that vanishes after the download prints no REPO line", async () => {
        const run = evictor();
        run.deps.fs.touch = () => {
            rmSync(cacheDir(), { recursive: true, force: true });
            throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        };

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(1);
        expect(run.out).toEqual([]);
        expect(run.err).toHaveLength(1);
    });

    test("an entry another process hits while it is being evicted is put back", async () => {
        seed(cacheDir(), 1);
        seed(entryDir("1"), 49);
        const run = evictor();
        const { rename } = run.deps.fs;
        run.deps.fs.rename = (from, to) => {
            if (from === entryDir("1")) {
                age(markerOf(from), 0);
            }
            rename(from, to);
        };

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect(readdirSync(entryDir("1")).sort()).toEqual([".ac-complete", "old.txt"]);
        expect(readdirSync(repoDir()).sort()).toEqual(["1".repeat(40), SHA]);
        expect(run.err).toEqual([]);
    });

    test("an interrupted eviction leaves only a partial directory behind", async () => {
        seed(cacheDir(), 1);
        seed(entryDir("1"), 49);
        const run = evictor();
        const { remove } = run.deps.fs;
        run.deps.fs.remove = (path) => {
            if (existsSync(path)) {
                throw new Error("interrupted");
            }
            remove(path);
        };

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect(readdirSync(repoDir()).sort()).toEqual([`${"1".repeat(40)}.partial-4242`, SHA]);
    });

    test("failing evictions keep the REPO line and exit 0, with one stderr line and the rest evicted", async () => {
        seed(cacheDir(), 1);
        for (const digit of ["1", "2", "3"]) {
            seed(entryDir(digit), 49);
        }
        const run = evictor();
        const { rename } = run.deps.fs;
        run.deps.fs.rename = (from, to) => {
            if (from !== entryDir("3")) {
                throw new Error("EACCES: permission denied");
            }
            rename(from, to);
        };

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect(run.out).toEqual([`REPO ${cacheDir()} sha=${SHA}`]);
        expect(run.err).toEqual(["ac repo: cache upkeep failed: EACCES: permission denied (and 1 more)"]);
        expect(existsSync(entryDir("3"))).toBe(false);
    });

    // The macOS temp cleaner deletes single files after three unused days; a fresh marker must not outlive them.
    test("a hit on content not refreshed for a day refreshes every file, a later hit does not", async () => {
        seed(cacheDir(), 1);
        mkdirSync(join(cacheDir(), "src"));
        const nested = join(cacheDir(), "src", "a.ts");
        writeFileSync(nested, "a");
        age(nested, 30);
        age(cacheDir(), 30);
        const run = evictor();

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect(statSync(nested).mtimeMs / HOUR).toBeCloseTo(NOW / HOUR);

        age(nested, 5);
        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect(statSync(nested).mtimeMs / HOUR).toBeCloseTo((NOW - 5 * HOUR) / HOUR);
    });

    test("a requested entry unused for 49 hours is downloaded again instead of trusted", async () => {
        seed(cacheDir(), 49);
        const run = evictor();

        expect(await runRepo("o/r", OPTIONS, run.deps)).toBe(0);
        expect(downloads(run)).toBe(1);
        expect(readdirSync(cacheDir()).sort()).toEqual([".ac-complete", "new.txt"]);
        expect(readdirSync(repoDir())).toEqual([SHA]);
    });

    test("the default size reader adds up nested files and follows no symlink", () => {
        const dir = seed(entryDir("1"), 0);
        symlinkSync("..", join(dir, "loop"));
        mkdirSync(join(dir, "src"));
        writeFileSync(join(dir, "src", "big.bin"), Buffer.alloc(3 * MB, 1));

        const size = defaultRepoDeps().fs.size(dir);
        expect(size).toBeGreaterThanOrEqual(3 * MB);
        expect(size).toBeLessThan(4 * MB);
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
