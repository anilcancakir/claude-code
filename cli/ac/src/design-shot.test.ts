import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCREENS_DIR } from "./design-build.ts";
import { DesignError } from "./design-tokens.ts";
import {
    chromeArgs,
    crc32,
    DEFAULT_WIDTH,
    findChrome,
    parseWidth,
    readSourceHash,
    screenWidth,
    shootScreens,
    shouldShoot,
    sourceHash,
    staleShots,
    stampSourceHash,
} from "./design-shot.ts";

/** A 1x1 RGBA PNG: signature, IHDR, IDAT, IEND. */
const TINY_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
);

const HASH = `sha256:${"ab".repeat(32)}`;

const roots: string[] = [];

afterAll(() => {
    for (const root of roots) {
        rmSync(root, { recursive: true, force: true });
    }
});

function project(): string {
    const root = mkdtempSync(join(tmpdir(), "ac-design-shot-"));
    roots.push(root);
    mkdirSync(join(root, SCREENS_DIR), { recursive: true });
    return root;
}

function chunkTypes(png: Uint8Array): string[] {
    const view = Buffer.from(png);
    const types: string[] = [];
    for (let offset = 8; offset < view.length;) {
        const length = view.readUInt32BE(offset);
        types.push(view.toString("latin1", offset + 4, offset + 8));
        offset += 12 + length;
    }
    return types;
}

describe("crc32", () => {
    test("matches the standard check value and the IHDR CRC a real PNG carries", () => {
        const ihdr = TINY_PNG.subarray(12, 12 + 4 + 13);
        const stored = TINY_PNG.readUInt32BE(12 + 4 + 13);

        expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
        expect(crc32(ihdr)).toBe(stored);
    });
});

describe("ac-source chunk", () => {
    test("a stamped PNG carries the hash in a tEXt chunk right after IHDR, with a valid CRC", () => {
        const stamped = Buffer.from(stampSourceHash(TINY_PNG, HASH));
        const text = 8 + 12 + 13;
        const length = stamped.readUInt32BE(text);
        const body = stamped.subarray(text + 4, text + 8 + length);

        expect(chunkTypes(stamped)).toEqual(["IHDR", "tEXt", "IDAT", "IEND"]);
        expect(body.subarray(4).toString("latin1")).toBe(`ac-source\0${HASH}`);
        expect(stamped.readUInt32BE(text + 8 + length)).toBe(crc32(body));
        expect(readSourceHash(stamped)).toBe(HASH);
    });

    test("reads nothing from a PNG without the chunk, or from bytes that are not a PNG", () => {
        expect(readSourceHash(TINY_PNG)).toBeUndefined();
        expect(readSourceHash(Buffer.from("not a png at all"))).toBeUndefined();
        expect(readSourceHash(TINY_PNG.subarray(0, 20))).toBeUndefined();
    });

    test("sourceHash is the sha256 of the bytes", () => {
        const bytes = Buffer.from("<p>hi</p>");

        expect(sourceHash(bytes)).toBe(`sha256:${createHash("sha256").update(bytes).digest("hex")}`);
    });
});

describe("shouldShoot", () => {
    const stamped = stampSourceHash(TINY_PNG, HASH);
    const other = `sha256:${"cd".repeat(32)}`;

    test("shoots a changed screen, a missing png and a png whose ac-source hash is stale", () => {
        expect(shouldShoot({ changed: true, force: false, png: stamped, hash: HASH })).toBe(true);
        expect(shouldShoot({ changed: false, force: false, png: undefined, hash: HASH })).toBe(true);
        expect(shouldShoot({ changed: false, force: false, png: stamped, hash: other })).toBe(true);
    });

    test("leaves a current png alone, and a png without the chunk unless changed or forced", () => {
        expect(shouldShoot({ changed: false, force: false, png: stamped, hash: HASH })).toBe(false);
        expect(shouldShoot({ changed: false, force: false, png: TINY_PNG, hash: HASH })).toBe(false);
        expect(shouldShoot({ changed: true, force: false, png: TINY_PNG, hash: HASH })).toBe(true);
        expect(shouldShoot({ changed: false, force: true, png: TINY_PNG, hash: HASH })).toBe(true);
    });
});

describe("staleShots", () => {
    test("picks the changed, the unshot and the hand-edited screens, never a legacy png", () => {
        const root = project();
        const screens = join(root, SCREENS_DIR);
        for (const stem of ["built", "new", "current", "edited", "legacy"]) {
            writeFileSync(join(screens, `${stem}.html`), `<p>${stem}</p>`);
        }
        const stamp = (stem: string, html: string): void => {
            writeFileSync(join(screens, `${stem}.png`), stampSourceHash(TINY_PNG, sourceHash(Buffer.from(html))));
        };
        stamp("built", "<p>built</p>");
        stamp("current", "<p>current</p>");
        stamp("edited", "<p>before</p>");
        writeFileSync(join(screens, "legacy.png"), TINY_PNG);
        const files = ["built.html", "current.html", "edited.html", "legacy.html", "new.html"];

        const picked = staleShots(root, files, { changed: ["built.html"], force: false });
        const forced = staleShots(root, ["legacy.html"], { changed: [], force: true });

        expect(picked.map(({ stem }) => stem)).toEqual(["built", "edited", "new"]);
        expect(picked[0]).toEqual({
            stem: "built",
            html: join(screens, "built.html"),
            png: join(screens, "built.png"),
        });
        expect(forced.map(({ stem }) => stem)).toEqual(["legacy"]);
    });
});

describe("width", () => {
    test("the ac:width meta, else the default", () => {
        const meta = "<head><meta charset=\"utf-8\"><meta content=\"1280\" name=\"ac:width\"></head>";

        expect(screenWidth("<head></head>")).toBe(DEFAULT_WIDTH);
        expect(DEFAULT_WIDTH).toBe(390);
        expect(screenWidth(meta)).toBe(1280);
        expect(screenWidth("<meta name='ac:width' content='768'>")).toBe(768);
    });

    test("rejects a width that is not a whole number of CSS px in range", () => {
        expect(parseWidth("1280", "--width")).toBe(1280);
        for (const raw of ["", "abc", "12.5", "-3", "0", "99999", "1e3"]) {
            expect(() => parseWidth(raw, "--width")).toThrow(DesignError);
        }
        expect(() => screenWidth("<meta name=\"ac:width\" content=\"wide\">"))
            .toThrow("<meta name=\"ac:width\">: \"wide\" is not a width in CSS px (1 to 4096)");
    });
});

describe("findChrome", () => {
    const mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

    test("an env var naming an existing file wins, in AC_CHROME_PATH, CHROME_PATH, PUPPETEER order", () => {
        const exists = (paths: string[]) => (path: string): boolean => paths.includes(path);
        const env = { AC_CHROME_PATH: "/a", CHROME_PATH: "/b", PUPPETEER_EXECUTABLE_PATH: "/c" };

        expect(findChrome(env, exists(["/a", "/b", "/c", mac]))).toBe("/a");
        expect(findChrome(env, exists(["/b", "/c", mac]))).toBe("/b");
        expect(findChrome(env, exists(["/c", mac]))).toBe("/c");
        expect(findChrome(env, exists([mac]))).toBe(mac);
    });

    test("then the macOS apps in order, the Linux path, then the PATH names in order", () => {
        const exists = (paths: string[]) => (path: string): boolean => paths.includes(path);
        const canary = "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary";
        const edge = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
        const env = { PATH: "/usr/local/bin:/usr/bin" };

        expect(findChrome(env, exists([edge, canary]))).toBe(canary);
        expect(findChrome(env, exists(["/usr/bin/chromium", "/opt/google/chrome/chrome"])))
            .toBe("/opt/google/chrome/chrome");
        expect(findChrome(env, exists(["/usr/bin/chromium", "/usr/bin/google-chrome"])))
            .toBe("/usr/bin/google-chrome");
        expect(findChrome(env, exists(["/usr/bin/chromium", "/usr/local/bin/chromium"])))
            .toBe("/usr/local/bin/chromium");
        expect(findChrome({}, exists(["/usr/bin/chromium"]))).toBeUndefined();
        expect(findChrome(env, exists([]))).toBeUndefined();
    });
});

describe("chromeArgs", () => {
    test("disables the macOS code-sign clone in one switch and uses the given profile", () => {
        const args = chromeArgs("/tmp/some-profile");
        const disabled = args.filter((arg) => arg.startsWith("--disable-features="));

        expect(disabled).toHaveLength(1);
        expect(disabled[0]).toContain("MacAppCodeSignClone");
        expect(args).toContain("--user-data-dir=/tmp/some-profile");
    });
});

const CHROME = findChrome(process.env, existsSync);

describe("shootScreens", () => {
    test.skipIf(CHROME === undefined)("shoots a full-page PNG at twice the CSS width, stamped", async () => {
        const root = project();
        const html = join(root, SCREENS_DIR, "tiny.html");
        writeFileSync(html, [
            "<!DOCTYPE html>",
            "<html><head>",
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">",
            "<meta name=\"ac:width\" content=\"320\">",
            "</head>",
            "<body style=\"margin:0\"><div style=\"height:1200px;background:#1D6B3A\">tiny</div></body></html>",
            "",
        ].join("\n"));
        const results: Array<{ stem: string; error?: string }> = [];

        await shootScreens(
            CHROME ?? "",
            [
                { stem: "tiny", html, png: join(root, SCREENS_DIR, "tiny.png") },
                { stem: "gone", html: join(root, SCREENS_DIR, "gone.html"), png: join(root, SCREENS_DIR, "gone.png") },
            ],
            { onResult: (result) => results.push(result) },
        );

        const png = readFileSync(join(root, SCREENS_DIR, "tiny.png"));
        expect(results.map(({ stem, error }) => [stem, error === undefined])).toEqual([
            ["tiny", true],
            ["gone", false],
        ]);
        expect(png.subarray(0, 8)).toEqual(TINY_PNG.subarray(0, 8));
        expect(png.toString("latin1", 12, 16)).toBe("IHDR");
        expect(png.readUInt32BE(16)).toBe(640);
        expect(png.readUInt32BE(20)).toBe(2400);
        expect(readSourceHash(png)).toBe(sourceHash(readFileSync(html)));
        expect(existsSync(join(root, SCREENS_DIR, "gone.png"))).toBe(false);
        expect(await chromeGone()).toBe(true);
    }, 60_000);
});

/** Chrome's helper processes exit a moment after the browser process the batch waits for. */
async function chromeGone(): Promise<boolean> {
    for (let attempt = 0; attempt < 50; attempt += 1) {
        if (spawnSync("pgrep", ["-f", "ac-chrome-profile-"]).status === 1) {
            return true;
        }
        await Bun.sleep(100);
    }
    return false;
}

afterAll(() => {
    spawnSync("pkill", ["-KILL", "-f", "ac-chrome-profile-"]);
});
