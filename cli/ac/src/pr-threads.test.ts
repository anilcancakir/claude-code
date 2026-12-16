import { describe, expect, test } from "bun:test";
import type { GhResult } from "./pr-watch.ts";
import { runPrReply, runPrThreads, type PrThreadsDeps } from "./pr-threads.ts";

type Row = Record<string, unknown>;

function thread(id: string, commentId: number, fields: Row = {}): Row {
    return {
        id,
        isResolved: false,
        isOutdated: false,
        path: "app/Model.php",
        line: 12,
        originalLine: 12,
        comments: { totalCount: 1, nodes: [{ databaseId: commentId, body: "nit", author: { login: "kodizm" } }] },
        latest: { nodes: [{ author: { login: "kodizm" } }] },
        ...fields,
    };
}

function ok(stdout: string): GhResult {
    return { code: 0, stdout, stderr: "" };
}

function failed(stderr: string): GhResult {
    return { code: 1, stdout: "", stderr };
}

class Fake {
    threads: Row[] = [];
    more = false;
    graphql: GhResult | undefined;
    replyResult: GhResult = ok(JSON.stringify({ html_url: "https://github.com/o/r/pull/7#discussion_r9" }));
    readonly calls: string[][] = [];
    readonly out: string[] = [];
    readonly err: string[] = [];

    deps(): PrThreadsDeps {
        return {
            gh: (args) => {
                this.calls.push([...args]);

                return Promise.resolve(this.answer(args));
            },
            write: (line) => {
                this.out.push(line);
            },
            writeError: (line) => {
                this.err.push(line);
            },
        };
    }

    private answer(args: readonly string[]): GhResult {
        if (args[1] !== "graphql") {
            return this.replyResult;
        }
        if (this.graphql !== undefined) {
            return this.graphql;
        }
        const connection = { pageInfo: { hasNextPage: this.more }, nodes: this.threads };

        return ok(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: connection } } } }));
    }
}

describe("runPrThreads", () => {
    test("lists the open threads and counts both states", async () => {
        const fake = new Fake();
        fake.threads = [
            thread("PRRT_a", 11),
            thread("PRRT_b", 12, { isResolved: true }),
        ];

        const exit = await runPrThreads({ pr: "7", repo: "o/r", all: false }, fake.deps());

        expect(exit).toBe(0);
        expect(fake.out).toEqual([
            "THREAD PRRT_a comment=11 app/Model.php:12 kodizm: nit",
            "THREADS open=1 resolved=1",
        ]);
    });

    test("--all lists resolved threads with a resolved flag", async () => {
        const fake = new Fake();
        fake.threads = [
            thread("PRRT_a", 11),
            thread("PRRT_b", 12, { isResolved: true }),
        ];

        await runPrThreads({ pr: "7", repo: "o/r", all: true }, fake.deps());

        expect(fake.out).toEqual([
            "THREAD PRRT_a comment=11 app/Model.php:12 kodizm: nit",
            "THREAD PRRT_b comment=12 app/Model.php:12 kodizm resolved: nit",
            "THREADS open=1 resolved=1",
        ]);
    });

    test("an outdated thread shows its original line and an outdated flag", async () => {
        const fake = new Fake();
        fake.threads = [thread("PRRT_a", 11, { isOutdated: true, line: null, originalLine: 30 })];

        await runPrThreads({ pr: "7", repo: "o/r", all: false }, fake.deps());

        expect(fake.out[0]).toBe("THREAD PRRT_a comment=11 app/Model.php:30 kodizm outdated: nit");
    });

    test("flattens the root body, cuts it at 300 characters and reports replies", async () => {
        const fake = new Fake();
        const body = `first line\n\n<!-- hidden -->  second\tline ${"x".repeat(400)}`;
        fake.threads = [
            thread("PRRT_a", 11, {
                comments: { totalCount: 3, nodes: [{ databaseId: 11, body, author: { login: "coderabbitai[bot]" } }] },
                latest: { nodes: [{ author: { login: "anilcan" } }] },
            }),
        ];

        await runPrThreads({ pr: "7", repo: "o/r", all: false }, fake.deps());

        const line = fake.out[0] ?? "";
        expect(line.startsWith("THREAD PRRT_a comment=11 app/Model.php:12 coderabbitai[bot]: first line second line xxx")).toBe(true);
        expect(line).not.toContain("\n");
        expect(line.endsWith("... (+2 replies, last anilcan)")).toBe(true);
        const text = line.slice(line.indexOf(": ") + 2, line.indexOf("... (+") + 3);
        expect(Array.from(text).length).toBe(303);
    });

    test("prints the NOTE line before THREADS when the page has more threads", async () => {
        const fake = new Fake();
        fake.threads = [thread("PRRT_a", 11)];
        fake.more = true;

        await runPrThreads({ pr: "7", repo: "o/r", all: false }, fake.deps());

        expect(fake.out.slice(-2)).toEqual([
            "NOTE more than 100 threads; only the first page was read",
            "THREADS open=1 resolved=0",
        ]);
    });

    test("without --repo gh resolves the placeholders", async () => {
        const fake = new Fake();

        await runPrThreads({ pr: "7", all: false }, fake.deps());

        expect(fake.calls[0]?.slice(0, 6)).toEqual(["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}"]);
        expect(fake.out).toEqual(["THREADS open=0 resolved=0"]);
    });

    test("a gh failure exits 1 with the message on stderr and nothing on stdout", async () => {
        const fake = new Fake();
        fake.graphql = failed("gh: HTTP 502");

        const exit = await runPrThreads({ pr: "7", repo: "o/r", all: false }, fake.deps());

        expect(exit).toBe(1);
        expect(fake.out).toEqual([]);
        expect(fake.err).toEqual(["ac pr-threads: gh: HTTP 502"]);
    });

    test("a malformed pull request number or repo is a usage error", async () => {
        const fake = new Fake();

        expect(await runPrThreads({ pr: "abc", all: false }, fake.deps())).toBe(2);
        expect(await runPrThreads({ pr: "7", repo: "nope", all: false }, fake.deps())).toBe(2);
        expect(fake.calls).toEqual([]);
    });
});

describe("runPrReply", () => {
    test("posts the reply through an argument array and prints the url", async () => {
        const fake = new Fake();

        const exit = await runPrReply({ pr: "7", commentId: "4601", body: "Fixed in 1a2b3c4.", repo: "o/r" }, fake.deps());

        expect(exit).toBe(0);
        expect(fake.calls).toEqual([["api", "repos/o/r/pulls/7/comments/4601/replies", "-f", "body=Fixed in 1a2b3c4."]]);
        expect(fake.out).toEqual(["REPLIED https://github.com/o/r/pull/7#discussion_r9"]);
    });

    test("without --repo the endpoint keeps gh's placeholders", async () => {
        const fake = new Fake();

        await runPrReply({ pr: "7", commentId: "4601", body: "ok" }, fake.deps());

        expect(fake.calls[0]?.[1]).toBe("repos/{owner}/{repo}/pulls/7/comments/4601/replies");
    });

    test("--resolve runs the resolveReviewThread mutation after the reply", async () => {
        const fake = new Fake();
        fake.graphql = ok(JSON.stringify({ data: { resolveReviewThread: { thread: { isResolved: true } } } }));

        const exit = await runPrReply(
            { pr: "7", commentId: "4601", body: "done", resolve: "PRRT_kwDOxxx", repo: "o/r" },
            fake.deps(),
        );

        expect(exit).toBe(0);
        expect(fake.calls).toHaveLength(2);
        const mutation = fake.calls[1] ?? [];
        expect(mutation.slice(0, 4)).toEqual(["api", "graphql", "-f", "id=PRRT_kwDOxxx"]);
        expect(mutation[4]).toBe("-f");
        expect(mutation[5]).toContain("resolveReviewThread(input: {threadId: $id})");
        expect(fake.out).toEqual([
            "REPLIED https://github.com/o/r/pull/7#discussion_r9",
            "RESOLVED PRRT_kwDOxxx",
        ]);
    });

    test("a 403 on the reply exits 1 with gh's message and never resolves", async () => {
        const fake = new Fake();
        fake.replyResult = failed("gh: Resource not accessible by integration (HTTP 403)");

        const exit = await runPrReply(
            { pr: "7", commentId: "4601", body: "done", resolve: "PRRT_kwDOxxx", repo: "o/r" },
            fake.deps(),
        );

        expect(exit).toBe(1);
        expect(fake.calls).toHaveLength(1);
        expect(fake.out).toEqual([]);
        expect(fake.err).toEqual(["ac pr-reply: gh: Resource not accessible by integration (HTTP 403)"]);
    });

    test("a failed resolve keeps the posted reply on stdout and exits 1", async () => {
        const fake = new Fake();
        fake.graphql = failed("gh: Resource not accessible by integration");

        const exit = await runPrReply(
            { pr: "7", commentId: "4601", body: "done", resolve: "PRRT_kwDOxxx", repo: "o/r" },
            fake.deps(),
        );

        expect(exit).toBe(1);
        expect(fake.out).toEqual(["REPLIED https://github.com/o/r/pull/7#discussion_r9"]);
        expect(fake.err).toEqual(["ac pr-reply: gh: Resource not accessible by integration"]);
    });

    test("a missing body or a malformed id is a usage error before any gh call", async () => {
        const fake = new Fake();

        expect(await runPrReply({ pr: "7", commentId: "4601", body: undefined }, fake.deps())).toBe(2);
        expect(await runPrReply({ pr: "7", commentId: "4601", body: "  " }, fake.deps())).toBe(2);
        expect(await runPrReply({ pr: "7", commentId: "x", body: "hi" }, fake.deps())).toBe(2);
        expect(fake.calls).toEqual([]);
    });
});
