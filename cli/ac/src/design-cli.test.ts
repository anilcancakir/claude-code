import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { COMPONENTS_DIR, PROMPTS_DIR, SCREENS_DIR } from "./design-build.ts";
import { registerDesignCommands } from "./design-cli.ts";
import { findChrome } from "./design-shot.ts";
import { upsertItem } from "./review-hub.ts";
import { ReviewStore } from "./review-store.ts";

const CHROME = findChrome(process.env, existsSync);

let root: string;

afterAll(() => {
    spawnSync("pkill", ["-KILL", "-f", "ac-chrome-profile-"]);
});

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ac-design-cli-"));
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

/**
 * Runs `ac design <args>` in process on a fresh program, capturing stdout, stderr and the exit code, so a test
 * needs no bundle build.
 */
async function design(args: string[]): Promise<{ code: number; out: string; err: string }> {
    const program = new Command().exitOverride();
    registerDesignCommands(program);
    const write = { out: process.stdout.write, err: process.stderr.write };
    let out = "";
    let err = "";
    process.stdout.write = ((chunk: string | Uint8Array): boolean => {
        out += chunk.toString();
        return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array): boolean => {
        err += chunk.toString();
        return true;
    }) as typeof process.stderr.write;
    process.exitCode = 0;
    try {
        await program.parseAsync(["design", ...args], { from: "user" });
        return { code: Number(process.exitCode ?? 0), out, err };
    } finally {
        process.stdout.write = write.out;
        process.stderr.write = write.err;
        process.exitCode = 0;
    }
}

function seedScreen(): void {
    mkdirSync(join(root, COMPONENTS_DIR), { recursive: true });
    mkdirSync(join(root, SCREENS_DIR), { recursive: true });
    writeFileSync(join(root, COMPONENTS_DIR, "tag.html"), "<b>{{text}}</b>");
    writeFileSync(join(root, SCREENS_DIR, "home.html"), "<!-- ac:tag {\"text\":\"hi\"} --><!-- /ac:tag -->");
}

describe("ac design init", () => {
    test("creates the three folders, then reports them as existing", async () => {
        const first = await design(["init", "--dir", root]);
        const second = await design(["init", "--dir", root]);

        expect(first.out).toBe(`created ${COMPONENTS_DIR}/\ncreated ${SCREENS_DIR}/\ncreated ${PROMPTS_DIR}/\n`);
        expect(second.out).toBe(`design folders already exist in ${root}\n`);
        expect(statSync(join(root, PROMPTS_DIR)).isDirectory()).toBe(true);
    });
});

describe("ac design build", () => {
    test("prints the changed screen, then nothing changes on a rebuild", async () => {
        seedScreen();

        const first = await design(["build", "--dir", root, "--no-shots"]);
        const second = await design(["build", "home", "--dir", root, "--no-shots"]);

        expect(first).toEqual({ code: 0, out: `built ${SCREENS_DIR}/home.html\n1 screens, 1 changed\n`, err: "" });
        expect(second.out).toBe("1 screens, 0 changed\n");
        expect(readFileSync(join(root, SCREENS_DIR, "home.html"), "utf8"))
            .toBe("<!-- ac:tag {\"text\":\"hi\"} --><b>hi</b><!-- /ac:tag -->");
    });

    test("--check exits 1 while a screen would change and 0 once it is built", async () => {
        seedScreen();

        const stale = await design(["build", "--dir", root, "--check"]);
        await design(["build", "--dir", root, "--no-shots"]);
        const fresh = await design(["build", "--dir", root, "--check"]);

        expect(stale.code).toBe(1);
        expect(stale.out).toBe(`would change ${SCREENS_DIR}/home.html\n1 screens, 1 would change\n`);
        expect(fresh.code).toBe(0);
        expect(existsSync(join(root, SCREENS_DIR, "home.png"))).toBe(false);
    });

    test.skipIf(CHROME === undefined)("shoots new and edited screens once, a legacy png only forced", async () => {
        seedScreen();
        writeFileSync(join(root, SCREENS_DIR, "legacy.html"), "<meta name=\"ac:width\" content=\"200\"><p>legacy</p>");
        writeFileSync(join(root, SCREENS_DIR, "legacy.png"), "made by another tool");

        const first = await design(["build", "--dir", root]);
        const second = await design(["build", "--dir", root]);
        writeFileSync(join(root, SCREENS_DIR, "home.html"), `${readFileSync(join(root, SCREENS_DIR, "home.html"))}\n`);
        const edited = await design(["shoot", "--dir", root]);
        const forced = await design(["shoot", "legacy", "--dir", root, "--force"]);

        expect(first).toEqual({
            code: 0,
            out: `built ${SCREENS_DIR}/home.html\n2 screens, 1 changed\nshot ${SCREENS_DIR}/home.png\n1 shot\n`,
            err: "",
        });
        expect(second.out).toBe("2 screens, 0 changed\n");
        expect(edited.out).toBe(`shot ${SCREENS_DIR}/home.png\n1 shot\n`);
        expect(forced.out).toBe(`shot ${SCREENS_DIR}/legacy.png\n1 shot\n`);
        expect(readFileSync(join(root, SCREENS_DIR, "legacy.png")).readUInt32BE(16)).toBe(400);
    }, 60_000);

    test.skipIf(CHROME === undefined)("rewrites the review README once a screen has its png", async () => {
        seedScreen();
        ReviewStore.init(root, { title: "Demo", lang: "en" });
        upsertItem(new ReviewStore(root), {
            id: "home",
            name: "Home",
            kind: "html",
            src: `${SCREENS_DIR}/home.html`,
        });
        const readme = join(root, ".ac", "review", "README.md");
        expect(readFileSync(readme, "utf8")).not.toContain("home.png");

        await design(["build", "--dir", root]);

        expect(readFileSync(readme, "utf8")).toContain(`<img src="../../${SCREENS_DIR}/home.png"`);
    }, 60_000);

    test("prints token warnings to stderr", async () => {
        seedScreen();
        writeFileSync(join(root, "DESIGN.md"), "---\ncomponents:\n  avatar:\n    size: 48px\n---\n");
        writeFileSync(join(root, SCREENS_DIR, "head.html"), "<!-- ac:tokens --><!-- /ac:tokens -->");

        const result = await design(["build", "head", "--dir", root, "--no-shots"]);

        expect(result.code).toBe(0);
        expect(result.err).toBe("warning: components.avatar.size: unmapped component property, skipped\n");
    });

    test("an error exits 1 with the message and no stack", async () => {
        seedScreen();
        writeFileSync(join(root, SCREENS_DIR, "home.html"), "<!-- ac:tag -->");

        const result = await design(["build", "--dir", root]);

        expect(result).toEqual({ code: 1, out: "", err: `${SCREENS_DIR}/home.html:1: ac:tag is never closed\n` });
    });
});

describe("ac design tokens", () => {
    test("prints the CSS, and fails without DESIGN.md", async () => {
        const missing = await design(["tokens", "--dir", root]);
        writeFileSync(join(root, "DESIGN.md"), "---\nspacing:\n  md: 16px\n---\n");
        const printed = await design(["tokens", "--dir", root]);

        expect(missing).toEqual({ code: 1, out: "", err: `no DESIGN.md in ${root}\n` });
        expect(printed).toEqual({ code: 0, out: ":root {\n    --spacing-md: 16px;\n}\n", err: "" });
    });
});
