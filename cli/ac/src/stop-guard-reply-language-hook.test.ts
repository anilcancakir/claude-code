import { afterEach, beforeEach, expect, test } from "bun:test";
import {
    appendFileSync,
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The hook is a shell script under the plugin, not TypeScript, but CI only runs `bun test` here,
// so this is where its contract is pinned: one `additionalContext` per typed prompt when the
// session's language is Turkish and the final reply is long English prose, silence otherwise.
const HOOK = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "..",
    "plugins",
    "ac",
    "hooks",
    "stop-guard-reply-language.sh",
);

let root: string;
let scratchTmp: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ac-reply-language-"));
    scratchTmp = join(root, "tmp");
    mkdirSync(scratchTmp);
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

interface HookResult {
    exitCode: number;
    stdout: string;
}

function runHook(stdin: string, env: Record<string, string> = {}): HookResult {
    const result = Bun.spawnSync(["sh", HOOK], {
        stdin: Buffer.from(stdin),
        env: {
            ...process.env,
            TMPDIR: scratchTmp,
            CLAUDE_CODE_ENTRYPOINT: "cli",
            ...env,
        },
    });

    return {
        exitCode: result.exitCode,
        stdout: result.stdout.toString(),
    };
}

const SILENT: HookResult = { exitCode: 0, stdout: "" };

const ENGLISH_REPLY =
    "I added the slugify function to slug.py. It lowercases the input, replaces every run of non-alphanumeric " +
    "characters with a single hyphen, and trims hyphens from both ends. I also added three tests that cover empty " +
    "input, unicode input, and repeated separators, and all of them pass.";

const TURKISH_REPLY =
    "Fonksiyonu slug.py dosyasına ekledim. Girdiyi küçük harfe çevirir, alfasayısal olmayan her diziyi tek bir " +
    "tireyle değiştirir ve baştaki ile sondaki tireleri temizler. Ayrıca boş girdi, unicode girdi ve " +
    "tekrarlayan ayraçlar için üç test ekledim ve hepsi geçiyor.";

const TURKISH_PROMPT = "slug.py içine bir fonksiyon ekle ve bana ne yaptığını anlat";

function languageLine(language: string | null, uuid = "a1"): string {
    return JSON.stringify({
        type: "attachment",
        attachment: { type: "language", language },
        uuid,
        sessionId: "s1",
        timestamp: "2026-12-01T00:00:00.000Z",
    });
}

function userLine(content: unknown, uuid: string, extra: Record<string, unknown> = {}): string {
    return JSON.stringify({ type: "user", uuid, message: { role: "user", content }, ...extra });
}

function writeTranscript(lines: string[]): string {
    const path = join(root, "session.jsonl");
    writeFileSync(path, `${lines.join("\n")}\n`);

    return path;
}

function turkishTranscript(prompt = TURKISH_PROMPT): string {
    return writeTranscript([languageLine("Turkish"), userLine(prompt, "u1")]);
}

function payload(transcriptPath: string, overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
        hook_event_name: "Stop",
        session_id: "sess1",
        transcript_path: transcriptPath,
        stop_hook_active: false,
        last_assistant_message: ENGLISH_REPLY,
        ...overrides,
    });
}

interface BlockOutput {
    hookSpecificOutput?: { hookEventName?: string; additionalContext?: string };
    systemMessage?: string;
}

function blockContext(stdout: string): string {
    const output = JSON.parse(stdout) as BlockOutput;
    expect(output.hookSpecificOutput?.hookEventName).toBe("Stop");

    return output.hookSpecificOutput?.additionalContext ?? "";
}

function markerPath(session = "sess1"): string {
    return join(scratchTmp, "ac-reply-language", session);
}

test("an English reply in a Turkish session after a Turkish prompt blocks once, naming the rewrite", () => {
    const result = runHook(payload(turkishTranscript()));
    const context = blockContext(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(context).toContain("in Turkish");
    expect(context).toContain("Agent briefs and SendMessage text stay English");
    expect((JSON.parse(result.stdout) as BlockOutput).systemMessage).toContain("stop-guard-reply-language");
});

test("a Turkish reply is silent", () => {
    expect(runHook(payload(turkishTranscript(), { last_assistant_message: TURKISH_REPLY }))).toEqual(SILENT);
});

// Transcripts pass 60 MB and most replies are Turkish, so scanning one on every stop cost seconds.
test("the transcript is scanned only for an English reply", () => {
    const bin = join(root, "bin");
    const log = join(root, "scans.log");
    mkdirSync(bin);
    for (const tool of ["grep", "perl"]) {
        const shim = join(bin, tool);
        writeFileSync(shim, `#!/bin/sh\necho ${tool} >> "${log}"\nexec "${Bun.which(tool)}" "$@"\n`);
        chmodSync(shim, 0o755);
    }
    const env = { PATH: `${bin}:${process.env.PATH}` };
    const transcript = turkishTranscript();

    expect(runHook(payload(transcript, { last_assistant_message: TURKISH_REPLY }), env)).toEqual(SILENT);
    expect(existsSync(log)).toBe(false);

    blockContext(runHook(payload(transcript), env).stdout);
    expect(existsSync(log)).toBe(true);
});

test("a short Turkish lead sentence over a long English fenced block is silent", () => {
    const code = "def slugify(value):\n    return re.sub(r'[^a-z0-9]+', '-', value.lower()).strip('-')\n".repeat(6);
    const reply = `Fonksiyonu ekledim, işte kod:\n\n\`\`\`python\n${code}\`\`\`\n`;

    expect(runHook(payload(turkishTranscript(), { last_assistant_message: reply }))).toEqual(SILENT);
});

test("a long English commit message inside a tilde fence is silent", () => {
    const message = `Commit mesajı hazır:\n\n~~~\n${ENGLISH_REPLY}\n~~~\n`;

    expect(runHook(payload(turkishTranscript(), { last_assistant_message: message }))).toEqual(SILENT);
});

test("long English blockquote lines, inline code and URLs are not prose", () => {
    const quoted = ENGLISH_REPLY.split(". ").map((sentence) => `> ${sentence}`).join("\n");
    const reply = `Çıktı şu:\n${quoted}\n\nBkz. https://example.com/${"a".repeat(200)} ve \`${"b".repeat(200)}\``;

    expect(runHook(payload(turkishTranscript(), { last_assistant_message: reply }))).toEqual(SILENT);
});

test("a short English reply under the threshold is silent", () => {
    expect(runHook(payload(turkishTranscript(), { last_assistant_message: "Done: `abc123`" }))).toEqual(SILENT);
});

test("a transcript without a language attachment is silent", () => {
    const transcript = writeTranscript([userLine(TURKISH_PROMPT, "u1")]);

    expect(runHook(payload(transcript))).toEqual(SILENT);
});

test("a later null language after a Turkish one is silent", () => {
    const transcript = writeTranscript([
        languageLine("Turkish"),
        userLine(TURKISH_PROMPT, "u1"),
        languageLine(null, "a2"),
    ]);

    expect(runHook(payload(transcript))).toEqual(SILENT);
});

test("an English language attachment is silent", () => {
    const transcript = writeTranscript([languageLine("English"), userLine(TURKISH_PROMPT, "u1")]);

    expect(runHook(payload(transcript))).toEqual(SILENT);
});

test("the values türkçe and tr also activate the guard", () => {
    ["türkçe", "Türkçe", "turkce", "tr"].forEach((language, index) => {
        const transcript = writeTranscript([languageLine(language), userLine(TURKISH_PROMPT, "u1")]);

        const result = runHook(payload(transcript, { session_id: `lang${index}` }));

        expect(blockContext(result.stdout)).toContain("in Turkish");
    });
});

test("an English last prompt of six or more words means the user switched language: silent", () => {
    const transcript = turkishTranscript("please add a function to slug.py and explain what you did");

    expect(runHook(payload(transcript))).toEqual(SILENT);
});

test("a short English prompt does not count as a language switch", () => {
    const transcript = turkishTranscript("continue please");

    expect(blockContext(runHook(payload(transcript)).stdout)).toContain("in Turkish");
});

test("a transcript without a typed prompt is silent", () => {
    const transcript = writeTranscript([languageLine("Turkish")]);

    expect(runHook(payload(transcript))).toEqual(SILENT);
});

test("a second stop for the same prompt is silent, a new prompt blocks again", () => {
    const transcript = turkishTranscript();
    const stdin = payload(transcript);

    blockContext(runHook(stdin).stdout);
    expect(runHook(stdin)).toEqual(SILENT);

    appendFileSync(transcript, `${userLine("bunu bir de test et ve sonucu söyle", "u2")}\n`);

    blockContext(runHook(stdin).stdout);
    expect(readFileSync(markerPath(), "utf8").trim()).toBe("u2");
    expect(runHook(stdin)).toEqual(SILENT);
});

test("injected user records after the real prompt do not count as the prompt", () => {
    const transcript = writeTranscript([
        languageLine("Turkish"),
        userLine(TURKISH_PROMPT, "u1"),
        userLine("<task-notification>build finished</task-notification>", "u2"),
        userLine(
            [{ type: "tool_result", tool_use_id: "t1", content: "ok" }],
            "u3",
            { toolUseResult: { stdout: "ok" } },
        ),
        userLine("please add a function to slug.py and explain what you did", "u4", { isMeta: true }),
    ]);

    blockContext(runHook(payload(transcript)).stdout);

    expect(readFileSync(markerPath(), "utf8").trim()).toBe("u2");
});

test("an agent report starts a new turn: the English reply after it blocks again, once", () => {
    const transcript = turkishTranscript();
    const stdin = payload(transcript);

    blockContext(runHook(stdin).stdout);
    expect(runHook(stdin)).toEqual(SILENT);

    appendFileSync(transcript, `${userLine("<task-notification>explore finished</task-notification>", "n1")}\n`);

    blockContext(runHook(stdin).stdout);
    expect(readFileSync(markerPath(), "utf8").trim()).toBe("n1");
    expect(runHook(stdin)).toEqual(SILENT);
});

test("a stop while a background subagent will wake the session is silent", () => {
    const background = { background_tasks: [{ type: "subagent", id: "a1", description: "explore" }] };

    expect(runHook(payload(turkishTranscript(), background))).toEqual(SILENT);
    expect(existsSync(markerPath())).toBe(false);
});

test("English contractions do not read as the Turkish word ve", () => {
    const reply = "I've checked the build and we've fixed the two failing tests in slug_test.py. The slugify " +
        "function now trims hyphens from both ends, and the README example prints the output you'd expect from it.";

    expect(blockContext(runHook(payload(turkishTranscript(), { last_assistant_message: reply })).stdout))
        .toContain("in Turkish");
});

test("a Turkish lead-in without diacritics over unfenced English commit subjects is silent", () => {
    const subjects = [
        "feat(slug): add slugify helper for URL-friendly slugs with unicode support",
        "docs(readme): add a usage section with three slugify examples and their output",
        "test(slug): cover empty input, unicode input and repeated separators in slugify",
    ];
    const reply = `Tamam, push edildi. Commitler:\n${subjects.map((subject) => `- ${subject}`).join("\n")}`;

    expect(runHook(payload(turkishTranscript(), { last_assistant_message: reply }))).toEqual(SILENT);
});

test("a prompt that asks for English text is silent", () => {
    const transcript = turkishTranscript("bunun için İngilizce bir PR açıklaması yaz");

    expect(runHook(payload(transcript))).toEqual(SILENT);
});

test("the reason defers to another hook that asked the model to keep working", () => {
    const context = blockContext(runHook(payload(turkishTranscript())).stdout);

    expect(context).toContain("keep working, do that first");
    expect(context).toContain("do not translate or repeat it");
});

test("a slash command counts as its name plus arguments", () => {
    const command = "<command-message>x</command-message>\n<command-name>/fix</command-name>\n" +
        "<command-args>slug.py içindeki hatayı bul ve düzelt</command-args>";
    const transcript = writeTranscript([languageLine("Turkish"), userLine(command, "u7")]);

    blockContext(runHook(payload(transcript)).stdout);

    expect(readFileSync(markerPath(), "utf8").trim()).toBe("u7");
});

test("a subagent payload carrying agent_id is silent", () => {
    expect(runHook(payload(turkishTranscript(), { agent_id: "agent1", agent_type: "ac:explore" }))).toEqual(SILENT);
});

test("the sdk entrypoint is silent", () => {
    expect(runHook(payload(turkishTranscript()), { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" })).toEqual(SILENT);
});

test("malformed JSON and empty stdin are silent with exit 0", () => {
    expect(runHook("{not json")).toEqual(SILENT);
    expect(runHook("")).toEqual(SILENT);
});

test("a missing transcript_path, a missing file and an unreadable file are silent", () => {
    const noPath = JSON.parse(payload(turkishTranscript())) as Record<string, unknown>;
    delete noPath.transcript_path;

    expect(runHook(JSON.stringify(noPath))).toEqual(SILENT);
    expect(runHook(payload(join(root, "absent.jsonl")))).toEqual(SILENT);

    const unreadable = turkishTranscript();
    chmodSync(unreadable, 0o000);

    expect(runHook(payload(unreadable))).toEqual(SILENT);
});

test("a missing, empty or non-string last_assistant_message is silent", () => {
    const transcript = turkishTranscript();
    const missing = JSON.parse(payload(transcript)) as Record<string, unknown>;
    delete missing.last_assistant_message;

    expect(runHook(JSON.stringify(missing))).toEqual(SILENT);
    expect(runHook(payload(transcript, { last_assistant_message: "" }))).toEqual(SILENT);
    expect(runHook(payload(transcript, { last_assistant_message: null }))).toEqual(SILENT);
    expect(runHook(payload(transcript, { last_assistant_message: 42 }))).toEqual(SILENT);
});

test("an unsafe or missing session_id is silent", () => {
    const transcript = turkishTranscript();
    const missing = JSON.parse(payload(transcript)) as Record<string, unknown>;
    delete missing.session_id;

    expect(runHook(payload(transcript, { session_id: "../x" }))).toEqual(SILENT);
    expect(runHook(JSON.stringify(missing))).toEqual(SILENT);
    expect(existsSync(join(scratchTmp, "x"))).toBe(false);
});

test("a symlinked marker is silent", () => {
    const transcript = turkishTranscript();
    const dir = join(scratchTmp, "ac-reply-language");
    mkdirSync(dir);
    writeFileSync(join(root, "target"), "");
    Bun.spawnSync(["ln", "-s", join(root, "target"), join(dir, "sess1")]);

    expect(runHook(payload(transcript))).toEqual(SILENT);
    expect(readFileSync(join(root, "target"), "utf8")).toBe("");
});

test("a block leaves its marker under TMPDIR, a silent run does not", () => {
    const transcript = turkishTranscript();

    runHook(payload(transcript, { last_assistant_message: TURKISH_REPLY }));
    expect(existsSync(markerPath())).toBe(false);

    blockContext(runHook(payload(transcript)).stdout);
    expect(readFileSync(markerPath(), "utf8").trim()).toBe("u1");
});

test("an English reply that ends on a scheduled checkpoint is silent", () => {
    const call = JSON.stringify({
        type: "assistant",
        message: {
            role: "assistant",
            content: [{ type: "tool_use", id: "toolu_cp", name: "mcp__ac-checkpoint__checkpoint", input: {} }],
        },
    });
    const result = (text: string) =>
        userLine([{ type: "tool_result", tool_use_id: "toolu_cp", content: text }], "u2");
    const lines = [languageLine("Turkish"), userLine(TURKISH_PROMPT, "u1"), call];

    const refused = writeTranscript([...lines, result("Checkpoint not now: a worker is running.")]);
    blockContext(runHook(payload(refused)).stdout);

    rmSync(markerPath(), { force: true });
    const scheduled = writeTranscript([...lines, result("Checkpoint scheduled: compacts after this turn.")]);

    expect(runHook(payload(scheduled))).toEqual(SILENT);
});
