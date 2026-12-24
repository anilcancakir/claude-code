import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { SCREENS_DIR, writeAtomic } from "./design-build.ts";
import { DesignError } from "./design-tokens.ts";

/** The CSS width a screen is shot at without an `ac:width` meta: a common phone. */
export const DEFAULT_WIDTH = 390;

const MAX_WIDTH = 4096;
const VIEWPORT_HEIGHT = 844;
const DEVICE_SCALE = 2;
const STARTUP_TIMEOUT_MS = 15_000;
const SCREEN_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 5_000;
const POLL_MS = 50;
/** Enough PNG head to hold IHDR and the `ac-source` chunk stamped right after it. */
const PNG_HEAD_BYTES = 1024;

const SOURCE_KEYWORD = "ac-source";
const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const IHDR_END = 8 + 8 + 13 + 4;
const SETTLED = "document.fonts.ready"
    + ".then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))";
const META = /<meta\b[^>]*>/gi;
const ATTRIBUTE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

const ENV_CHROME = [
    "AC_CHROME_PATH",
    "CHROME_PATH",
    "PUPPETEER_EXECUTABLE_PATH",
];
const FIXED_CHROME = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/opt/google/chrome/chrome",
];
const PATH_CHROME = [
    "google-chrome-stable",
    "google-chrome",
    "chromium-browser",
    "chromium",
    "microsoft-edge",
];

/** Stops macOS cloning the Chrome app bundle on each launch; the clone can outlive the browser. */
export const DISABLE_CODE_SIGN_CLONE = "--disable-features=MacAppCodeSignClone";

/** The env variables `findChrome` reads first, for the "no Chrome" warning. */
export const CHROME_ENV_VARS: readonly string[] = ENV_CHROME;

export interface ShotTarget {
    readonly stem: string;
    /** Absolute path of `<stem>.html`. */
    readonly html: string;
    /** Absolute path of the `<stem>.png` written beside it. */
    readonly png: string;
}

export interface ShotResult {
    readonly stem: string;
    readonly png: string;
    /** Why this screen has no new PNG; absent when it was written. */
    readonly error?: string;
}

export interface ShootOptions {
    readonly onResult: (result: ShotResult) => void;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_unused, index) => {
    let crc = index;
    for (let bit = 0; bit < 8; bit += 1) {
        crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    return crc >>> 0;
});

/** The CRC-32 (IEEE, reflected) PNG chunks carry over their type and data. */
export function crc32(bytes: Uint8Array): number {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

/** `sha256:<hex>` of the screen bytes, the text of the `ac-source` chunk. */
export function sourceHash(html: Uint8Array): string {
    return `sha256:${createHash("sha256").update(html).digest("hex")}`;
}

/** `png` with a `tEXt` chunk `ac-source` = `hash` inserted right after IHDR. */
export function stampSourceHash(png: Uint8Array, hash: string): Uint8Array {
    const text = Buffer.from(`${SOURCE_KEYWORD}\0${hash}`, "latin1");
    return Buffer.concat([
        png.subarray(0, IHDR_END),
        pngChunk("tEXt", text),
        png.subarray(IHDR_END),
    ]);
}

/** The `ac-source` text of a PNG (or of its head), or undefined for one without it or bytes that are no PNG. */
export function readSourceHash(png: Uint8Array): string | undefined {
    const bytes = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
    if (bytes.length < PNG_SIGNATURE.length || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
        return undefined;
    }
    for (let offset = PNG_SIGNATURE.length; offset + 12 <= bytes.length;) {
        const length = bytes.readUInt32BE(offset);
        const end = offset + 12 + length;
        if (end > bytes.length) {
            return undefined;
        }
        const type = bytes.toString("latin1", offset + 4, offset + 8);
        if (type === "IEND") {
            return undefined;
        }
        if (type === "tEXt") {
            const data = bytes.toString("latin1", offset + 8, offset + 8 + length);
            const separator = data.indexOf("\0");
            if (data.slice(0, separator) === SOURCE_KEYWORD) {
                return data.slice(separator + 1);
            }
        }
        offset = end;
    }
    return undefined;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
    const body = Buffer.concat([
        Buffer.from(type, "latin1"),
        data,
    ]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([
        length,
        body,
        crc,
    ]);
}

/**
 * A screen is shot when the build just changed it, when it has no PNG, or when its PNG's `ac-source` hash no
 * longer matches the html. A PNG without the chunk came from another tool and is left alone.
 */
export function shouldShoot(input: {
    readonly changed: boolean;
    readonly force: boolean;
    readonly png: Uint8Array | undefined;
    readonly hash: string;
}): boolean {
    if (input.changed || input.force || input.png === undefined) {
        return true;
    }
    const stamped = readSourceHash(input.png);
    return stamped !== undefined && stamped !== input.hash;
}

/** The screens among `files` (`<stem>.html` names) that need a new PNG, in `files` order. */
export function staleShots(
    root: string,
    files: readonly string[],
    options: { readonly changed: readonly string[]; readonly force: boolean },
): ShotTarget[] {
    const dir = join(root, SCREENS_DIR);
    return files
        .map((file): ShotTarget => {
            const stem = file.slice(0, -".html".length);
            return { stem, html: join(dir, file), png: join(dir, `${stem}.png`) };
        })
        .filter((target, index) => {
            const changed = options.changed.includes(files[index] ?? "");
            if (changed || options.force) {
                return true;
            }
            return shouldShoot({
                changed,
                force: options.force,
                png: existsSync(target.png) ? readHead(target.png) : undefined,
                hash: sourceHash(readFileSync(target.html)),
            });
        });
}

function readHead(path: string): Uint8Array {
    const head = Buffer.alloc(PNG_HEAD_BYTES);
    const fd = openSync(path, "r");
    try {
        return head.subarray(0, readSync(fd, head, 0, PNG_HEAD_BYTES, 0));
    } finally {
        closeSync(fd);
    }
}

/**
 * The CSS width to shoot `html` at: its `<meta name="ac:width">`, else the default. The width lives in the screen so
 * it is part of the hashed source, and every later shot of the screen keeps it.
 */
export function screenWidth(html: string): number {
    const meta = metaWidth(html);
    return meta === undefined ? DEFAULT_WIDTH : parseWidth(meta, "<meta name=\"ac:width\">");
}

/** A whole number of CSS px from 1 to 4096; `where` names the source in the error. */
export function parseWidth(raw: string, where: string): number {
    const width = /^[1-9]\d{0,3}$/.test(raw) ? Number(raw) : Number.NaN;
    if (!(width <= MAX_WIDTH)) {
        throw new DesignError(`${where}: "${raw}" is not a width in CSS px (1 to ${MAX_WIDTH})`);
    }
    return width;
}

function metaWidth(html: string): string | undefined {
    for (const [tag] of html.matchAll(META)) {
        const attributes = new Map<string, string>();
        for (const [, name = "", double, single, bare] of tag.matchAll(ATTRIBUTE)) {
            attributes.set(name.toLowerCase(), double ?? single ?? bare ?? "");
        }
        if (attributes.get("name") === "ac:width") {
            return attributes.get("content") ?? "";
        }
    }
    return undefined;
}

/**
 * The Chrome (or Chromium, Edge) to shoot with: the first env variable naming an existing file, then the usual
 * macOS and Linux install paths, then the Linux binary names on PATH.
 */
export function findChrome(
    env: Readonly<Record<string, string | undefined>>,
    fileExists: (path: string) => boolean,
): string | undefined {
    const fromEnv = ENV_CHROME.map((name) => env[name] ?? "").filter((path) => path !== "");
    const dirs = (env["PATH"] ?? "").split(delimiter).filter((dir) => dir !== "");
    const onPath = PATH_CHROME.flatMap((name) => dirs.map((dir) => join(dir, name)));
    return [...fromEnv, ...FIXED_CHROME, ...onPath].find((path) => fileExists(path));
}

/** The arguments of the headless Chrome that `shootScreens` drives over DevTools, on its own `profile` directory. */
export function chromeArgs(profile: string): string[] {
    return [
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "--hide-scrollbars",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        // The only `--disable-features` allowed here: Chrome honours only the last one, so add features to its list.
        DISABLE_CODE_SIGN_CLONE,
        "about:blank",
    ];
}

/**
 * Shoots each target to its PNG with one headless Chrome over the DevTools Protocol, reporting every screen to
 * `onResult`. A screen that fails or passes its timeout is reported and skipped; Chrome failing to start throws.
 * Chrome is stopped and its temporary profile removed whatever happens.
 */
export async function shootScreens(
    chrome: string,
    targets: readonly ShotTarget[],
    options: ShootOptions,
): Promise<void> {
    const profile = mkdtempSync(join(tmpdir(), "ac-chrome-profile-"));
    const child = spawn(chrome, chromeArgs(profile), { stdio: "ignore" });
    let spawnError: Error | undefined;
    child.on("error", (error) => {
        spawnError = error;
    });
    let cdp: Cdp | undefined;
    try {
        cdp = await Cdp.open(await devToolsUrl(chrome, child, profile, () => spawnError));
        for (const target of targets) {
            options.onResult(await shootOne(cdp, target));
        }
    } finally {
        cdp?.close();
        await stopChrome(child);
        rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
}

/** Chrome writes the port and the browser target path to `DevToolsActivePort` once DevTools listens. */
async function devToolsUrl(
    chrome: string,
    child: ChildProcess,
    profile: string,
    spawnError: () => Error | undefined,
): Promise<string> {
    const file = join(profile, "DevToolsActivePort");
    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    for (;;) {
        const error = spawnError();
        if (error !== undefined) {
            throw new DesignError(`cannot start ${chrome}: ${error.message}`);
        }
        if (child.exitCode !== null || child.signalCode !== null) {
            throw new DesignError(`${chrome} exited during startup (${child.exitCode ?? child.signalCode})`);
        }
        const [port = "", path = ""] = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
        if (/^\d+$/.test(port.trim()) && path.trim().startsWith("/")) {
            return `ws://127.0.0.1:${port.trim()}${path.trim()}`;
        }
        if (Date.now() >= deadline) {
            throw new DesignError(`${chrome} did not open DevTools within ${STARTUP_TIMEOUT_MS / 1000} s`);
        }
        await delay(POLL_MS);
    }
}

async function stopChrome(child: ChildProcess): Promise<void> {
    if (child.pid === undefined) {
        return;
    }
    child.kill("SIGTERM");
    if (!(await exited(child, STOP_TIMEOUT_MS))) {
        child.kill("SIGKILL");
        await exited(child, STOP_TIMEOUT_MS);
    }
}

function exited(child: ChildProcess, ms: number): Promise<boolean> {
    if (child.exitCode !== null || child.signalCode !== null) {
        return Promise.resolve(true);
    }
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), ms);
        child.once("exit", () => {
            clearTimeout(timer);
            resolve(true);
        });
    });
}

async function shootOne(cdp: Cdp, target: ShotTarget): Promise<ShotResult> {
    // A capture still running after its timeout must not write a PNG the run already reported as failed.
    const run = { abandoned: false };
    try {
        const timeout = `timed out after ${SCREEN_TIMEOUT_MS / 1000} s`;
        await withTimeout(capture(cdp, target, run), SCREEN_TIMEOUT_MS, timeout, () => {
            run.abandoned = true;
        });
        return { stem: target.stem, png: target.png };
    } catch (error) {
        if (!(error instanceof Error)) {
            throw error;
        }
        return { stem: target.stem, png: target.png, error: error.message };
    }
}

async function capture(cdp: Cdp, target: ShotTarget, run: { readonly abandoned: boolean }): Promise<void> {
    // 1. Hash and size from the bytes about to render, so the stamp names exactly what the PNG shows.
    const html = readFileSync(target.html);
    const width = screenWidth(html.toString("utf8"));
    const targetId = stringField(await cdp.send("Target.createTarget", { url: "about:blank" }), "targetId");
    try {
        const sessionId = stringField(
            await cdp.send("Target.attachToTarget", { targetId, flatten: true }),
            "sessionId",
        );
        const page = (method: string, params: CdpParams = {}): Promise<CdpParams> => cdp.send(
            method,
            params,
            sessionId,
        );

        // 2. A phone-like viewport, reduced motion so the shot catches the settled state.
        await page("Page.enable");
        await page("Emulation.setDeviceMetricsOverride", {
            width,
            height: VIEWPORT_HEIGHT,
            deviceScaleFactor: DEVICE_SCALE,
            // Desktop emulation lays the page out at exactly `width`, with or without a viewport meta.
            mobile: false,
        });
        await page("Emulation.setEmulatedMedia", {
            features: [
                { name: "prefers-reduced-motion", value: "reduce" },
                { name: "prefers-color-scheme", value: "light" },
            ],
        });

        // 3. Load, then wait for the web fonts and two frames so layout has settled.
        const loaded = cdp.once("Page.loadEventFired", sessionId);
        const navigation = await page("Page.navigate", { url: pathToFileURL(target.html).href });
        if (typeof navigation["errorText"] === "string") {
            throw new DesignError(`cannot load ${target.html}: ${navigation["errorText"]}`);
        }
        await loaded;
        const settled = await page("Runtime.evaluate", {
            expression: SETTLED,
            awaitPromise: true,
        });
        if (settled["exceptionDetails"] !== undefined) {
            throw new DesignError("the page did not settle (document.fonts.ready failed)");
        }

        // 4. Clip to the full content height; the scale of 1 keeps the device scale, so the PNG is width * 2.
        const metrics = await page("Page.getLayoutMetrics");
        const size = metrics["cssContentSize"] as { height?: unknown } | undefined;
        if (typeof size?.height !== "number") {
            throw new DesignError("Chrome reported no content size");
        }
        const height = Math.max(1, Math.ceil(size.height));
        const shot = await page("Page.captureScreenshot", {
            format: "png",
            captureBeyondViewport: true,
            clip: { x: 0, y: 0, width, height, scale: 1 },
        });
        const png = Buffer.from(stringField(shot, "data"), "base64");
        if (!run.abandoned) {
            writeAtomic(target.png, stampSourceHash(png, sourceHash(html)));
        }
    } finally {
        await cdp.send("Target.closeTarget", { targetId });
    }
}

async function withTimeout<T>(work: Promise<T>, ms: number, message: string, onTimeout: () => void): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
            onTimeout();
            reject(new DesignError(message));
        }, ms);
    });
    try {
        return await Promise.race([
            work,
            timeout,
        ]);
    } finally {
        clearTimeout(timer);
    }
}

function stringField(result: CdpParams, key: string): string {
    const value = result[key];
    if (typeof value !== "string") {
        throw new DesignError(`Chrome DevTools answered without "${key}"`);
    }
    return value;
}

type CdpParams = Record<string, unknown>;

interface PendingCall {
    readonly resolve: (result: CdpParams) => void;
    readonly reject: (error: Error) => void;
}

interface CdpMessage {
    readonly id?: number;
    readonly method?: string;
    readonly sessionId?: string;
    readonly result?: CdpParams;
    readonly error?: { readonly message?: string };
}

/** A minimal DevTools Protocol client over the browser WebSocket; page commands carry a flat `sessionId`. */
class Cdp {
    private nextId = 1;
    private closed: Error | undefined;
    private readonly pending = new Map<number, PendingCall>();
    private readonly waiters = new Set<{ method: string; sessionId: string; resolve: () => void }>();

    private constructor(private readonly socket: WebSocket) {
        socket.addEventListener("message", (event) => this.receive(String(event.data)));
        socket.addEventListener("close", () => this.fail(new DesignError("Chrome closed the DevTools connection")));
    }

    static open(url: string): Promise<Cdp> {
        return new Promise((resolve, reject) => {
            const socket = new WebSocket(url);
            socket.addEventListener("open", () => resolve(new Cdp(socket)), { once: true });
            socket.addEventListener("error", () => {
                reject(new DesignError(`cannot connect to Chrome DevTools at ${url}`));
            }, { once: true });
        });
    }

    send(method: string, params: CdpParams = {}, sessionId?: string): Promise<CdpParams> {
        if (this.closed !== undefined) {
            return Promise.reject(this.closed);
        }
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            const session = sessionId === undefined ? {} : { sessionId };
            this.socket.send(JSON.stringify({ id, method, params, ...session }));
        });
    }

    /** Resolves on the next `method` event of the session; register it before the command that triggers it. */
    once(method: string, sessionId: string): Promise<void> {
        return new Promise((resolve) => {
            this.waiters.add({ method, sessionId, resolve });
        });
    }

    close(): void {
        this.socket.close();
    }

    private receive(data: string): void {
        const message = JSON.parse(data) as CdpMessage;
        if (message.id !== undefined) {
            const call = this.pending.get(message.id);
            this.pending.delete(message.id);
            if (message.error !== undefined) {
                call?.reject(new DesignError(`Chrome DevTools: ${message.error.message ?? "unknown error"}`));
            } else {
                call?.resolve(message.result ?? {});
            }
            return;
        }
        for (const waiter of this.waiters) {
            if (waiter.method === message.method && waiter.sessionId === message.sessionId) {
                this.waiters.delete(waiter);
                waiter.resolve();
            }
        }
    }

    private fail(error: Error): void {
        this.closed = error;
        for (const call of this.pending.values()) {
            call.reject(error);
        }
        this.pending.clear();
    }
}
