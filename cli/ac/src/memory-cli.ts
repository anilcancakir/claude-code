import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { InvalidArgumentError } from "commander";
import type { Command } from "commander";
import { resolveProjectsRoot } from "./history-search.ts";
import {
    backupMemory,
    fixIndex,
    formatPart,
    formatScan,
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
                "Print one line per note that needs judgement (orphan, near-duplicate, dead file path, finished or "
                    + "open work, cold, long) and the expired work notes. Writes nothing.",
            ),
    )
        .option("--all", "Include notes unchanged since the last mark.")
        .option("--limit <n>", "Most flagged notes to print.", parseLimit, DEFAULT_LIMIT)
        .option("--part <i/n>", "Print only share i of n of the flagged notes, all of it.", parsePart)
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
            .description("Remove index lines pointing at nothing and link every orphan note. Edits indexes only."),
    )
        .action((opts: LocationOpts): void => {
            run(opts, (location) => {
                const { removed, added } = fixIndex(location.memoryDir);
                const lines = [
                    ...removed.map((change) => `removed ${change.index}: ${change.line}`),
                    ...added.map((change) => `added ${change.index}: ${change.line}`),
                ];
                process.stdout.write(`${lines.length === 0 ? "nothing to change" : lines.join("\n")}\n`);
            });
        });

    withLocationOptions(
        memory
            .command("mark")
            .description("Record every note's content and current signals as audited, so scan skips them."),
    )
        .option("--except <files...>", "Notes nobody judged, by file name; the next scan shows them again.")
        .action((opts: LocationOpts & { except?: string[] }): void => {
            run(opts, (location) => {
                const count = markAudited({ ...location, except: opts.except, now: new Date() });
                process.stdout.write(`marked ${count} notes as audited\n`);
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
