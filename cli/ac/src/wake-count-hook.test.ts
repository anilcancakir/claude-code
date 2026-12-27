import { expect, test } from "bun:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// wake-count.jq is jq, not TypeScript, but CI only runs `bun test` here, so this is where the
// strict-mode shell grammar is pinned: a wrong allow switches a run's Stop guard off for as long
// as the task lives, a wrong block costs one turn.
const WAKE_COUNT = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "..",
    "plugins",
    "ac",
    "hooks",
    "lib",
    "wake-count.jq",
);

function strictCount(command: string): number {
    const payload = JSON.stringify({
        hook_event_name: "Stop",
        background_tasks: [{ type: "shell", command }],
    });
    const result = Bun.spawnSync(["jq", "-r", "--arg", "mode", "strict", "-f", WAKE_COUNT], {
        stdin: Buffer.from(payload),
    });

    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);

    return Number(result.stdout.toString().trim());
}

const counted: string[] = [
    "timeout 600 claude -p x > out 2>&1",
    "cd /tmp/a && timeout 300 npm run thing",
    "F=1 && timeout 60 sh -c 'while true; do sleep 5; done'",
    "export A=1 B=2 && timeout 60 npm run thing",
    "cd /tmp/a && F=1 && timeout 120 npm run thing 2>&1",
    "timeout 60 npm run thing 2>/dev/null",
    "timeout 60 npm run thing &>log",
    "timeout 60 npm run thing >&log",
    "timeout 60 npm run thing > out 2>&1",
    "timeout 3600 npm run thing",
    "timeout 1800 node /abs/plugins/ac/cli/ac.js pr-watch 123 --ignore 'Kodizm review'",
    "cd /repo && timeout 3600 node /abs/plugins/ac/cli/ac.js pr-watch 123",
    // A render ends on its own deadline, whatever its prompt says.
    "ac-media generate_video <<'EOF'\n{\"prompt\": \"a cat sleeps while rain falls until dawn\"}\nEOF",
    "cd /tmp/a && \"/opt/ac/bin/ac-media\" generate_image < args.json",
    "ac-media 'media_result' <<< '{\"handle\": \"x\"}'",
    "ac-media generate_image < args.json > out.txt 2>&1",
    "ac-media generate_image <<'EOF'\n{\"prompt\": \"a terminal; it shows npm start && done\"}\nEOF\n",
    "ac-media generate_video <<'EOF'\n{\"prompt\": \"a long prompt that the payload cuts[+512 chars]",
];

const notCounted: string[] = [
    "cd /tmp/a && claude -p x",
    "tail -f ac-media.log",
    "ac-media generate_image < args.json; npm run dev",
    "ac-media generate_image < args.json; tail -f /tmp/log",
    "ac-media generate_image < args.json && while true; do sleep 5; done",
    "ac-media generate_image < args.json & sleep infinity",
    "ac-media generate_image < args.json; ./tool/dev/run.sh",
    "ac-media generate_image <<'EOF'\n{\"prompt\": \"a\"}\nEOF\n./tool/dev/run.sh",
    "ac-media generate_image <<'EOF'; ./run.sh\n{\"prompt\": \"a\"}\nEOF",
    "timeout 0 npm run dev",
    "timeout 86400 npm run dev",
    "timeout 60 a; rm -rf x",
    "timeout 60 a | tee f",
    "timeout 60 a &",
    "timeout 60 a 2>&1 &",
    "timeout 60 a >&2 & b",
    "cd /tmp/a timeout 60 npm run thing",
    "cd /tmp/a; timeout 60 npm run thing",
    "cd /tmp/a || timeout 60 npm run thing",
    "cd $(sleep infinity) && timeout 60 npm run thing",
    "F=1 && claude -p x",
    "timeout 60 a && rm -rf x",
    "timeout 3601 npm run thing",
    'cd "$(sleep 99999)" && timeout 60 a',
    'F="$(yes)" && timeout 60 a',
    'F="$(yes)" timeout 60 a',
    "export F=`yes` && timeout 60 a",
    "cd\nyes && timeout 60 a",
    "export\nyes && timeout 60 a",
    "node /abs/plugins/ac/cli/ac.js pr-watch 123 --ignore 'Kodizm review'",
];

const ciWatches: string[] = [
    "gh pr checks 108 --watch --interval 30",
    "gh pr checks 108 --watch",
    "gh run watch --exit-status 123",
    "gh  run watch -i 5",
    "FOO=1 gh run watch --exit-status 123",
    "time gh run watch -i 5",
];

const watchCommands: string[] = [
    "watch -n 5 npm test",
    "cd x && watch -n 5 npm test",
    "sh -c 'watch -n 5 npm test'",
    "nohup watch -n 5 npm test",
    "sudo watch -n 5 npm test",
    "env A=1 watch -n 5 npm test",
    "x;watch -n 5 npm test",
    "(watch -n 5 npm test)",
    'sh -c "watch -n 5 npm test"',
    "time watch -n 5 npm test",
    "npm test | watch -n 5 npm test",
    "FOO=1 watch -n 5 npm test",
    "cd x && FOO=1 watch -n 5 npm test",
    "/usr/bin/watch -n 5 npm test",
    "for i in 1 2; do watch -n 5 npm test; done",
    "if true; then watch -n 5 npm test; fi",
    "command watch -n 5 npm test",
    "stdbuf -oL watch -n 5 npm test",
    "env -i watch -n 5 npm test",
    "time -p watch -n 5 npm test",
    "nice -n 10 watch -n 5 npm test",
    "{ watch -n 5 npm test; }",
    "! watch -n 5 npm test",
];

test.each(counted)("strict mode counts a bounded wait: %s", (command) => {
    expect(strictCount(command)).toBe(1);
});

test.each(notCounted)("strict mode leaves out an unbounded or chained shell: %s", (command) => {
    expect(strictCount(command)).toBe(0);
});

test("strict mode counts a shell task whose id is passed as a Monitor that expires, and only that one", () => {
    const payload = JSON.stringify({
        background_tasks: [
            { id: "bmon1", type: "shell", command: "until curl -sf localhost:8000; do sleep 2; done" },
            { id: "bbash2", type: "shell", command: "until test -f done.txt; do sleep 5; done" },
        ],
    });
    const count = (monitors?: string) =>
        Bun.spawnSync(
            [
                "jq",
                "-r",
                "--arg",
                "mode",
                "strict",
                ...(monitors === undefined ? [] : ["--argjson", "monitors", monitors]),
                "-f",
                WAKE_COUNT,
            ],
            { stdin: Buffer.from(payload) },
        )
            .stdout.toString()
            .trim();

    expect(count()).toBe("0");
    expect(count('["bmon1"]')).toBe("1");
    expect(count('["bmon1", "bbash2"]')).toBe("2");
});

test("strict mode leaves out a clipped command whose tail cannot be seen", () => {
    expect(strictCount("cd /tmp/a && timeout 60 npm run thing [+40 chars]")).toBe(0);
});

test.each(ciWatches)("strict mode counts a CI watch whose watch is a flag or a gh subcommand: %s", (command) => {
    expect(strictCount(command)).toBe(1);
});

test.each(watchCommands)("strict mode leaves out a watch command in command position: %s", (command) => {
    expect(strictCount(command)).toBe(0);
});
