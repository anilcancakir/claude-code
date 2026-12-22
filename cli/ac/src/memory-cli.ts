import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { InvalidArgumentError } from "commander";
import type { Command } from "commander";
import { resolveProjectsRoot } from "./history-search.ts";
import {
    backupMemory,
    fixIndex,
    formatPart,
    formatScan,
    lostPointers,
    markAudited,
    projectKey,
    scanMemory,
} from "./memory-audit.ts";

const DEFAULT_LIMIT = 60;

interface LocationOpts {
    readonly dir: string;
    readonly memoryDir?: string;
}

interface Location {
    readonly memoryDir: string;
    readonly projectDir: string;
}

interface Part {
    readonly index: number;
    readonly of: number;
}

/** Registers `ac memory scan|backup|fix-index|mark`; each exits 2 when there is no memory directory. */
export function registerMemoryCommands(program: Command): void {
    const memory = program
        .command("memory")
        .description("Audit one project's Claude Code auto-memory: flag, back up, repair the index, record.");

    withLocationOptions(
        memory
            .command("scan")
            .description(
                "Print one line per note that needs attention (orphan, near-duplicate, dead file path, finished or "
                    + "open work, cold, over its budget), the indexes to compact and the expired work notes. "
                    + "Writes nothing.",
            ),
    )
        .option("--all", "Include notes unchanged since the last mark.")
        .option("--limit <n>", "Most flagged notes to print.", parseLimit, DEFAULT_LIMIT)
        .option("--part <i/n>", "Print only share i of n of the flagged notes that need judging.", parsePart)
        .action((opts: LocationOpts & { all?: boolean; limit: number; part?: Part }): void => {
            run(opts, (location) => {
                const report = scanMemory({ ...location, all: opts.all === true, now: new Date() });
                const text = opts.part === undefined
                    ? formatScan(report, opts.limit)
                    : formatPart(report, opts.part.index, opts.part.of);
                process.stdout.write(`${text}\n`);
            });
        });

    withLocationOptions(
        memory
            .command("backup")
            .description("Copy the memory and work directories to a new memory-backups/<UTC stamp>/ and print it."),
    )
        .action((opts: LocationOpts): void => {
            run(opts, (location) => {
                process.stdout.write(`${backupMemory(location.memoryDir, new Date())}\n`);
            });
        });

    withLocationOptions(
        memory
            .command("fix-index")
            .description(
                "Remove index lines pointing at nothing and link every orphan note and unlinked sub-index. Edits "
                    + "indexes only.",
            ),
    )
        .option("--before <backup>", "Also name each file an index linked in this backup and none links now.")
        .action((opts: LocationOpts & { before?: string }): void => {
            run(opts, (location) => {
                if (opts.before !== undefined && !existsSync(join(opts.before, "memory"))) {
                    process.stderr.write(`ac memory: no backup at ${opts.before}\n`);
                    process.exitCode = 2;

                    return;
                }
                const { removed, added } = fixIndex(location.memoryDir);
                const changes = [
                    ...removed.map((change) => `removed ${change.index}: ${change.line}`),
                    ...added.map((change) => `added ${change.index}: ${change.line}`),
                ];
                const lost = opts.before === undefined ? [] : lostPointers(location.memoryDir, opts.before);
                const lines = [
                    ...(changes.length === 0 ? ["nothing to change"] : changes),
                    ...lost.map((target) => `lost pointer: ${target}`),
                ];
                process.stdout.write(`${lines.join("\n")}\n`);
            });
        });

    withLocationOptions(
        memory
            .command("mark")
            .description(
                "Record every note's content and current signals as audited, so scan skips them, and list what is "
                    + "still over its budget.",
            ),
    )
        .option("--except <files...>", "Notes nobody judged, by file name; the next scan shows them again.")
        .action((opts: LocationOpts & { except?: string[] }): void => {
            run(opts, (location) => {
                const { marked, overBudget } = markAudited({ ...location, except: opts.except, now: new Date() });
                const lines = [
                    `marked ${marked} notes as audited`,
                    ...(overBudget.length === 0 ? [] : ["still over budget or target:", ...overBudget]),
                ];
                process.stdout.write(`${lines.join("\n")}\n`);
            });
        });
}

function withLocationOptions(command: Command): Command {
    return command
        .option("--dir <path>", "Project directory.", process.cwd())
        .option("--memory-dir <path>", "Memory directory to use instead of the project's own.");
}

function parseLimit(value: string): number {
    if (!/^[1-9][0-9]*$/.test(value)) {
        throw new InvalidArgumentError("must be a positive integer");
    }

    return Number(value);
}

function parsePart(value: string): Part {
    const [, index, of] = /^([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(value) ?? [];
    if (index === undefined || of === undefined || Number(index) > Number(of)) {
        throw new InvalidArgumentError("must be i/n with i from 1 to n");
    }

    return { index: Number(index), of: Number(of) };
}

/** Resolves the directories and hands them to `action`, or reports a missing memory directory with exit 2. */
function run(opts: LocationOpts, action: (location: Location) => void): void {
    const projectDir = resolve(opts.dir);
    const memoryDir = opts.memoryDir === undefined
        ? join(resolveProjectsRoot(), projectKey(projectDir), "memory")
        : resolve(opts.memoryDir);
    if (!statSync(memoryDir, { throwIfNoEntry: false })?.isDirectory()) {
        process.stderr.write(`ac memory: no memory directory at ${memoryDir}\n`);
        process.exitCode = 2;

        return;
    }
    action({ memoryDir, projectDir });
}
