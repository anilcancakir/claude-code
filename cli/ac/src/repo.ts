import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
    existsSync,
    lstatSync,
    lutimesSync,
    mkdirSync,
    readdirSync,
    renameSync,
    rmSync,
    statSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { Command } from "commander";
import { runGh } from "./pr-watch.ts";
import type { GhResult } from "./pr-watch.ts";
import { isAlive, isErrno } from "./review-store.ts";

const DEFAULT_MAX_MB = 200;
const SPEC_PATTERN = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:@(\S+))?$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const COMPLETE_MARKER = ".ac-complete";
const GH_TIMEOUT_MILLIS = 60_000;
const DOWNLOAD_TIMEOUT_MILLIS = 10 * 60_000;
const STDERR_TAIL_CHARS = 400;
/** `-stale` is what a download moved out of its way; the plain form is a download or an eviction in progress. */
const PARTIAL_PATTERN = /^[0-9a-f]{40}\.partial-(\d+)(?:-stale)?$/;
const HOUR_MILLIS = 60 * 60_000;
const MAX_UNUSED_MILLIS = 48 * HOUR_MILLIS;
/** An entry used this recently may still have a reader, so the size limit does not apply to it. */
const IN_USE_MILLIS = 2 * HOUR_MILLIS;
const MAX_CACHE_BYTES = 1024 ** 3;
/**
 * The macOS temp cleaner deletes single files left alone for three days. This plus `MAX_UNUSED_MILLIS` must stay
 * within that, or a hit could return an entry with a fresh marker and missing files.
 */
const REFRESH_FILES_MILLIS = 24 * HOUR_MILLIS;

export interface RepoFs {
    exists(path: string): boolean;
    /** Creates the directory and any missing parents. */
    mkdir(path: string): void;
    writeFile(path: string, content: string): void;
    rename(from: string, to: string): void;
    /** Recursive delete; a missing path is not an error. */
    remove(path: string): void;
    /** Names of the real directories in `path`, without symlinks. */
    listDirs(path: string): string[];
    /** The mtime in epoch milliseconds; throws ENOENT for a missing path. */
    modifiedAt(path: string): number;
    /** Sets the mtime to `time` in epoch milliseconds; throws ENOENT for a missing path. */
    touch(path: string, time: number): void;
    /** `touch` for everything below `path` and, last, `path` itself. */
    touchTree(path: string, time: number): void;
    /** Disk space in bytes of everything below `path`. */
    size(path: string): number;
}

export interface RepoDeps {
    /** Runs the gh binary. A spawn failure resolves to `{ code: 127 }`; it never rejects. */
    gh(args: readonly string[]): Promise<GhResult>;
    /** Streams the output of `gh <ghArgs>` (a gzip tarball) into `tar -xzf - --strip-components=1` inside `dir`. */
    extract(ghArgs: readonly string[], dir: string): Promise<GhResult>;
    fs: RepoFs;
    /** Directory holding `ac-repos/`. */
    tmpRoot: string;
    pid: number;
    /** Epoch milliseconds. */
    now(): number;
    isAlive(pid: number): boolean;
    /** One stdout line, without a trailing newline. */
    write(line: string): void;
    /** One stderr line, without a trailing newline. */
    writeError(line: string): void;
}

export interface RepoOptions {
    readonly maxMb: number;
}

export function defaultRepoDeps(): RepoDeps {
    return {
        gh: (args) => runGh(args, GH_TIMEOUT_MILLIS),
        extract: extractTarball,
        fs: {
            exists: existsSync,
            mkdir: (path: string): void => {
                mkdirSync(path, { recursive: true });
            },
            writeFile: writeFileSync,
            rename: renameSync,
            remove: (path: string): void => {
                rmSync(path, { recursive: true, force: true });
            },
            listDirs: (path: string): string[] =>
                readdirSync(path, { withFileTypes: true })
                    .filter((entry) => entry.isDirectory())
                    .map((entry) => entry.name),
            modifiedAt: (path: string): number => statSync(path).mtimeMs,
            touch: (path: string, time: number): void => {
                utimesSync(path, time / 1000, time / 1000);
            },
            touchTree: (path: string, time: number): void => {
                for (const child of [...pathsBelow(path), path]) {
                    lutimesSync(child, time / 1000, time / 1000);
                }
            },
            size: (path: string): number =>
                pathsBelow(path).reduce((total, child) => total + lstatSync(child).blocks * 512, 0),
        },
        tmpRoot: tmpdir(),
        pid: process.pid,
        now: Date.now,
        isAlive,
        write: (line: string): void => {
            process.stdout.write(`${line}\n`);
        },
        writeError: (line: string): void => {
            process.stderr.write(`${line}\n`);
        },
    };
}

/** Registers `ac repo <owner/repo>[@ref]`; the exit code follows `runRepo`. */
export function registerRepoCommands(program: Command): void {
    program
        .command("repo <spec>")
        .description(
            "Fetch a GitHub repository once, pinned to a commit SHA, into a shared cache under the temp "
                + "directory and print `REPO <path> sha=<sha>`. Read it with Grep, Glob and Read on that path.",
        )
        .option("--max-mb <n>", "Refuse a repository larger than this many MB.", String(DEFAULT_MAX_MB))
        .action(async (spec: string, opts: { maxMb: string }): Promise<void> => {
            process.exitCode = await runRepo(spec, { maxMb: Number(opts.maxMb) }, defaultRepoDeps());
        });
}

/**
 * Resolves `owner/repo[@ref]` to a commit SHA and makes sure `<tmp>/ac-repos/<owner>/<repo>/<sha>` holds that
 * commit's files, downloading the tarball only on a cache miss. Prints one `REPO <path> sha=<sha>` line.
 *
 * Concurrent callers share a finished cache dir: its file contents never change, its timestamps record the last
 * use, and any later call may remove it once it is unused for 48 hours, or for 2 hours while the cache is over
 * 1 GB. A removal that fails is one stderr line and does not change the exit code.
 *
 * @returns 0 ready, 1 gh or extraction failed or the entry vanished, 2 bad usage, 3 repository over `maxMb`.
 */
export async function runRepo(spec: string, options: RepoOptions, deps: RepoDeps): Promise<number> {
    const usage = (reason: string): number => fail(deps, reason, 2);

    // 1. The spec is untrusted input: it becomes an API path and a directory name.
    const match = SPEC_PATTERN.exec(spec);
    if (match === null) {
        return usage(`invalid spec "${spec}", expected OWNER/REPO or OWNER/REPO@REF`);
    }
    const [, owner = "", repo = "", ref = "HEAD"] = match;
    if ([owner, repo].some((part) => part === "." || part === "..")) {
        return usage(`invalid spec "${spec}", owner and repo must not be "." or ".."`);
    }
    if (!(Number.isFinite(options.maxMb) && options.maxMb > 0)) {
        return usage("--max-mb must be a positive number");
    }

    // 2. Pin to a commit so the cache key and the permalinks cannot drift.
    const slug = `${owner}/${repo}`;
    const resolved = await deps.gh(["api", `repos/${slug}/commits/${encodeURIComponent(ref)}`, "--jq", ".sha"]);
    if (resolved.code !== 0) {
        return fail(deps, `cannot resolve ${slug}@${ref}: ${tail(resolved.stderr)}`, 1);
    }
    const sha = resolved.stdout.trim();
    if (!SHA_PATTERN.test(sha)) {
        return fail(deps, `cannot resolve ${slug}@${ref}: gh returned "${tail(sha)}" instead of a SHA`, 1);
    }

    // 3. A marker file means a previous run finished; nothing else is trusted. Past the eviction age another call
    // may be removing the entry and the temp cleaner may have thinned it out, so that one is downloaded again.
    const cacheDir = resolve(deps.tmpRoot, "ac-repos", owner, repo, sha);
    const problems: string[] = [];
    const ready = (afterDownload: boolean): number => {
        deps.write(`REPO ${cacheDir} sha=${sha}`);
        attempt(problems, () => evictOldEntries(deps, cacheDir, afterDownload, problems));
        reportProblems(deps, problems);

        return 0;
    };
    const lastUsed = markerTime(deps, cacheDir);
    if (lastUsed !== undefined && !isExpired(deps, lastUsed) && claim(deps, cacheDir, problems)) {
        return ready(false);
    }

    // 4. Refuse before downloading anything large.
    const sized = await deps.gh(["api", `repos/${slug}`, "--jq", ".size"]);
    if (sized.code !== 0) {
        return fail(deps, `cannot read the size of ${slug}: ${tail(sized.stderr)}`, 1);
    }
    const sizeKb = Number(sized.stdout.trim());
    if (!Number.isFinite(sizeKb)) {
        return fail(deps, `cannot read the size of ${slug}: gh returned "${tail(sized.stdout)}"`, 1);
    }
    if (sizeKb / 1024 > options.maxMb) {
        return fail(
            deps,
            `${slug} is ${Math.ceil(sizeKb / 1024)} MB, over --max-mb ${options.maxMb}; raise --max-mb or clone with git`,
            3,
        );
    }

    // 5. Extract beside the final path, then rename, so a reader never sees a half-written cache.
    const partialDir = `${cacheDir}.partial-${deps.pid}`;
    deps.fs.remove(partialDir);
    deps.fs.mkdir(partialDir);
    try {
        const downloaded = await deps.extract(["api", `repos/${slug}/tarball/${sha}`], partialDir);
        if (downloaded.code !== 0) {
            return fail(deps, `cannot download ${slug}@${sha}: ${tail(downloaded.stderr)}`, 1);
        }
        deps.fs.writeFile(join(partialDir, COMPLETE_MARKER), "");
        deps.fs.mkdir(dirname(cacheDir));
        // A rename cannot replace a directory with files in it, so an unusable predecessor goes first.
        const predecessorUsed = markerTime(deps, cacheDir);
        if (predecessorUsed === undefined || isExpired(deps, predecessorUsed)) {
            attempt(problems, () => evict(deps, cacheDir, predecessorUsed, `${partialDir}-stale`));
        }
        try {
            deps.fs.rename(partialDir, cacheDir);
        } catch (error) {
            // Another process finished the same commit first; its cache is as good as ours.
            if (!deps.fs.exists(join(cacheDir, COMPLETE_MARKER))) {
                throw error;
            }
        }
    } finally {
        deps.fs.remove(partialDir);
    }

    // 6. The winner of a lost rename race can be an entry that another process removes again.
    if (!claim(deps, cacheDir, problems)) {
        return fail(deps, `${cacheDir} was removed by another process; run the command again`, 1);
    }

    return ready(true);
}

/**
 * Records a use of the entry, which keeps every other process from evicting it.
 *
 * @returns false when the entry is gone, also when it went while being claimed.
 */
function claim(deps: RepoDeps, dir: string, problems: string[]): boolean {
    const now = deps.now();
    try {
        // The files go before the marker: a marker must never be fresher than files that were not refreshed.
        if (now - deps.fs.modifiedAt(dir) > REFRESH_FILES_MILLIS) {
            deps.fs.touchTree(dir, now);
        }
        deps.fs.touch(join(dir, COMPLETE_MARKER), now);
    } catch (error) {
        if (isErrno(error, "ENOENT")) {
            return false;
        }
        problems.push(messageOf(error));
    }

    // An eviction may have moved the directory away right after the touch.
    return deps.fs.exists(join(dir, COMPLETE_MARKER));
}

interface CacheEntry {
    readonly dir: string;
    readonly lastUsed: number;
}

/** Applies the age limit and, after a download, the size limit to every entry except `keep`. */
function evictOldEntries(deps: RepoDeps, keep: string, afterDownload: boolean, problems: string[]): void {
    // 1. One pass over the cache: dead partial directories and expired entries go, the rest is collected.
    const entries: CacheEntry[] = [];
    for (const dir of cacheDirs(deps)) {
        attempt(problems, () => {
            const partialPid = PARTIAL_PATTERN.exec(basename(dir))?.[1];
            if (partialPid !== undefined) {
                if (!deps.isAlive(Number(partialPid))) {
                    deps.fs.remove(dir);
                }

                return;
            }
            const lastUsed = SHA_PATTERN.test(basename(dir)) ? markerTime(deps, dir) : undefined;
            if (lastUsed === undefined) {
                return;
            }
            if (dir === keep || !isExpired(deps, lastUsed) || !evict(deps, dir, lastUsed)) {
                entries.push({ dir, lastUsed });
            }
        });
    }

    // 2. The cache grows only on a download, and measuring it on every hit would slow the hit down.
    if (!afterDownload) {
        return;
    }
    const sized = entries.map((entry) => ({ ...entry, bytes: ifPresent(() => deps.fs.size(entry.dir)) ?? 0 }));

    // 3. Least recently used first, until the cache fits or only entries in use are left.
    let total = sized.reduce((sum, entry) => sum + entry.bytes, 0);
    for (const { dir, lastUsed, bytes } of sized.sort((a, b) => a.lastUsed - b.lastUsed)) {
        if (total <= MAX_CACHE_BYTES || deps.now() - lastUsed <= IN_USE_MILLIS) {
            return;
        }
        if (dir === keep) {
            continue;
        }
        attempt(problems, () => {
            if (evict(deps, dir, lastUsed)) {
                total -= bytes;
            }
        });
    }
}

/**
 * Moves the entry to `doomed` and deletes it there, so an interrupted eviction never leaves a half-deleted entry
 * under its final name. A process that claimed the entry since `lastUsed` was read gets it back.
 *
 * @param lastUsed Undefined for a directory without a marker.
 * @returns false when the entry was used in the meantime and stays; true also when it was already gone.
 */
function evict(
    deps: RepoDeps,
    dir: string,
    lastUsed: number | undefined,
    doomed = `${dir}.partial-${deps.pid}`,
): boolean {
    const usedSince = (path: string): boolean => {
        const used = markerTime(deps, path);

        return used !== undefined && used !== lastUsed;
    };

    // 1. A leftover of an earlier process with this pid would block the rename.
    deps.fs.remove(doomed);
    if (usedSince(dir)) {
        return false;
    }
    try {
        deps.fs.rename(dir, doomed);
    } catch (error) {
        if (isErrno(error, "ENOENT")) {
            return true;
        }
        throw error;
    }

    // 2. After the rename a claim fails with ENOENT, so this read sees every claim that succeeded.
    if (usedSince(doomed)) {
        try {
            deps.fs.rename(doomed, dir);

            return false;
        } catch (error) {
            // The claimant missed the entry and downloaded it again already.
            if (!deps.fs.exists(join(dir, COMPLETE_MARKER))) {
                throw error;
            }
        }
    }
    deps.fs.remove(doomed);

    return true;
}

/** Every `<owner>/<repo>/<name>` directory of the cache, entries and partial directories alike. */
function cacheDirs(deps: RepoDeps): string[] {
    const below = (dir: string): string[] =>
        (ifPresent(() => deps.fs.listDirs(dir)) ?? []).map((name) => join(dir, name));

    return below(resolve(deps.tmpRoot, "ac-repos")).flatMap(below).flatMap(below);
}

/** When the entry was last used, or undefined without a marker. */
function markerTime(deps: RepoDeps, dir: string): number | undefined {
    return ifPresent(() => deps.fs.modifiedAt(join(dir, COMPLETE_MARKER)));
}

function isExpired(deps: RepoDeps, lastUsed: number): boolean {
    return deps.now() - lastUsed > MAX_UNUSED_MILLIS;
}

/** Undefined when the path is missing, which any concurrent process can cause at any time. */
function ifPresent<T>(read: () => T): T | undefined {
    try {
        return read();
    } catch (error) {
        if (isErrno(error, "ENOENT")) {
            return undefined;
        }
        throw error;
    }
}

/** Cache upkeep must not fail the call it runs in, so its errors are collected for one stderr line. */
function attempt(problems: string[], work: () => void): void {
    try {
        work();
    } catch (error) {
        problems.push(messageOf(error));
    }
}

function reportProblems(deps: RepoDeps, problems: readonly string[]): void {
    const [first, ...others] = problems;
    if (first === undefined) {
        return;
    }
    const more = others.length > 0 ? ` (and ${others.length} more)` : "";
    deps.writeError(`ac repo: cache upkeep failed: ${first}${more}`);
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Not `readdirSync`'s own recursion: on Node that follows symlinks, and a repository can link anywhere. */
function pathsBelow(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);

        return entry.isDirectory() ? [...pathsBelow(path), path] : [path];
    });
}

function fail(deps: RepoDeps, reason: string, code: number): number {
    deps.writeError(`ac repo: ${reason}`);

    return code;
}

function tail(text: string): string {
    const trimmed = text.trim();

    return trimmed.length <= STDERR_TAIL_CHARS ? trimmed : `...${trimmed.slice(-STDERR_TAIL_CHARS)}`;
}

function extractTarball(ghArgs: readonly string[], dir: string): Promise<GhResult> {
    const options = { timeout: DOWNLOAD_TIMEOUT_MILLIS } as const;
    const gh = spawn("gh", ghArgs, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    const tar = spawn("tar", ["-xzf", "-", "-C", dir, "--strip-components=1"], {
        ...options,
        stdio: ["pipe", "ignore", "pipe"],
    });
    let stderr = "";
    const note = (text: string): void => {
        stderr = `${stderr}${text}`.slice(-4 * STDERR_TAIL_CHARS);
    };
    gh.stderr.on("data", (chunk: Buffer) => note(chunk.toString()));
    tar.stderr.on("data", (chunk: Buffer) => note(chunk.toString()));
    // tar can exit before gh finishes writing; the exit code carries that failure, the EPIPE adds nothing.
    tar.stdin.on("error", () => undefined);
    gh.stdout.pipe(tar.stdin);

    const settled = (child: ChildProcess, label: string, other: ChildProcess): Promise<number> =>
        new Promise((resolvePromise) => {
            child.once("error", (error: NodeJS.ErrnoException) => {
                note(`${label}: ${error.message}\n`);
                other.kill();
                resolvePromise(error.code === "ENOENT" ? 127 : 1);
            });
            child.once("close", (code, signal) => {
                if (signal !== null) {
                    note(`${label} killed by ${signal}\n`);
                }
                if (code !== 0) {
                    other.kill();
                }
                resolvePromise(code ?? 1);
            });
        });

    return Promise.all([settled(gh, "gh", tar), settled(tar, "tar", gh)]).then(([ghCode, tarCode]) => ({
        code: ghCode !== 0 ? ghCode : tarCode,
        stdout: "",
        stderr,
    }));
}
