import { lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureArgv, currentUid, isErrno, LeaseError, psList, relaunchDetached } from "./lease.ts";
import type { ProcessEntry } from "./lease.ts";

export interface TmpSweepInput {
    dryRun?: boolean;
    detach?: boolean;
}

/** Everything that touches the host, injectable so tests stay inside a scratch root. */
export interface TmpSweepDeps {
    /** Directories whose direct children are matched against Flutter's temp directory name. */
    flutterRoots: string[];
    /** Directories whose direct children are matched against `ac-probe.XXXXXX`. */
    probeRoots: string[];
    uid: number;
    now: () => Date;
    /** Every process on the host. Throws LeaseError when `ps` cannot be run. */
    listProcesses: () => ProcessEntry[];
    /** Every file name this user's processes hold open. Throws LeaseError when `lsof` cannot be run. */
    listOpenFiles: () => string[];
    /** Starts `ac <argv>` in a new session with no stdio and returns without waiting for it. */
    spawnDetached: (argv: string[]) => void;
}

export type TmpSweepStatus = "removed" | "kept" | "would remove" | "failed";

export interface TmpSweepOutcome {
    path: string;
    status: TmpSweepStatus;
    reason: string;
}

export interface TmpSweepReport {
    outcomes: TmpSweepOutcome[];
    detached: boolean;
}

interface Candidate {
    name: string;
    path: string;
    flutter: boolean;
    ageMillis: number;
    birthMillis: number;
    /** Set when the directory's own metadata already rules out removing it. */
    keepReason?: string;
}

const MINUTE_MILLIS = 60_000;
const FLUTTER_NAME = /^flutter_tools\.[A-Za-z0-9]{6}$/;
const FLUTTER_MIN_AGE_MILLIS = 30 * MINUTE_MILLIS;
const PROBE_NAME = /^ac-probe\.[A-Za-z0-9]{6}$/;
const PROBE_MIN_AGE_MILLIS = 24 * 60 * MINUTE_MILLIS;
/** What a Flutter tool process runs, whatever its executable is called; `flutter-dev` runs the `.dart` source. */
const FLUTTER_TOOL = /flutter_tools\.(snapshot|dart)\b/;
/** The lookahead stops `flutter_tools.snapsh` inside `flutter_tools.snapshot` from counting as a directory. */
const FLUTTER_NAME_IN_COMMAND = /flutter_tools\.[A-Za-z0-9]{6}(?![A-Za-z0-9])/;
/** `ps` etime has whole-second resolution, so a tool can look slightly younger than the directory it made. */
const START_TOLERANCE_MILLIS = 2_000;

export function defaultTmpSweepDeps(): TmpSweepDeps {
    const uid = currentUid();
    return {
        flutterRoots: [tmpdir()],
        probeRoots: [
            tmpdir(),
            "/tmp",
            join(process.env.CLAUDE_CODE_TMPDIR || "/tmp", `claude-${uid}`),
        ],
        uid,
        now: () => new Date(),
        listProcesses: psList,
        listOpenFiles: () => lsofNames(uid),
        spawnDetached: relaunchDetached,
    };
}

/**
 * Removes the temp directories that killed `flutter` commands and ac probes left behind: owned by
 * this user, past their minimum age, and needed by no live process as far as `ps` and `lsof` can
 * tell. Any doubt keeps the directory. `dryRun` reports the same verdicts without deleting;
 * `detach` relaunches the sweep in the background and returns at once.
 *
 * @throws LeaseError when `ps` or `lsof` fails, in which case nothing was deleted.
 */
export function sweepTempDirs(input: TmpSweepInput, deps: TmpSweepDeps): TmpSweepReport {
    // 1. Hand the real work to a detached child, so a hook never waits for it.
    if (input.detach === true) {
        deps.spawnDetached([
            "tmp",
            "sweep",
            ...(input.dryRun === true ? ["--dry-run"] : []),
        ]);
        return {
            outcomes: [],
            detached: true,
        };
    }

    // 2. Read the clock before `ps`: a start time computed from it can only come out too early, which keeps more.
    const now = deps.now().getTime();
    const candidates = [
        ...findCandidates(deps.flutterRoots, FLUTTER_NAME, FLUTTER_MIN_AGE_MILLIS, now, deps.uid),
        ...findCandidates(deps.probeRoots, PROBE_NAME, PROBE_MIN_AGE_MILLIS, now, deps.uid),
    ];

    // 3. Both listings must succeed before the first removal. They cost about a second, so they are
    // skipped when no directory got far enough to need them.
    const undecided = candidates.some((candidate) => candidate.keepReason === undefined);
    const processes = undecided ? deps.listProcesses() : [];
    const openFiles = undecided ? deps.listOpenFiles() : [];

    // 4. One directory at a time, so a removal that fails does not stop the rest.
    const outcomes = candidates.map((candidate): TmpSweepOutcome => {
        const keepReason = candidate.keepReason ?? usedBy(candidate, processes, openFiles, now);
        if (keepReason !== undefined) {
            return {
                path: candidate.path,
                status: "kept",
                reason: keepReason,
            };
        }
        const unused = `${formatAge(candidate.ageMillis)} old, no live process uses it`;
        if (input.dryRun === true) {
            return {
                path: candidate.path,
                status: "would remove",
                reason: unused,
            };
        }
        const error = removeDirectory(candidate.path);
        return {
            path: candidate.path,
            status: error === undefined ? "removed" : "failed",
            reason: error ?? unused,
        };
    });

    return {
        outcomes,
        detached: false,
    };
}

function findCandidates(
    roots: string[],
    pattern: RegExp,
    minAgeMillis: number,
    now: number,
    uid: number,
): Candidate[] {
    const realRoots = new Set(roots.flatMap((root) => ifExists(() => realpathSync(root)) ?? []));
    const candidates: Candidate[] = [];
    for (const root of realRoots) {
        for (const name of readdirSync(root).filter((entry) => pattern.test(entry)).sort()) {
            const path = join(root, name);
            const stats = ifExists(() => lstatSync(path));
            if (stats === undefined) {
                continue;
            }
            const newestMillis = Math.max(stats.birthtimeMs, stats.mtimeMs);
            const ageMillis = now - newestMillis;
            candidates.push({
                name,
                path,
                flutter: pattern === FLUTTER_NAME,
                ageMillis,
                // A filesystem that records no birth time reports 0, which would make every tool look too young.
                birthMillis: stats.birthtimeMs > 0 ? stats.birthtimeMs : newestMillis,
                keepReason: !stats.isDirectory()
                    ? "not a real directory"
                    : stats.uid !== uid
                        ? `owned by uid ${stats.uid}`
                        : ageMillis < minAgeMillis
                            ? `${formatAge(ageMillis)} old, minimum ${formatAge(minAgeMillis)}`
                            : undefined,
            });
        }
    }
    return candidates;
}

/**
 * Why a live process may still need the directory, or undefined when none does. Names are compared
 * by basename, because one directory is spelled `/var/...` in one place and `/private/var/...` in another.
 */
function usedBy(
    candidate: Candidate,
    processes: ProcessEntry[],
    openFiles: string[],
    now: number,
): string | undefined {
    const naming = processes.find((entry) => entry.command.includes(candidate.name));
    if (naming !== undefined) {
        return `named in the command line of pid ${naming.pid}`;
    }
    const openFile = openFiles.find((file) => file.includes(candidate.name));
    if (openFile !== undefined) {
        return `a process has ${openFile} open`;
    }
    // Flutter caches the path and never recreates the directory, and an idle `flutter daemon` or
    // `flutter run` names it nowhere: any tool old enough to have made it may still own it.
    const owner = candidate.flutter
        ? processes.find((entry) => (
            FLUTTER_TOOL.test(entry.command)
            && now - entry.elapsedSeconds * 1_000 <= candidate.birthMillis + START_TOLERANCE_MILLIS
            && !namesFlutterDirectory(entry, processes)
        ))
        : undefined;
    return owner === undefined
        ? undefined
        : `may belong to Flutter tool pid ${owner.pid}, which is older and names no directory of its own`;
}

/**
 * Whether the tool or any descendant names a Flutter temp directory. It is always another one than
 * the candidate, since a candidate that any command line names is kept before this is asked. A nested
 * Flutter tool and what runs below it are left out: they name the nested tool's directory, not this one's.
 */
function namesFlutterDirectory(tool: ProcessEntry, processes: ProcessEntry[]): boolean {
    const family = new Set([tool]);
    // A Set visits members added while it is being iterated, so this walks every generation once.
    for (const member of family) {
        if (FLUTTER_NAME_IN_COMMAND.test(member.command)) {
            return true;
        }
        processes
            .filter((entry) => entry.ppid === member.pid && !FLUTTER_TOOL.test(entry.command))
            .forEach((child) => family.add(child));
    }
    return false;
}

/** Removes the tree without following symlinks; undefined on success, else the error text. */
function removeDirectory(path: string): string | undefined {
    try {
        // `force` only ignores a missing path, which a concurrent sweep can cause.
        rmSync(path, {
            force: true,
            recursive: true,
        });
        return undefined;
    } catch (error) {
        if (error instanceof Error && typeof (error as NodeJS.ErrnoException).code === "string") {
            return error.message;
        }
        throw error;
    }
}

function lsofNames(uid: number): string[] {
    const text = captureArgv(
        "lsof",
        [
            "-nP",
            "-w",
            "-u",
            String(uid),
            "-Fn",
        ],
    );
    if (text === undefined) {
        throw new LeaseError("cannot list open files: lsof failed");
    }
    // Each line is one field, led by its letter: p for a pid, f for a descriptor, n for a name.
    return text.split("\n").filter((line) => line.startsWith("n")).map((line) => line.slice(1));
}

function ifExists<T>(read: () => T): T | undefined {
    try {
        return read();
    } catch (error) {
        if (isErrno(error, "ENOENT")) {
            return undefined;
        }
        throw error;
    }
}

function formatAge(millis: number): string {
    const minutes = Math.floor(millis / MINUTE_MILLIS);
    return minutes < 120 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;
}
