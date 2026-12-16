import type { Command } from "commander";
import {
    defaultPrWatchDeps,
    formatBody,
    parseJson,
    pick,
    readReviewThreads,
} from "./pr-watch.ts";
import type {
    GhResult,
    PrWatchDeps,
    Thread,
} from "./pr-watch.ts";

/** What the two commands need from the outside: gh, stdout and stderr, one line at a time without the newline. */
export interface PrThreadsDeps extends Pick<PrWatchDeps, "gh" | "write"> {
    writeError(line: string): void;
}

export interface PrThreadsOptions {
    readonly pr: string;
    /** `owner/name`; when absent gh's `{owner}/{repo}` placeholders resolve it from the checkout. */
    readonly repo?: string;
    /** List resolved threads too. */
    readonly all: boolean;
}

export interface PrReplyOptions {
    readonly pr: string;
    /** REST id of the comment to answer; any comment of a thread lands in that thread. */
    readonly commentId: string;
    readonly body: string | undefined;
    /** GraphQL node id (`PRRT_...`) of the thread to resolve after the reply. */
    readonly resolve?: string;
    readonly repo?: string;
}

type Exit = 0 | 1 | 2;

const THREAD_PAGE_SIZE = 100;
const STDERR_TAIL_LINES = 5;
const NUMBER = /^[1-9][0-9]*$/;
const REPO = /^[^/\s]+\/[^/\s]+$/;
const RESOLVE_MUTATION = "mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { isResolved } } }";

export function defaultPrThreadsDeps(): PrThreadsDeps {
    const { gh, write } = defaultPrWatchDeps();

    return {
        gh,
        write,
        writeError: (line: string): void => {
            process.stderr.write(`${line}\n`);
        },
    };
}

/**
 * Prints the review threads of one pull request, one line each, then a `THREADS` count line. Only the
 * first 100 threads are read; a `NOTE` line says so when more exist.
 *
 * @returns 0 listed, 1 gh failed, 2 usage error.
 */
export async function runPrThreads(options: PrThreadsOptions, deps: PrThreadsDeps): Promise<Exit> {
    const problem = usageProblem(options.pr, options.repo);
    if (problem !== undefined) {
        return usageError(deps, "pr-threads", problem);
    }

    const page = await readReviewThreads(deps.gh, options.repo, options.pr);
    if (typeof page === "string") {
        deps.writeError(`ac pr-threads: ${page}`);

        return 1;
    }

    const open = page.threads.filter((thread) => !thread.resolved);
    for (const thread of options.all ? page.threads : open) {
        deps.write(describeThread(thread));
    }
    if (page.truncated) {
        deps.write(`NOTE more than ${THREAD_PAGE_SIZE} threads; only the first page was read`);
    }
    deps.write(`THREADS open=${open.length} resolved=${page.threads.length - open.length}`);

    return 0;
}

/**
 * Replies to one review comment and, with `resolve`, resolves a thread afterwards; a failed reply leaves the
 * thread open. Prints `REPLIED <url>` and `RESOLVED <thread id>`.
 *
 * @returns 0 done, 1 gh failed (a reply that went out stays posted when only the resolve fails), 2 usage error.
 */
export async function runPrReply(options: PrReplyOptions, deps: PrThreadsDeps): Promise<Exit> {
    const problem = usageProblem(options.pr, options.repo) ?? replyProblem(options);
    if (problem !== undefined) {
        return usageError(deps, "pr-reply", problem);
    }

    const slug = options.repo ?? "{owner}/{repo}";
    const reply = await deps.gh([
        "api",
        `repos/${slug}/pulls/${options.pr}/comments/${options.commentId}/replies`,
        "-f",
        `body=${options.body}`,
    ]);
    if (reply.code !== 0) {
        return ghFailed(deps, "pr-reply", reply);
    }
    const url = pick(parseJson(reply.stdout), "html_url");
    deps.write(`REPLIED ${typeof url === "string" ? url : "(no html_url in the reply)"}`);

    if (options.resolve === undefined) {
        return 0;
    }
    const resolved = await deps.gh(["api", "graphql", "-f", `id=${options.resolve}`, "-f", `query=${RESOLVE_MUTATION}`]);
    if (resolved.code !== 0) {
        return ghFailed(deps, "pr-reply", resolved);
    }
    deps.write(`RESOLVED ${options.resolve}`);

    return 0;
}

/** Registers `ac pr-threads` and `ac pr-reply` on `program`. */
export function registerPrThreadsCommands(program: Command): void {
    program
        .command("pr-threads <pr>")
        .description(
            "List the unresolved review threads of a pull request, one line each with the thread id and the "
                + "root comment id that pr-reply takes, ending in a THREADS count line.",
        )
        .option("--repo <owner/name>", "Repository of the pull request (defaults to the checkout's gh repository).")
        .option("--all", "List resolved threads too.")
        .action(async (pr: string, opts: { readonly repo?: string; readonly all?: boolean }): Promise<void> => {
            process.exitCode = await runPrThreads(
                { pr, repo: opts.repo, all: opts.all === true },
                defaultPrThreadsDeps(),
            );
        });

    program
        .command("pr-reply <pr> <comment-id>")
        .description(
            "Reply to a review comment (the comment= id from pr-threads) and optionally resolve its thread. "
                + "Both are visible to other people.",
        )
        .option("--body <text>", "The reply text.")
        .option("--resolve <thread-id>", "Resolve this thread (the PRRT_ id from pr-threads) after replying.")
        .option("--repo <owner/name>", "Repository of the pull request (defaults to the checkout's gh repository).")
        .action(
            async (
                pr: string,
                commentId: string,
                opts: { readonly body?: string; readonly resolve?: string; readonly repo?: string },
            ): Promise<void> => {
                process.exitCode = await runPrReply(
                    {
                        pr,
                        commentId,
                        body: opts.body,
                        resolve: opts.resolve,
                        repo: opts.repo,
                    },
                    defaultPrThreadsDeps(),
                );
            },
        );
}

function describeThread(thread: Thread): string {
    const flags = `${thread.outdated ? " outdated" : ""}${thread.resolved ? " resolved" : ""}`;
    const replies = thread.replies > 0 ? ` (+${thread.replies} replies, last ${thread.lastAuthor})` : "";

    const place = `${thread.path}:${thread.line}`;

    return `THREAD ${thread.id} comment=${thread.comment} ${place} ${thread.author}${flags}: ${formatBody(thread.body)}${replies}`;
}

function usageProblem(pr: string, repo: string | undefined): string | undefined {
    if (!NUMBER.test(pr)) {
        return `<pr> must be a pull request number, got "${pr}"`;
    }

    return repo === undefined || REPO.test(repo) ? undefined : `--repo must be OWNER/REPO, got "${repo}"`;
}

function replyProblem(options: PrReplyOptions): string | undefined {
    if (!NUMBER.test(options.commentId)) {
        return `<comment-id> must be a comment number, got "${options.commentId}"`;
    }
    if (options.body === undefined || options.body.trim() === "") {
        return "--body is required and must not be empty";
    }

    return options.resolve === "" ? "--resolve needs a thread id" : undefined;
}

function usageError(deps: PrThreadsDeps, command: string, problem: string): 2 {
    deps.writeError(`ac ${command}: ${problem}`);

    return 2;
}

/** gh prints its message (the 403 reason included) on stderr; its last lines are the part that explains. */
function ghFailed(deps: PrThreadsDeps, command: string, result: GhResult): 1 {
    const lines = result.stderr.split("\n").map((line) => line.trimEnd()).filter((line) => line !== "");
    const message = lines.length > 0 ? lines.slice(-STDERR_TAIL_LINES).join("\n") : `gh exited with code ${result.code}`;
    deps.writeError(`ac ${command}: ${message}`);

    return 1;
}
