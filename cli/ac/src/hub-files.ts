import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
    closeSync,
    constants,
    openSync,
    readFileSync,
    renameSync,
    statSync,
    unlinkSync,
    writeFileSync,
    writeSync,
} from "node:fs";

/** A failure the user can act on; callers print its message as is instead of a stack trace. */
export class HubError extends Error {
    override name = "HubError";
}

/** How `patchProjectGitignore` treated the file. */
export type GitignoreOutcome = "patched" | "unchanged" | "absent";

const LOCK_RETRY_MS = 25;
const LOCK_TIMEOUT_MS = 5_000;
const LOCK_STALE_MS = 30_000;
/** `ps` states a process age in whole seconds, so an age this little below the lock's proves nothing. */
const AGE_SLACK_MS = 2_000;
const sleepCell = new Int32Array(new SharedArrayBuffer(4));

/** `holder` is what the lock file says while this process holds it: the pid and a token of its own. */
interface HeldLock {
    path: string;
    holder: string;
}

/** The locks this process holds now. */
const held: HeldLock[] = [];

/**
 * Runs the synchronous `fn` while holding the lock file at `lockPath`, whose directory must exist. Waits
 * for another holder and throws HubError after 5 s. The lock of a process that is gone is taken over, the
 * one of a living process never is, even when that process is paused. Not reentrant.
 *
 * Someone may still delete the file by hand, so code that writes in place under the lock calls
 * `assertLocksHeld` right before; `writeAtomic` does so itself.
 */
export function withFileLock<T>(lockPath: string, fn: () => T): T {
    const lock: HeldLock = {
        path: lockPath,
        holder: acquireLock(lockPath),
    };
    held.push(lock);
    try {
        return fn();
    } finally {
        held.splice(held.indexOf(lock), 1);
        // A lock that was lost belongs to someone else by now.
        if (readHolder(lockPath) === lock.holder) {
            unlinkIfPresent(lockPath);
        }
    }
}

/** Throws HubError when a lock this process took is no longer its own; without a lock it does nothing. */
export function assertLocksHeld(): void {
    const lost = held.find((lock) => readHolder(lock.path) !== lock.holder);
    if (lost !== undefined) {
        throw new HubError(`${lost.path} was removed or taken over while this process held it, `
            + "so it stopped before writing; run the command again");
    }
}

/**
 * Lets each `.ac/<dir>/` of `dirs` through a project `.gitignore` that ignores `.ac/`: a
 * whole-directory rule becomes `.ac/*` (git cannot re-include a path whose parent directory is
 * excluded), and each `.ac/*` rule gains the negations no later line already carries. A missing
 * file is left missing.
 */
export function patchProjectGitignore(path: string, dirs: readonly string[]): GitignoreOutcome {
    let raw: string;
    try {
        raw = readFileSync(path, "utf8");
    } catch (error) {
        if (isErrno(error, "ENOENT")) {
            return "absent";
        }
        throw error;
    }
    const lines = raw.split("\n");
    const patched: string[] = [];
    let changed = false;
    for (const [index, line] of lines.entries()) {
        const rule = line.trimEnd();
        const wholeDir = [".ac/", ".ac", "/.ac/", "/.ac"].includes(rule);
        if (!wholeDir && rule !== ".ac/*" && rule !== "/.ac/*") {
            patched.push(line);
            continue;
        }
        patched.push(wholeDir ? (rule.startsWith("/") ? "/.ac/*" : ".ac/*") : line);
        const later = lines.slice(index + 1).map((next) => next.trimEnd());
        const missing = dirs.filter((dir) => !later.some((next) => isNegationOf(next, dir)));
        patched.push(...missing.map((dir) => `!.ac/${dir}/`));
        changed ||= wholeDir || missing.length > 0;
    }
    if (!changed) {
        return "unchanged";
    }
    writeFileSync(path, patched.join("\n"), "utf8");
    return "patched";
}

/**
 * Writes through a sibling temp file and a rename, so the target is either old or new, never partial.
 * A failure, a full disk included, throws and leaves the old one. The temp name is per pid, so writers of
 * one target hold its lock; a lock lost meanwhile throws HubError.
 */
export function writeAtomic(path: string, content: string): void {
    const temporary = `${path}.${process.pid}.tmp`;
    // The caller holds the lock, so a leftover temp of this pid is a crash remnant and is truncated.
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW;
    const fd = openSync(temporary, flags, 0o644);
    try {
        try {
            writeFully(fd, Buffer.from(content, "utf8"));
        } finally {
            closeSync(fd);
        }
        assertLocksHeld();
        renameSync(temporary, path);
    } catch (error) {
        unlinkIfPresent(temporary);
        throw error;
    }
}

/** Whether `pid` names a running process; one owned by another user counts as running. */
export function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        if (isErrno(error, "ESRCH")) {
            return false;
        }
        // EPERM: the process exists but belongs to another user.
        if (isErrno(error, "EPERM")) {
            return true;
        }
        throw error;
    }
}

/** Removes `path`; a file that is already gone counts as removed. */
export function unlinkIfPresent(path: string): void {
    try {
        unlinkSync(path);
    } catch (error) {
        if (!isErrno(error, "ENOENT")) {
            throw error;
        }
    }
}

export function isErrno(error: unknown, code: string): boolean {
    return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}

function isNegationOf(rule: string, dir: string): boolean {
    return [
        `!.ac/${dir}/`,
        `!.ac/${dir}`,
        `!/.ac/${dir}/`,
        `!/.ac/${dir}`,
    ].includes(rule);
}

/** One `writeSync` may take only part of the bytes; on a full disk the next one then throws. */
function writeFully(fd: number, bytes: Buffer): void {
    let written = 0;
    while (written < bytes.length) {
        const count = writeSync(fd, bytes, written);
        if (count === 0) {
            throw new HubError(`the disk took only ${written} of ${bytes.length} bytes; free some space and try again`);
        }
        written += count;
    }
}

/** Takes the lock and returns what its file says. */
function acquireLock(lockPath: string): string {
    const holder = `${process.pid} ${randomUUID()}`;
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    const vouched = new Set<string>();
    for (;;) {
        if (createLock(lockPath, holder)) {
            return holder;
        }
        if (removeStaleLock(lockPath, vouched)) {
            continue;
        }
        if (Date.now() >= deadline) {
            const pid = Number.parseInt(readHolder(lockPath) ?? "", 10);
            const advice = Number.isInteger(pid)
                ? `; process ${pid} holds it: let it finish or stop it, or delete the file if it is something else`
                : "";
            throw new HubError(`timed out after ${LOCK_TIMEOUT_MS} ms waiting for ${lockPath}${advice}`);
        }
        Atomics.wait(sleepCell, 0, 0, LOCK_RETRY_MS);
    }
}

function createLock(lockPath: string, holder: string): boolean {
    let fd: number;
    try {
        fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
    } catch (error) {
        if (isErrno(error, "EEXIST")) {
            return false;
        }
        throw error;
    }
    try {
        writeSync(fd, holder);
    } finally {
        closeSync(fd);
    }
    // A process paused before it wrote its pid may find its empty file retired and replaced.
    return readHolder(lockPath) === holder;
}

/** What the lock file says, or null when there is none. */
function readHolder(lockPath: string): string | null {
    try {
        return readFileSync(lockPath, "utf8");
    } catch (error) {
        if (isErrno(error, "ENOENT")) {
            return null;
        }
        throw error;
    }
}

/**
 * Whether nobody can come back to a lock of this content and age. Every lock ends: with its process, or
 * once its pid belongs to a process that started after the lock was taken. `vouched` collects the holders
 * found alive, so that a waiter runs `ps` once per holder.
 */
function isAbandoned(holder: string, ageMs: number, vouched: Set<string>): boolean {
    const pid = Number.parseInt(holder, 10);
    if (Number.isInteger(pid) && !isAlive(pid)) {
        return true;
    }
    if (ageMs <= LOCK_STALE_MS) {
        return false;
    }
    // Its owner died, or was paused, before it wrote its pid; `createLock` stops one that comes back.
    if (!Number.isInteger(pid)) {
        return true;
    }
    if (pid === process.pid) {
        return !held.some((lock) => lock.holder === holder);
    }
    if (vouched.has(holder)) {
        return false;
    }
    const running = processAge(pid);
    if (running !== null && running + AGE_SLACK_MS < ageMs) {
        return true;
    }
    vouched.add(holder);
    return false;
}

/** How long `pid` has been running, in ms, or null when `ps` cannot tell. */
function processAge(pid: number): number | null {
    let elapsed: string;
    try {
        elapsed = execFileSync("ps", ["-o", "etime=", "-p", String(pid)], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
        });
    } catch (error) {
        // Not installed, forbidden by a sandbox, or ended with an error, as it does for a pid just gone.
        const failed = error instanceof Error && typeof (error as { status?: unknown }).status === "number";
        if (failed || ["ENOENT", "EACCES", "EPERM"].some((code) => isErrno(error, code))) {
            return null;
        }
        throw error;
    }
    // [[days-]hours:]minutes:seconds
    const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(elapsed.trim());
    if (match === null) {
        return null;
    }
    const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0));
    return (((days! * 24 + hours!) * 60 + minutes!) * 60 + seconds!) * 1000;
}

/** Removes a lock nobody can come back to; true when it is gone. */
function removeStaleLock(lockPath: string, vouched: Set<string>): boolean {
    const modified = statSync(lockPath, { throwIfNoEntry: false })?.mtimeMs;
    const holder = readHolder(lockPath);
    if (modified === undefined || holder === null) {
        return true;
    }
    if (!isAbandoned(holder, Date.now() - modified, vouched)) {
        return false;
    }
    // Two waiters can both judge the same lock stale; the second must not delete the fresh lock the
    // first created meanwhile. Renaming is atomic, so whoever moves the file away owns what it moved,
    // and a moved lock that is not the one judged stale is put back.
    const moved = `${lockPath}.${process.pid}.stale`;
    try {
        renameSync(lockPath, moved);
    } catch (error) {
        if (isErrno(error, "ENOENT")) {
            return true;
        }
        throw error;
    }
    if (readFileSync(moved, "utf8") !== holder) {
        renameSync(moved, lockPath);
        return false;
    }
    unlinkIfPresent(moved);
    return true;
}
