import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
    existsSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assertLocksHeld, HubError, withFileLock, writeAtomic } from "./hub-files.ts";
import { ReviewError } from "./review-model.ts";

let dir: string;
let lockPath: string;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ac-hub-files-"));
    lockPath = join(dir, ".lock");
});

afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
});

test("the lock is held while fn runs and released when it throws", () => {
    expect(() => withFileLock(lockPath, () => {
        expect(existsSync(lockPath)).toBe(true);
        throw new Error("boom");
    })).toThrow("boom");
    expect(existsSync(lockPath)).toBe(false);
});

test("a lock held by a dead pid is taken over", () => {
    // Above the largest pid either macOS or Linux hands out.
    writeFileSync(lockPath, "2147483646");
    expect(withFileLock(lockPath, () => "taken")).toBe("taken");
});

/** Dates the lock back, as if its holder had been paused that long. */
function age(seconds: number): void {
    const then = new Date(Date.now() - seconds * 1000);
    utimesSync(lockPath, then, then);
}

/** Runs `fn` with a clock that reaches the lock timeout at its second reading. */
function withoutWaiting(fn: () => void): void {
    const now = Date.now();
    const clock = spyOn(Date, "now").mockReturnValueOnce(now).mockReturnValue(now + 5_000);
    try {
        fn();
    } finally {
        clock.mockRestore();
    }
}

test("a lock whose holder is alive is never taken over, however old it is", () => {
    // The first process of the system: alive, and started long before the lock.
    writeFileSync(lockPath, "1 token");
    age(40);
    withoutWaiting(() => {
        expect(() => withFileLock(lockPath, () => undefined)).toThrow("process 1 holds it");
    });
    expect(readFileSync(lockPath, "utf8")).toBe("1 token");
});

test("an old lock is taken over when its pid now belongs to a process younger than the lock", () => {
    const stranger = Bun.spawn(["sleep", "30"]);
    try {
        writeFileSync(lockPath, `${stranger.pid} token`);
        age(3_600);
        expect(withFileLock(lockPath, () => "taken")).toBe("taken");
    } finally {
        stranger.kill();
    }
});

test("an old lock without a pid, or with this pid but not taken here, is a crash remnant", () => {
    for (const holder of ["", `${process.pid} token`]) {
        writeFileSync(lockPath, holder);
        age(40);
        expect(withFileLock(lockPath, () => "taken")).toBe("taken");
    }
});

test("every lock has its own token", () => {
    const holders = [1, 2].map(() => withFileLock(lockPath, () => readFileSync(lockPath, "utf8")));
    expect(holders[0]).toStartWith(`${process.pid} `);
    expect(holders[0]).not.toBe(holders[1]);
});

test("a holder that lost its lock can neither write nor release the lock of the next one", () => {
    const target = join(dir, "doc.json");
    writeFileSync(target, "theirs");
    withFileLock(lockPath, () => {
        assertLocksHeld();
        writeFileSync(lockPath, "1 other");
        expect(() => assertLocksHeld()).toThrow(HubError);
        expect(() => writeAtomic(target, "mine")).toThrow("run the command again");
    });
    expect(readFileSync(lockPath, "utf8")).toBe("1 other");
    expect(readFileSync(target, "utf8")).toBe("theirs");
    expect(readdirSync(dir).sort()).toEqual([".lock", "doc.json"]);
    // Nothing is held any more, so nothing is checked.
    writeAtomic(target, "free");
    expect(readFileSync(target, "utf8")).toBe("free");
});

test("a write the disk cuts short throws and leaves the old file", () => {
    const target = join(dir, "doc.json");
    const script = join(dir, "write.ts");
    writeFileSync(target, "old");
    writeFileSync(script, `
        import { writeAtomic } from ${JSON.stringify(join(dirname(import.meta.path), "hub-files.ts"))};
        writeAtomic(${JSON.stringify(target)}, "x".repeat(1_000_000));
    `);
    // A file size limit cuts a write like a full disk does: some bytes first, then an error.
    const { exitCode, stderr } = Bun.spawnSync([
        "sh",
        "-c",
        'trap "" XFSZ; ulimit -f 8; exec "$0" "$1"',
        process.execPath,
        script,
    ]);
    expect(readFileSync(target, "utf8")).toBe("old");
    expect(exitCode).not.toBe(0);
    expect(stderr.toString()).toContain("EFBIG");
    expect(readdirSync(dir).sort()).toEqual(["doc.json", "write.ts"]);
});

test("a lock timeout is a HubError, and so is every ReviewError", () => {
    writeFileSync(lockPath, String(process.pid));
    // The first reading sets the deadline; every later one is past it, so the test does not wait 5 s.
    const clock = spyOn(Date, "now").mockReturnValueOnce(0).mockReturnValue(5_000);
    try {
        expect(() => withFileLock(lockPath, () => undefined)).toThrow(HubError);
    } finally {
        clock.mockRestore();
    }
    expect(new ReviewError("x")).toBeInstanceOf(HubError);
});
