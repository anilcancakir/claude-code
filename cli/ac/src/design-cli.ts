import { existsSync, mkdirSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import type { Command } from "commander";
import { buildScreens, COMPONENTS_DIR, PROMPTS_DIR, SCREENS_DIR, selectScreens } from "./design-build.ts";
import {
    CHROME_ENV_VARS,
    findChrome,
    shootScreens,
    staleShots,
} from "./design-shot.ts";
import type { ShotTarget } from "./design-shot.ts";
import { DESIGN_FILE, DesignError, readDesignTokens } from "./design-tokens.ts";
import { ReviewStore } from "./review-store.ts";

interface DirOpts {
    readonly dir: string;
}

interface BuildOpts extends DirOpts {
    readonly check?: boolean;
    /** False under `--no-shots`. */
    readonly shots: boolean;
}

interface ShootOpts extends DirOpts {
    readonly force?: boolean;
}

/** Registers `ac design` and its subcommands on `program`. Design failures print to stderr and exit 1. */
export function registerDesignCommands(program: Command): void {
    const design = program
        .command("design")
        .description(
            "Self-contained HTML screens in <project>/.ac/design/ built from component partials "
                + "and the DESIGN.md tokens.",
        );
    const sub = (spec: string, description: string): Command => design
        .command(spec)
        .description(description)
        .option("--dir <path>", "Project root holding DESIGN.md and .ac/design/.", process.cwd());

    sub("init", "Create .ac/design/components/, screens/ and prompts/ (safe to repeat).")
        .action(guarded((opts: DirOpts): void => {
            const root = resolve(opts.dir);
            const created = [COMPONENTS_DIR, SCREENS_DIR, PROMPTS_DIR].filter((dir) => {
                const path = join(root, dir);
                if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
                    return false;
                }
                mkdirSync(path, { recursive: true });
                return true;
            });
            print(created.length === 0
                ? `design folders already exist in ${root}`
                : created.map((dir) => `created ${dir}/`).join("\n"));
        }));

    sub("build [stem...]", "Rebuild the marked regions of every screen, or of the named screens, then shoot the "
        + "PNG of each changed or stale screen.")
        .option("--check", "Write nothing; exit 1 when a screen would change.")
        .option("--no-shots", "Skip the PNG screenshots.")
        .action(guarded(async (stems: string[], opts: BuildOpts): Promise<void> => {
            const root = resolve(opts.dir);
            const check = opts.check === true;
            const report = buildScreens(root, { stems, check });
            for (const source of report.changed) {
                print(`${check ? "would change" : "built"} ${source}`);
            }
            for (const warning of report.warnings) {
                process.stderr.write(`warning: ${warning}\n`);
            }
            print(`${report.screens} screens, ${report.changed.length} ${check ? "would change" : "changed"}`);
            if (check && report.changed.length > 0) {
                process.exitCode = 1;
            }
            if (check || !opts.shots) {
                return;
            }
            const changed = report.changed.map((source) => basename(source));
            await shoot(root, staleShots(root, selectScreens(root, stems), { changed, force: false }), false);
        }));

    sub("shoot [stem...]", "Shoot the PNG of every stale screen, or of the named screens. The CSS width is the "
        + "screen's <meta name=\"ac:width\"> (default 390).")
        .option("--force", "Shoot even a current PNG or one another tool made.")
        .action(guarded(async (stems: string[], opts: ShootOpts): Promise<void> => {
            const root = resolve(opts.dir);
            const targets = staleShots(root, selectScreens(root, stems), { changed: [], force: opts.force === true });
            await shoot(root, targets, true);
            if (targets.length === 0) {
                print("0 shot");
            }
        }));

    sub("tokens", "Print the CSS generated from the DESIGN.md front matter.")
        .action(guarded((opts: DirOpts): void => {
            const root = resolve(opts.dir);
            const tokens = readDesignTokens(root);
            if (tokens === undefined) {
                throw new DesignError(`no ${DESIGN_FILE} in ${root}`);
            }
            for (const warning of tokens.warnings) {
                process.stderr.write(`warning: ${warning}\n`);
            }
            process.stdout.write(tokens.css);
        }));
}

/**
 * Shoots `targets`, printing each PNG written and a count, then rewrites the review README so it shows the new stills.
 * Without a Chrome it warns once; that fails only an explicit `shoot` (`required`), so a machine without one still
 * builds. A failed shot prints to stderr and sets exit code 1.
 */
async function shoot(root: string, targets: readonly ShotTarget[], required: boolean): Promise<void> {
    if (targets.length === 0) {
        return;
    }
    const chrome = findChrome(process.env, existsSync);
    if (chrome === undefined) {
        const vars = CHROME_ENV_VARS.join(", ");
        process.stderr.write(`warning: no Chrome found for the screen PNGs; set ${vars} or install Google Chrome\n`);
        if (required) {
            process.exitCode = 1;
        }
        return;
    }
    let shot = 0;
    let failed = 0;
    await shootScreens(chrome, targets, {
        onResult: ({ png, error }) => {
            const source = relative(root, png);
            if (error === undefined) {
                shot += 1;
                print(`shot ${source}`);
                return;
            }
            failed += 1;
            process.stderr.write(`${source}: ${error}\n`);
        },
    });
    print(`${shot} shot${failed === 0 ? "" : `, ${failed} failed`}`);
    const hub = new ReviewStore(root);
    if (shot > 0 && hub.exists()) {
        hub.refreshReadme();
    }
    if (failed > 0) {
        process.exitCode = 1;
    }
}

/** Wraps an action so a DesignError prints its message to stderr and sets exit code 1; anything else propagates. */
function guarded<A extends unknown[]>(action: (...args: A) => void | Promise<void>): (...args: A) => Promise<void> {
    return async (...args: A): Promise<void> => {
        try {
            await action(...args);
        } catch (error) {
            if (!(error instanceof DesignError)) {
                throw error;
            }
            process.stderr.write(`${error.message}\n`);
            process.exitCode = 1;
        }
    };
}

function print(text: string): void {
    process.stdout.write(`${text}\n`);
}
