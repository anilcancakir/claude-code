import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Command } from "commander";
import { runGh } from "./pr-watch.ts";
import type { GhResult } from "./pr-watch.ts";

const DEFAULT_MAX_MB = 200;
const SPEC_PATTERN = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:@(\S+))?$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const COMPLETE_MARKER = ".ac-complete";
const GH_TIMEOUT_MILLIS = 60_000;
const DOWNLOAD_TIMEOUT_MILLIS = 10 * 60_000;
const STDERR_TAIL_CHARS = 400;

export interface RepoFs {
    exists(path: string): boolean;
    /** Creates the directory and any missing parents. */
    mkdir(path: string): void;
    writeFile(path: string, content: string): void;
    rename(from: string, to: string): void;
    /** Recursive delete; a missing path is not an error. */
    remove(path: string): void;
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
        },
        tmpRoot: tmpdir(),
        pid: process.pid,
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
 * commit's files, downloading the tarball only on a cache miss. A finished cache dir is never modified, so
 * concurrent callers share it. Prints one `REPO <path> sha=<sha>` line.
 *
 * @returns 0 ready, 1 gh or extraction failed, 2 bad usage, 3 repository over `maxMb`.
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

    // 3. A marker file means a previous run finished; nothing else is trusted.
    const cacheDir = resolve(deps.tmpRoot, "ac-repos", owner, repo, sha);
    if (deps.fs.exists(join(cacheDir, COMPLETE_MARKER))) {
        deps.write(`REPO ${cacheDir} sha=${sha}`);

        return 0;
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

    deps.write(`REPO ${cacheDir} sha=${sha}`);

    return 0;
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
