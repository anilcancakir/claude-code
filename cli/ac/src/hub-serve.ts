import { spawn } from "node:child_process";
import { HubError } from "./hub-files.ts";

const DETACH_POLL_MS = 100;
const DETACH_TIMEOUT_MS = 5_000;

/** Runs this same entry script again as `<command> serve` in its own session, so it outlives the caller. */
export function relaunchServe(command: string, root: string, port: number | undefined): void {
    const script = process.argv[1];
    if (script === undefined) {
        throw new HubError("cannot start the server in the background: the ac entry script path is unknown");
    }
    const args = [command, "serve", "--dir", root, ...(port === undefined ? [] : ["--port", String(port)])];
    spawn(process.execPath, [...process.execArgv, script, ...args], { detached: true, stdio: "ignore" }).unref();
}

/** Polls `read` until the relaunched `<command>` server shows up; HubError after 5 s. */
export async function waitForServer<T>(command: string, read: () => T | undefined): Promise<T> {
    const deadline = Date.now() + DETACH_TIMEOUT_MS;
    for (;;) {
        const found = read();
        if (found !== undefined) {
            return found;
        }
        if (Date.now() >= deadline) {
            throw new HubError(`${command} server did not start within ${DETACH_TIMEOUT_MS / 1000} s`);
        }
        await sleep(DETACH_POLL_MS);
    }
}

/** Opens `url` in the default browser; a failure to launch it is one stderr line, never a throw. */
export function openBrowser(url: string): void {
    const child = spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], {
        detached: true,
        stdio: "ignore",
    });
    child.on("error", (error) => {
        process.stderr.write(`could not open the browser: ${error.message}\n`);
    });
    child.unref();
}

export function sleep(ms: number): Promise<void> {
    return new Promise((done) => setTimeout(done, ms));
}
