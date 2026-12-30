import { statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { Command, Option } from "commander";
import { MCP_CLIENTS, runMcpProxy } from "./mcp.ts";
import type { McpClient } from "./mcp.ts";
import { AC_VERSION } from "./version.ts";
import { scaffoldPlan } from "./plan-scaffold.ts";
import { formatCheckResult, runPlanCheck } from "./plan-check.ts";
import { collectPlanStats, formatPlanStats } from "./plan-stats.ts";
import { collectRunCost, formatRunCost } from "./run-cost.ts";
import { defaultPrWatchDeps, runPrWatch } from "./pr-watch.ts";
import type { PrWatchOptions } from "./pr-watch.ts";
import {
    addLease,
    defaultLeaseDeps,
    leaseFilePath,
    LeaseError,
    reapOrphans,
    releaseLeases,
    sweepLeases,
} from "./lease.ts";
import type { LeaseAddInput } from "./lease.ts";
import {
    HISTORY_HEAD_LIMIT_DEFAULT,
    HISTORY_HEAD_LIMIT_MAX,
    otherSourceSyncs,
    resolveProjectsRoot,
    runSearch,
} from "./history-search.ts";
import type { HistorySearchArgs } from "./history-search.ts";
import { resolveRetention } from "./history-retention.ts";
import { openHistoryStore } from "./history-store.ts";
import { syncKiro } from "./kiro-sync.ts";
import { registerDesignCommands } from "./design-cli.ts";
import { registerLabelCommands } from "./label-cli.ts";
import { registerMediaCommands } from "./media-cli.ts";
import { registerMemoryCommands } from "./memory-cli.ts";
import { registerReviewCommands } from "./review-cli.ts";
import { registerStitchCommands } from "./stitch-cli.ts";
import { registerPrThreadsCommands } from "./pr-threads.ts";
import { registerRepoCommands } from "./repo.ts";
import { registerReplaceCommands } from "./replace.ts";
import { registerTextCommands } from "./text.ts";
import { defaultTmpSweepDeps, sweepTempDirs } from "./tmp-sweep.ts";
import { archiveProject, defaultTranscriptTrimDeps, TranscriptTrimError, trimTranscripts } from "./transcript-trim.ts";

const program = new Command();

program
    .name("ac")
    .description("ac CLI. Companion runtime for the ac Claude Code plugin.")
    .version(AC_VERSION);

program
    .command("mcp")
    .description("Run the ac stdio MCP server (proxies tools to kodizm).")
    .option(
        "--url <value>",
        "Override the kodizm MCP endpoint (defaults to https://mcp.kodizm.com; "
            + "use http://127.0.0.1:<port>/mcp/kodizm for local dev).",
    )
    .option(
        "--token <value>",
        "Override the kdz- bearer token (also reads KODIZM_MCP_TOKEN).",
    )
    .addOption(
        new Option(
            "--client <name>",
            "Host the server speaks to: kiro and opencode name no Claude Code built-ins; kiro adds the ask tool.",
        )
            .choices(MCP_CLIENTS)
            .default("claude-code"),
    )
    .action(async (opts: { token?: string; url?: string; client: McpClient }): Promise<void> => {
        await runMcpProxy(
            {
                token: opts.token,
                url: opts.url,
                client: opts.client,
            },
        );
    });

program
    .command("plan-scaffold <slug>")
    .description(
        "Create .ac/plans/<slug>/ with research/ and evidence/, and write a plan.md skeleton "
            + "carrying the template's sections in order. Leaves an existing plan.md untouched.",
    )
    .requiredOption(
        "--auto-mode <true|false>",
        "The Stage 4 `Lock all?` answer, recorded in the plan frontmatter. Required: a run that "
            + "skipped Stage 4 has no value to pass here, which is the point.",
    )
    .requiredOption(
        "--qa <true|false>",
        "The Stage 3 QA answer, recorded in the plan frontmatter. Required: /ac:execute Phase 3e "
            + "reads it, and a planner that never asked has no value to pass here.",
    )
    .option("--dir <value>", "Project root to scaffold under.", process.cwd())
    .action((slug: string, opts: { autoMode: string; qa: string; dir: string }): void => {
        if (opts.autoMode !== "true" && opts.autoMode !== "false") {
            process.stderr.write(`--auto-mode must be true or false, got "${opts.autoMode}"\n`);
            process.exitCode = 1;
            return;
        }
        if (opts.qa !== "true" && opts.qa !== "false") {
            process.stderr.write(`--qa must be true or false, got "${opts.qa}"\n`);
            process.exitCode = 1;
            return;
        }
        const result = scaffoldPlan(slug, {
            autoMode: opts.autoMode === "true",
            qa: opts.qa === "true",
            dir: opts.dir,
        });
        const state = result.created ? "created" : "exists, left untouched";
        process.stdout.write(`${result.planPath} (${state})\n`);
    });

program
    .command("plan-check <slug>")
    .description(
        "Validate a plan file's machine-readable shape: one `- [ ]` checkbox per step matching the "
            + "frontmatter count, a Type from code/infra/verification, a Tier on every worker step, "
            + "Commands and Evidence on every verification step. Exits 1 on any error. Accepts a slug "
            + "or a path to the plan.md.",
    )
    .option("--dir <value>", "Project root holding .ac/plans/.", process.cwd())
    .action((slug: string, opts: { dir: string }): void => {
        // A missing plan and a malformed plan are different problems with different fixes, so they
        // get different exit codes. Sharing 1 would put "wrong slug" and "wrong shape" on the same
        // branch of the caller's routing, and the caller here is a skill body following a table.
        let result;
        try {
            result = runPlanCheck(slug, { dir: opts.dir });
        } catch (error) {
            process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
            process.exitCode = 2;
            return;
        }
        process.stdout.write(formatCheckResult(result) + "\n");
        if (result.errorCount > 0) {
            process.exitCode = 1;
        }
    });

program
    .command("cost")
    .description(
        "Price what ac runs cost across every session transcript: the main thread and each subagent "
            + "type, with runs, turns, output and context per turn, minutes and dollars per run, and the "
            + "share of cache writes that rebuilt a context after the five-minute TTL expired. Dollars are "
            + "API list prices; on a subscription read them as shares of usage.",
    )
    .option("--days <n>", "Count the last N days.", "14")
    .option("--since <date>", "Count from this UTC date (YYYY-MM-DD); overrides --days.")
    .option("--project <substring>", "Only project directories whose name contains this.")
    .option("--all-sessions", "Count sessions that spawned no ac agent too.")
    .action((opts: { days: string; since?: string; project?: string; allSessions?: boolean }): void => {
        const days = Number.parseInt(opts.days, 10);
        if (opts.since === undefined && (!Number.isInteger(days) || days < 1)) {
            throw new Error(`--days must be a positive integer, got ${opts.days}`);
        }
        const since = opts.since ?? new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) {
            throw new Error(`--since must be YYYY-MM-DD, got ${since}`);
        }
        const report = collectRunCost({
            allSessions: opts.allSessions === true,
            project: opts.project,
            root: resolveProjectsRoot(),
            since,
        });
        process.stdout.write(formatRunCost(report) + "\n");
    });

program
    .command("plan-stats")
    .description(
        "Scan a directory tree for `.ac/plans/<slug>/plan.md` files and print the tier and "
            + "codebase-state distributions across them, plus complexity for plans old enough to "
            + "carry that retired field, and for executed plans the [RETRY] rungs per tier and the "
            + "[REMEDIATION] lines from wisdom.md. Use it to measure what the plan-time tier rules actually "
            + "produce, and what a tier or effort change costs in quality, before and after the change.",
    )
    .option("--dir <value>", "Root to scan.", process.cwd())
    .option("--since <date>", "Only plans whose plan.md changed on or after this UTC date (YYYY-MM-DD).")
    .action((opts: { dir: string; since?: string }): void => {
        if (opts.since !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(opts.since)) {
            throw new Error(`--since must be YYYY-MM-DD, got ${opts.since}`);
        }
        process.stdout.write(formatPlanStats(collectPlanStats(opts.dir, { since: opts.since })) + "\n");
    });

const lease = program
    .command("lease")
    .description(
        "Record test resources a session started (a pid, an Android emulator, an iOS simulator, a "
            + "playwright-cli session) and stop them when the session ends or at the next session start.",
    );

interface LeaseTargetOpts {
    readonly kind: string;
    readonly pid?: string;
    readonly match?: string;
    readonly serial?: string;
    readonly udid?: string;
    readonly session?: string;
    readonly label?: string;
}

/** `add` and `release` name a target with the same flags, so a release always matches what was added. */
function withLeaseTargetOptions(command: Command): Command {
    return command
        .requiredOption("--kind <value>", "pid|adb-emu|simctl|playwright")
        .option("--pid <value>", "pid kind: the process id to stop.")
        .option("--match <value>", "pid kind: a substring the process's command line must contain.")
        .option("--serial <value>", "adb-emu kind: the emulator serial, emulator-<port>.")
        .option("--udid <value>", "simctl kind: the simulator UDID.")
        .option("--session <value>", "playwright kind: the playwright-cli session name (not the Claude session).");
}

function leaseTargetInput(opts: LeaseTargetOpts): LeaseAddInput {
    return {
        kind: opts.kind,
        pid: opts.pid,
        match: opts.match,
        serial: opts.serial,
        udid: opts.udid,
        pwSession: opts.session,
        label: opts.label,
    };
}

withLeaseTargetOptions(
    lease
        .command("add")
        .description(
            "Append a lease to <tmpdir>/ac-leases/<CLAUDE_CODE_SESSION_ID>.jsonl, owned by the nearest "
                + "claude ancestor, and print that file. A pid lease pins the process's start time and "
                + "command, and is refused for a process that started before that claude process or "
                + "that has a controlling terminal. An adb-emu lease records the emulator's AVD name.",
        ),
)
    .option("--label <value>", "Free text shown in sweep output.")
    .action((opts: LeaseTargetOpts): void => {
        try {
            const deps = defaultLeaseDeps();
            const added = addLease(leaseTargetInput(opts), deps);
            process.stdout.write(
                `leased ${added.kind} for session ${added.session} in ${leaseFilePath(deps.leaseDir, added.session)}\n`,
            );
        } catch (error) {
            if (!(error instanceof LeaseError)) {
                throw error;
            }
            process.stderr.write(`${error.message}\n`);
            process.exitCode = 1;
        }
    });

withLeaseTargetOptions(
    lease
        .command("release")
        .description(
            "Remove the current session's leases on one target without stopping anything. Run it after "
                + "stopping a leased resource yourself, so the session-end sweep does not stop a later "
                + "device that reuses the serial or UDID.",
        ),
)
    .action((opts: LeaseTargetOpts): void => {
        try {
            const report = releaseLeases(leaseTargetInput(opts), defaultLeaseDeps());
            const where = report.files.length === 0 ? "" : ` from ${report.files.join(", ")}`;
            process.stdout.write(`released ${report.removed} lease(s)${where}\n`);
        } catch (error) {
            if (!(error instanceof LeaseError)) {
                throw error;
            }
            process.stderr.write(`${error.message}\n`);
            process.exitCode = 1;
        }
    });

interface LeaseSweepOpts {
    readonly session?: string;
    readonly reason?: string;
    readonly stale?: boolean;
    readonly detach?: boolean;
}

lease
    .command("sweep")
    .description(
        "Stop what a Claude session leased, in both the TMPDIR and the sandbox lease store; a target "
            + "another live session also leases is left running, and a failed stop stays in the file. "
            + "No-op for --reason resume.",
    )
    .option("--session <value>", "Claude session id to sweep (defaults to CLAUDE_CODE_SESSION_ID).")
    .option("--reason <value>", "SessionEnd reason; resume sweeps nothing.")
    .option("--stale", "Also sweep every lease entry whose own owning claude process is gone.")
    .option("--detach", "Relaunch the sweep detached and exit at once (SessionEnd allows 1.5 s).")
    .action(async (opts: LeaseSweepOpts): Promise<void> => {
        try {
            const report = await sweepLeases(opts, defaultLeaseDeps());
            for (const outcome of report.outcomes) {
                process.stdout.write(`${outcome.status} ${outcome.target} (${outcome.file}): ${outcome.detail}\n`);
            }
            if (report.malformed > 0) {
                process.stderr.write(`ignored ${report.malformed} malformed lease line(s)\n`);
            }
        } catch (error) {
            if (!(error instanceof LeaseError)) {
                throw error;
            }
            process.stderr.write(`${error.message}\n`);
            process.exitCode = 1;
        }
    });

interface LeaseReapOpts {
    readonly minAge?: string;
    readonly dryRun?: boolean;
    readonly detach?: boolean;
}

lease
    .command("reap")
    .description(
        "Stop test runners (flutter_tester, flutter test, dart test, phpunit, pest, paratest, bun test, "
            + "vitest, jest, playwright test) that a killed or timed-out test command left orphaned: "
            + "owned by you, reparented to launchd (ppid 1) and at least --min-age seconds old. "
            + "SIGTERM, then SIGKILL after a grace period.",
    )
    .option("--min-age <seconds>", "Only stop orphans at least this old (default 1800).")
    .option("--dry-run", "List the orphans without stopping them.")
    .option("--detach", "Relaunch the reap detached and exit at once (a Stop hook must not wait).")
    .action(async (opts: LeaseReapOpts): Promise<void> => {
        try {
            const report = await reapOrphans(opts, defaultLeaseDeps());
            for (const outcome of report.outcomes) {
                process.stdout.write(
                    `${outcome.status} pid ${outcome.pid} (${outcome.elapsedSeconds}s): ${outcome.detail}: ${outcome.command}\n`,
                );
            }
        } catch (error) {
            if (!(error instanceof LeaseError)) {
                throw error;
            }
            process.stderr.write(`${error.message}\n`);
            process.exitCode = 1;
        }
    });

const tmp = program
    .command("tmp")
    .description("Clean up temp directories that killed or crashed commands left behind.");

interface TmpSweepOpts {
    readonly dryRun?: boolean;
    readonly detach?: boolean;
}

tmp
    .command("sweep")
    .description(
        "Remove your flutter_tools.XXXXXX directories (30 minutes and older) and ac-probe.XXXXXX directories "
            + "(24 hours and older) that no live process names, has open or, for Flutter, may still own. "
            + "Prints a verdict per directory; removes nothing when ps or lsof fails.",
    )
    .option("--dry-run", "Print the verdicts without removing anything.")
    .option("--detach", "Relaunch the sweep detached and exit at once (a hook must not wait).")
    .action((opts: TmpSweepOpts): void => {
        try {
            const report = sweepTempDirs(opts, defaultTmpSweepDeps());
            for (const outcome of report.outcomes) {
                process.stdout.write(`${outcome.status} ${outcome.path}: ${outcome.reason}\n`);
            }
        } catch (error) {
            if (!(error instanceof LeaseError)) {
                throw error;
            }
            process.stderr.write(`${error.message}\n`);
            process.exitCode = 1;
        }
    });

const transcript = program
    .command("transcript")
    .description("Keep the session transcripts of Claude Code from filling the disk.");

interface TranscriptTrimOpts {
    readonly project: string;
    readonly days: string;
    readonly session?: string;
    readonly dryRun?: boolean;
    readonly detach?: boolean;
}

transcript
    .command("trim")
    .description(
        "In one project's transcript folder: drop what stands before a session's last compaction, remove the "
            + "subagent files that ended before it, and remove sessions unused for --days days. A resume still works. "
            + "Leaves a live session's own transcript alone, and every file for a day after its last change (a reboot "
            + "since then ends the wait) and until the history archive has read all of it. This cannot be undone.",
    )
    .requiredOption("--project <dir>", "The project's folder under ~/.claude/projects, as a name or a full path.")
    .requiredOption("--days <n>", "Age at which an unused session is removed whole.")
    .option("--session <id>", "A session to leave alone as live, for a hook that runs before it is registered.")
    .option("--dry-run", "Print the verdicts without changing a transcript.")
    .option("--detach", "Relaunch the trim detached and exit at once (a hook must not wait).")
    .action(async (opts: TranscriptTrimOpts): Promise<void> => {
        try {
            const report = await trimTranscripts(
                {
                    ...opts,
                    days: Number(opts.days),
                },
                defaultTranscriptTrimDeps(archiveProject),
            );
            for (const outcome of report.outcomes) {
                const saved = outcome.savedBytes === 0 ? "" : ` (${Math.round(outcome.savedBytes / 1e6)} MB)`;
                process.stdout.write(`${outcome.status} ${outcome.path}: ${outcome.reason}${saved}\n`);
            }
            process.stdout.write(`${Math.round(report.savedBytes / 1e6)} MB in total\n`);
        } catch (error) {
            if (!(error instanceof TranscriptTrimError)) {
                throw error;
            }
            process.stderr.write(`${error.message}\n`);
            process.exitCode = 1;
        }
    });

const history = program
    .command("history")
    .description(
        "Command-line front end for the local Claude Code history archive that backs the "
            + "search-history MCP tool.",
    );

interface HistorySearchOpts {
    readonly path?: string;
    readonly outputMode: string;
    readonly headLimit: string;
    readonly offset: string;
    readonly since?: string;
    readonly until?: string;
    readonly role?: string;
    readonly kind?: string;
    readonly includeSubagents: boolean;
    readonly agentType?: string;
    readonly source?: string;
    readonly sessionId?: string;
}

history
    .command("search <pattern>")
    .description(
        "Search the history archive. pattern is tokenized full-text with prefix matching, not a "
            + "regex, and punctuation is dropped rather than matched, so 'C++' searches for 'c'. "
            + "Turkish folding works in both directions: 'gozden' finds 'gözden' and 'calisiyor' "
            + "finds 'çalışıyor', so type a Turkish word either way.",
    )
    .option("--path <value>", "Filter to project paths containing this substring.")
    .option(
        "--output-mode <value>",
        "content|sessions|projects|count|read. projects rolls the hits up per project, busiest first.",
        "content",
    )
    .option(
        "--head-limit <value>",
        `Max hits per page (1-${HISTORY_HEAD_LIMIT_MAX}).`,
        String(HISTORY_HEAD_LIMIT_DEFAULT),
    )
    .option("--offset <value>", "Page offset.", "0")
    .option("--since <value>", "ISO date/time lower bound.")
    .option("--until <value>", "ISO date/time upper bound.")
    .option("--role <value>", "user|assistant|any", "any")
    .option("--kind <value>", "prose|tool_use|tool_error|any", "any")
    .option("--no-include-subagents", "Exclude subagent turns (included by default).")
    .option("--agent-type <value>", "Filter to one subagent agent type, e.g. ac:librarian.")
    .option("--source <value>", "claude-code|opencode|kiro; all three when omitted.")
    .option(
        "--session-id <value>",
        "Session to open a window on; required (and pattern is ignored) when --output-mode is read.",
    )
    .action(async (pattern: string, opts: HistorySearchOpts): Promise<void> => {
        const store = await openHistoryStore({ retention: resolveRetention() });
        try {
            const headLimit = Number.parseInt(opts.headLimit, 10);
            const offset = Number.parseInt(opts.offset, 10);
            const args: HistorySearchArgs = {
                pattern,
                path: opts.path,
                output_mode: opts.outputMode,
                head_limit: Number.isNaN(headLimit) ? undefined : headLimit,
                offset: Number.isNaN(offset) ? undefined : offset,
                since: opts.since,
                until: opts.until,
                role: opts.role,
                kind: opts.kind,
                include_subagents: opts.includeSubagents,
                agent_type: opts.agentType,
                source: opts.source,
                session_id: opts.sessionId,
            };
            const text = await runSearch(args, { store, otherSources: otherSourceSyncs() });
            process.stdout.write(text + "\n");
        } finally {
            store.close();
        }
    });

history
    .command("prune")
    .description(
        "Delete the turns past their age now and shrink the archive file. Searches already delete a little every "
            + "day; this does all of it at once. Ages come from AC_HISTORY_RETENTION, "
            + "e.g. tools=14,replies=30,all=90 (days, 0 keeps for good).",
    )
    .action(async (): Promise<void> => {
        const retention = resolveRetention();
        const store = await openHistoryStore({ retention });
        try {
            const before = statSync(store.databasePath).size;
            process.stdout.write(
                `Deleting tool calls after ${retention.tools}, replies after ${retention.replies} and everything after `
                    + `${retention.all} days (0 keeps for good). This can take minutes.\n`,
            );
            const { removed, finished } = store.prune();
            if (!finished) {
                throw new Error("another process is writing to the history archive; try again");
            }
            const compacted = store.compact();
            const after = statSync(store.databasePath).size;
            process.stdout.write(
                `Removed ${removed} expired turns and ${compacted.removed} repeated skill texts; `
                    + `${Math.round(before / 1e6)} MB to ${Math.round(after / 1e6)} MB.\n`
                    + (compacted.shrunk ? "" : "Another process is reading the file; it shrinks once that one is done.\n"),
            );
        } finally {
            store.close();
        }
    });

const EX_USAGE = 64;
const FULL_SHA = /^[0-9a-fA-F]{40}$/;

class PrWatchUsageError extends Error {}

interface PrWatchOpts {
    readonly repo?: string;
    readonly head?: string;
    readonly ignore?: string;
    readonly interval: string;
    readonly startWait: string;
    readonly queueLimit: string;
    readonly botsWait: string;
    readonly includeExisting?: boolean;
}

program
    .command("pr-watch <pr>")
    .description(
        "Watch a pull request: one line per settled check, new comment, inline comment and review, "
            + "ending in VERDICT green (exit 0), red (exit 1) or stuck (exit 2). Run it under Monitor.",
    )
    .option("--repo <owner/name>", "Repository of the pull request (defaults to the checkout's gh repository).")
    .option("--head <sha>", "Full commit SHA the pull request must show (defaults to the checkout's HEAD).")
    .option("--ignore <regex>", "Checks whose name matches are reported but are not a gate.")
    .option("--interval <seconds>", "Seconds between polls.", "20")
    .option("--start-wait <seconds>", "Seconds to wait for the head commit and its first check to appear.", "300")
    .option("--queue-limit <seconds>", "Seconds every check may sit queued before the watch calls it stuck.", "900")
    .option("--bots-wait <seconds>", "Seconds to wait for review bots after the checks settle.", "600")
    .option("--include-existing", "Emit the comments that already exist instead of recording them as a baseline.")
    .action(async (pr: string, opts: PrWatchOpts): Promise<void> => {
        let options: PrWatchOptions;
        try {
            options = prWatchOptions(pr, opts);
        } catch (error) {
            if (!(error instanceof PrWatchUsageError)) {
                throw error;
            }
            process.stderr.write(`ac pr-watch: ${error.message}\n`);
            process.exitCode = EX_USAGE;
            return;
        }
        process.exitCode = await runPrWatch(options, defaultPrWatchDeps());
    });

/** Validates the pr-watch arguments; every failure is a usage error, so nothing reaches stdout. */
function prWatchOptions(pr: string, opts: PrWatchOpts): PrWatchOptions {
    if (!/^[1-9][0-9]*$/.test(pr)) {
        throw new PrWatchUsageError(`<pr> must be a pull request number, got "${pr}"`);
    }
    const intervalSeconds = parseSeconds("--interval", opts.interval);
    const startWaitSeconds = parseSeconds("--start-wait", opts.startWait);
    const queueLimitSeconds = parseSeconds("--queue-limit", opts.queueLimit);
    const botsWaitSeconds = parseSeconds("--bots-wait", opts.botsWait);

    return {
        pr,
        repo: opts.repo,
        head: resolvePrWatchHead(opts.head),
        ignore: opts.ignore === undefined ? undefined : compileIgnore(opts.ignore),
        intervalSeconds,
        startWaitSeconds,
        queueLimitSeconds,
        botsWaitSeconds,
        includeExisting: opts.includeExisting === true,
    };
}

function parseSeconds(flag: string, value: string): number {
    const seconds = value.trim() === "" ? Number.NaN : Number(value);
    if (!Number.isFinite(seconds) || seconds < 0) {
        throw new PrWatchUsageError(`${flag} must be a number of seconds >= 0, got "${value}"`);
    }

    return seconds;
}

function compileIgnore(source: string): RegExp {
    try {
        return new RegExp(source);
    } catch (error) {
        throw new PrWatchUsageError(`--ignore is not a valid regex: ${error instanceof Error ? error.message : String(error)}`);
    }
}

function resolvePrWatchHead(head: string | undefined): string {
    if (head !== undefined) {
        if (!FULL_SHA.test(head)) {
            throw new PrWatchUsageError(`--head must be a full 40-character commit SHA, got "${head}"`);
        }

        // The API reports the head in lower case, and the watch compares strings.
        return head.toLowerCase();
    }
    try {
        return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
        throw new PrWatchUsageError("cannot resolve HEAD (not a git checkout, or no commit yet); pass --head <sha>");
    }
}

program
    .command("kiro-sync [dir]")
    .description(
        "Mirror a Claude Code project for Kiro CLI: .claude/rules, nested CLAUDE.md files and @imports become "
            + ".kiro/steering files, nameless skills get a named copy, and .mcp.json servers plus the "
            + "project's local-scope servers from ~/.claude.json merge into .kiro/settings/mcp.json. Prints a line only when something changed.",
    )
    .action((dir: string | undefined): void => {
        const result = syncKiro(resolve(dir ?? process.cwd()));
        if (result.written + result.removed > 0) {
            process.stdout.write(`kiro-sync: ${result.written} written, ${result.removed} removed (${result.root})\n`);
        }
    });

registerReviewCommands(program);
registerLabelCommands(program);
registerDesignCommands(program);
registerStitchCommands(program);
registerPrThreadsCommands(program);
registerRepoCommands(program);
registerReplaceCommands(program);
registerTextCommands(program);
registerMediaCommands(program);
registerMemoryCommands(program);

await program.parseAsync(process.argv);
