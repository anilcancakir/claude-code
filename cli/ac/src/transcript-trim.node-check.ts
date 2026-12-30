import { after, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HISTORY_SCHEMA_VERSION, openHistoryStore } from "./history-store.ts";
import { archiveProject, trimTranscripts } from "./transcript-trim.ts";

// Runs under node like the other `*.node-check.ts` suites, because the archive needs `node:sqlite`.

const DAY = 86_400_000;
const SESSION = "05a10cb9-9afb-45a8-9c1f-e80863b51017";
const root = mkdtempSync(join(tmpdir(), "ac-transcript-trim-archive-"));
const dir = join(root, "archive");
const projectDir = join(root, "projects", "-work-app");
const path = join(projectDir, `${SESSION}.jsonl`);

after(() => rmSync(root, { force: true, recursive: true }));

function message(uuid: string, role: "user" | "assistant", text: string): string {
    return JSON.stringify({
        type: role,
        uuid,
        sessionId: SESSION,
        cwd: "/work/app",
        timestamp: new Date().toISOString(),
        message: { role, content: role === "user" ? text : [{ type: "text", text }] },
    }) + "\n";
}

function boundary(uuid: string): string {
    return JSON.stringify({
        type: "system",
        subtype: "compact_boundary",
        uuid,
        timestamp: new Date().toISOString(),
        compactMetadata: { trigger: "auto" },
    }) + "\n";
}

async function trim(): Promise<void> {
    await trimTranscripts(
        {
            project: projectDir,
            days: 14,
        },
        {
            projectsRoot: join(root, "projects"),
            now: () => Date.now() + 2 * DAY,
            bootedAt: 0,
            liveSessions: () => new Set(),
            archive: (project) => archiveProject(project, { dir }),
            spawnDetached: () => assert.fail("unexpected relaunch"),
        },
    );
}

async function archivedTexts(): Promise<string> {
    const store = await openHistoryStore({ dir });
    try {
        return JSON.stringify(store.select({ sql: "SELECT body FROM turns", params: [] }));
    } finally {
        store.close();
    }
}

// A trimmed file keeps its head of typed prompts, so the second trim cuts it behind the same first
// 64 KB. The archive then took its old, larger position for a faster sync's and refused new lines.
test("everything written between trims reaches the archive before it is cut", async () => {
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(path, message("head", "user", "h".repeat(80_000)));

    for (const cycle of ["one", "two", "three"]) {
        appendFileSync(path, message(`reply-${cycle}`, "assistant", `reply ${cycle} ${"x".repeat(300_000)}`));
        appendFileSync(path, boundary(`boundary-${cycle}`));
        await trim();

        assert.ok(statSync(path).size < 100_000, `cycle ${cycle} was not trimmed`);
        assert.ok(readFileSync(path, "utf8").includes('"uuid":"head"'));
        assert.ok((await archivedTexts()).includes(`reply ${cycle} `), `cycle ${cycle} was lost`);
    }
});

test("a file cut and grown past its old position is read from its start", async () => {
    appendFileSync(path, message("late", "assistant", `late reply ${"y".repeat(400_000)}`));
    const archive = await archiveProject(projectDir, { dir });
    archive.close();

    assert.ok((await archivedTexts()).includes("late reply "));
});

test("a file cut behind the same head by something else is read again", async () => {
    const [head = ""] = readFileSync(path, "utf8").split("\n");
    writeFileSync(path, `${head}\n${message("cut", "assistant", "reply after a cut")}`);

    const archive = await archiveProject(projectDir, { dir });
    const { size } = statSync(path);
    assert.equal(archive.hasRead(path, size), true);
    assert.equal(archive.hasRead(path, size + 1), false);
    assert.equal(archive.hasRead(path, size - 1), false);
    archive.close();
    assert.ok((await archivedTexts()).includes("reply after a cut"));
});

test("an archive of a newer version stops the trim", async () => {
    const db = new DatabaseSync(join(dir, "history.db"));
    db.exec(`PRAGMA user_version = ${HISTORY_SCHEMA_VERSION + 1}`);
    db.close();

    await assert.rejects(archiveProject(projectDir, { dir }), /read only/);
});
