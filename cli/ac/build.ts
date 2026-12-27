import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR: string = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT: string = join(SCRIPT_DIR, "..", "..");
const OUT_DIR: string = join(REPO_ROOT, "plugins", "ac", "cli");
const STAGING_DIR: string = join(REPO_ROOT, "plugins", "ac", ".cli-build");
const OUT_FILE: string = join(STAGING_DIR, "ac.js");
const OUT_MANIFEST: string = join(STAGING_DIR, "package.json");
const ENTRY: string = join(SCRIPT_DIR, "src", "index.ts");
const OPENCODE_OUT_FILE: string = join(STAGING_DIR, "opencode-claude.js");
const OPENCODE_ENTRY: string = join(SCRIPT_DIR, "src", "opencode-claude-plugin.ts");
const REPLACE_ENTRY: string = join(SCRIPT_DIR, "src", "replace-main.ts");
const SHEBANG: string = "#!/usr/bin/env node\n";
const PROXY_OUT_DIR: string = join(REPO_ROOT, "plugins", "ac-lsp", "bin");
const PROXY_STAGING_DIR: string = join(REPO_ROOT, "plugins", "ac-lsp", ".bin-build");
const PROXY_OUT_FILE: string = join(PROXY_STAGING_DIR, "lsp-proxy.js");
const PROXY_OUT_MANIFEST: string = join(PROXY_STAGING_DIR, "package.json");
const PROXY_ENTRY: string = join(SCRIPT_DIR, "src", "lsp-proxy-main.ts");

/**
 * Emitted beside the bundle so Node reads `ac.js` as ESM on every version.
 *
 * Without it, a `.js` file holding `import` statements is parsed as CommonJS and throws
 * "Cannot use import statement outside a module". Node only guesses the module type for us from
 * 20.19.0 and 22.7.0 onward, where syntax detection is unflagged by default; on 18.x it never
 * happens, and on 20.0 to 20.18 and 22.0 to 22.6 it does not either. The MCP server this bundle
 * serves therefore died on any older runtime while working on the author's machine, which is the
 * worst shape a bug can take.
 *
 * `type: module` is the explicit form and costs nothing. It also removes the dependency on a
 * heuristic that a future Node could change.
 */
const OUT_MANIFEST_BODY: string = `${JSON.stringify({ type: "module" }, null, 4)}\n`;

/**
 * Moves a finished build over `outDir` file by file and removes what the build no longer emits. Open sessions
 * start these files at any moment, so the directory is never empty: a session that started its MCP server or a
 * language server while the old one was deleted got "Cannot find module" and showed a crash. The staging
 * directory sits beside the output, on the same disk (a rename is atomic) and at the same depth (the source map's
 * relative paths stay right).
 */
async function publish(stagingDir: string, outDir: string): Promise<void> {
    await mkdir(outDir, {
        recursive: true,
    });
    const built = await readdir(stagingDir);
    for (const name of built) {
        await rename(join(stagingDir, name), join(outDir, name));
        console.log(`Built ${join(outDir, name)}`);
    }
    for (const name of await readdir(outDir)) {
        if (!built.includes(name)) {
            await rm(join(outDir, name), {
                recursive: true,
            });
        }
    }
    await rm(stagingDir, {
        recursive: true,
    });
}

// A build that failed half way leaves its staging directory behind.
for (const directory of [STAGING_DIR, PROXY_STAGING_DIR]) {
    await rm(directory, {
        recursive: true,
        force: true,
    });
}

const result = await Bun.build({
    entrypoints: [
        ENTRY,
    ],
    outdir: STAGING_DIR,
    naming: {
        entry: "ac.js",
    },
    target: "node",
    format: "esm",
    sourcemap: "external",
    minify: false,
});

if (!result.success) {
    for (const log of result.logs) {
        console.error(log);
    }
    process.exit(1);
}

const bundled: string = await readFile(OUT_FILE, "utf8");

await writeFile(OUT_FILE, `${SHEBANG}${bundled}`);
await chmod(OUT_FILE, 0o755);
await writeFile(OUT_MANIFEST, OUT_MANIFEST_BODY);

// The opencode plugin lands beside ac.js and relies on the same `type: module` manifest. opencode loads
// it by file path, so it has no shebang and needs no executable bit.
const opencodeResult = await Bun.build({
    entrypoints: [
        OPENCODE_ENTRY,
    ],
    outdir: STAGING_DIR,
    naming: {
        entry: "opencode-claude.js",
    },
    target: "node",
    format: "esm",
    minify: false,
});

if (!opencodeResult.success) {
    for (const log of opencodeResult.logs) {
        console.error(log);
    }
    process.exit(1);
}

// ac-replace runs thousands of times a week, and Node spends most of each run loading the whole CLI, so it gets a
// bundle of its own.
const replaceResult = await Bun.build({
    entrypoints: [
        REPLACE_ENTRY,
    ],
    outdir: STAGING_DIR,
    naming: {
        entry: "replace.js",
    },
    target: "node",
    format: "esm",
    minify: false,
});

if (!replaceResult.success) {
    for (const log of replaceResult.logs) {
        console.error(log);
    }
    process.exit(1);
}

await publish(STAGING_DIR, OUT_DIR);

// The ac-lsp plugin ships its own copy of the LSP proxy: a plugin cannot reach into another plugin's
// directory at runtime, and the proxy needs nothing the ac bundle carries.
const proxyResult = await Bun.build({
    entrypoints: [
        PROXY_ENTRY,
    ],
    outdir: PROXY_STAGING_DIR,
    naming: {
        entry: "lsp-proxy.js",
    },
    target: "node",
    format: "esm",
    minify: false,
});

if (!proxyResult.success) {
    for (const log of proxyResult.logs) {
        console.error(log);
    }
    process.exit(1);
}

const proxyBundled: string = await readFile(PROXY_OUT_FILE, "utf8");

await writeFile(PROXY_OUT_FILE, `${SHEBANG}${proxyBundled}`);
await chmod(PROXY_OUT_FILE, 0o755);
await writeFile(PROXY_OUT_MANIFEST, OUT_MANIFEST_BODY);

await publish(PROXY_STAGING_DIR, PROXY_OUT_DIR);
