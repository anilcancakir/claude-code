# Verification: scope, commands, diagnostics, fast tests

Shared by the plan workers, `ac:execute`, `ac:flow` and `ac:qa`. A full lint and test suite can take minutes on a real project, and running it after every step multiplies that by the step count while proving nothing a narrower run does not. So each layer checks what it changed, and the whole project is checked once, in the background, while the final review runs.

## Who runs what

| Layer | Runs | Never runs |
|---|---|---|
| A worker, or you on a single step | format check, lint and the single-file analyzer on the files you touched; the tests of those files (the test you wrote or edited, plus the tests that cover the changed source by the project's naming convention or a related-tests command) | the full suite, a repo-wide lint, the project build, a project-wide typecheck (parallel workers would read each other's half-written files) |
| The orchestrator, after a wave or a group of edits | the same per-file checks on the union of touched files, their related tests, the build, and one project-wide static analysis (PHPStan, `tsc -b` or `tsc --noEmit`, `flutter analyze`), because a per-file analyzer cannot see a caller broken by a changed signature; with no project-wide analyzer, the tests of the callers of every modified public symbol (`LSP findReferences`), or the full suite for that wave | the full suite otherwise |
| The orchestrator, at the final review | the full test suite and the repo-wide lint, started with `run_in_background: true` in the same message that spawns the reviewer; the report waits for both | |

After review fixes, re-run the per-file checks and related tests on what the fixes touched. Run the full suite again only when a fix touched code that other modules call.

## Projects that gate on CI

A project opts in with a `## Verification gate: ci` section in its `CLAUDE.md`, beside its build and test commands. Without that section nothing below applies and the table above holds as written.

The section says the project's CI runs the test suite and the lint on its own runners, so a local run only adds wall time and contention. It also grants one standing permission: push the task's branch and open a pull request for it. A merge, a push to the default branch and a force-push are outside it and need the user's word. When the checkout sits on the default branch, create the task branch before the first commit.

CI rarely covers everything the project checks locally, and only the project knows where the line falls. So the section also names what this file cannot: the checks CI does not run, which stay local and are run as it says; how to read a failed job when it is not a GitHub Actions run; a regex for the checks that are not a gate (a review bot) for `--ignore`; and a bootstrap command to run once in a fresh worktree, when the project's own check script is what creates its untracked files.

The mode is for an interactive run. Under an `ac:auto` marker the push belongs to the away run and its `allowed_outward` list (`ac:commit` skips its push under that marker, and the Bash guard denies `git push` and `gh pr create` until the list names them). It keeps the local full run.

In the mode the last row of the table changes and the rest stays: the per-file layer, the wave layer and the build run as before. The final review becomes:

1. Commit what is still uncommitted with `/ac:commit --skip-preflight --no-push`, push with `git push -u origin HEAD`, and open the pull request with `gh pr create` (reuse the one `gh pr view` finds).
2. In the same message that spawns the reviewer, start `node <plugin root>/cli/ac.js pr-watch <number> [--ignore <regex>]`; the calling skill gives the full path (the plugin-root variable is not set in the shell), and the regex comes from the section. Run it under `timeout N` with N at most 3600, because the Stop guards count a background watch as work that will wake the session only then.
   - Preferred: the `Monitor` tool, which is deferred, so load it first with `ToolSearch` query `select:Monitor`, then `Monitor({description: "PR <number> CI and reviews", timeout_ms: 1800000, command: "timeout 1800 node <plugin root>/cli/ac.js pr-watch <number> [--ignore <regex>]"})`. Each stdout line arrives as one notification. A Monitor is killed after 30 minutes at most, with one expiry notice and no `VERDICT` line; a slow CI plus the 600 s bot wait can reach it. That is not a failed gate and not a reason to leave it: arm the watch again first (it records what exists then as its baseline), then read the PR's comments once with `gh` for what arrived while nothing was watching.
   - Without `Monitor`: the same command as `timeout 3600 node ...` through `Bash` with `run_in_background: true`; the one completion notification carries the whole output.
   - The lines: `WATCH pr=<n> head=<sha7>`; `BASELINE comments=<a> inline=<b> reviews=<c>` (what existed when the watch started, not replayed); `CHECK <name>: <pass|fail|cancel|skipping>` when a check settles, with ` (not a gate)` on an ignored one, and after a `fail` one `DETAIL <name>: <cause>` (the `### Failures` section of the check run's own output, cut to 600 characters with the command that reads the rest; for a GitHub Actions job, whose check run holds no text, the title of the failing step and the last lines of its output read from the job log, then the `gh run view <id> --log-failed` command that reads all of it; a `Kodizm CI` check with no `### Failures` section ends in a `[logs: kodizm ci runs ...; kodizm ci logs <run> --job <name>]` hint for the `kodizm` CLI); `COMMENT`, `INLINE` and `REVIEW` lines for each comment, inline comment and submitted review that arrives after the watch started; and just before the verdict one `THREAD <PRRT id> comment=<id> <path>:<line> <author>[ (outdated)]` line for each open review thread that began after the watch started (`comment` is the id of its root comment, the target of a reply; the `PRRT` id is what a resolve takes), then `THREADS open=<n> resolved=<m> outdated=<k>[ before=<b>]`, where `before` counts the open threads that predate the watch and are not listed (`ac pr-threads <n>` lists them); no `THREADS` line means the PR has no review thread, and `NOTE threads unavailable` means the read failed; `GATE green` when every gate check passed (ignored review bots may still be working); `NOTE <text>`; just before a `VERDICT green` or `red`, `MERGE state=<mergeable_state> behind=<n>` (GitHub's merge state of the PR and how many base commits the head lacks; `MERGE state=unknown` when a read failed; `behind` above 0 means the branch needs updating and `dirty` means merge conflicts; it never changes the verdict or the exit code); and last `VERDICT green|red|stuck head=<sha7>`, with ` reason=<token>` on `stuck`.
   - Exit 0 on `VERDICT green`, which comes after the gate passed and the ignored review-bot checks settled (or 600 s passed), with the comments that arrived meanwhile printed before it. Exit 1 on `red`: a gate check failed or was cancelled, and the watch ends at once. Exit 2 on `stuck`, with a `reason=` of `pr-not-found`, `head-never-appeared`, `no-checks`, `queued`, `superseded`, `gh-failing` or `gh-unavailable`: CI cannot gate this head, because the PR or its head never showed, no check appeared, every check sat queued with no runner, a newer push superseded it, or `gh` is missing, logged out or failing. Exit 124: the `timeout` of the background `Bash` shape ran out; a Monitor expiry has no exit code and is armed again as above.
   - A `COMMENT`, `INLINE` or `REVIEW` line from a bot or a person is a review finding and goes through the same fix rule as the reviewer's. `GATE green` alone is an early signal, not the gate.
3. A red check or a confirmed review finding is fixed on the branch, committed and pushed as in step 1, and watched again; `pr-watch` keys on the head (`--head`, default the checkout's `HEAD`), so a rerun never reads the previous head's result. The `DETAIL` line already names the cause; read the failing job as the section says only when it is not enough (for a GitHub Actions run, `gh run view <run id> --log-failed`). Stop after three rounds, or the cap the section names, and report what is still red. Replying to a review thread or resolving it is a visible write: do it when the user asked for it or the project's CLAUDE.md makes it a standing step, not because a fix landed. `ac:github-cli` (`references/write-ops.md`, Review threads) has the calls; the reply target is the `comment=` value of the `THREAD` line and the resolve target its `PRRT` id. The `THREAD` lines before a `VERDICT green` are threads that began during this watch and are still open: check each against the diff before you report.
4. Report when the watch prints `VERDICT green` for the head you last pushed and the review is closed. Give the PR URL and the check names, and say what ran in CI and what ran here (the checks the section keeps local); never claim a run that did not happen.

When CI cannot gate (`VERDICT stuck`, exit 124 of the background `Bash` shape, no `gh` or no remote, a push that fails), run the full suite locally as the table says and name the reason in the report. A queued run is not a pass.

## Commands by ecosystem

Use the project's own scripts (`composer`, `package.json`, `Makefile`, CLAUDE.md) when they exist; these are the underlying tools. Versions checked 2026-10-31.

| Ecosystem | Touched files | Related tests | Parallel | Project-wide (orchestrator only) |
|---|---|---|---|---|
| Laravel, PHP | `vendor/bin/pint --test <files>`; `php -l <file>`; `vendor/bin/phpstan analyse --no-progress <files>` | `vendor/bin/pest <test file>`, `--filter=<name>`; `php artisan test <file>` | `--parallel --processes=N` (Pest, `artisan test` with paratest); Pint `--parallel` 1.23+ | `vendor/bin/phpstan analyse --no-progress`; `vendor/bin/pint --test` |
| Dart, Flutter | `dart format -o none --set-exit-if-changed <files>`; `dart analyze --fatal-infos <files>` | `flutter test test/<x>_test.dart`, `--plain-name <name>` (map `lib/x.dart` to `test/x_test.dart`; Flutter has no related-tests selector) | `flutter test -j <n>` | `flutter analyze` or `dart analyze --fatal-infos` |
| TypeScript, JS | `eslint --cache --max-warnings 0 <files>` (drop `--cache` with type-aware rules); `prettier --check <files>`; `biome check <files>` | `vitest related --run <src files>`; `jest --findRelatedTests <files>`; `bun test ./<file>` | Vitest and Jest run files in parallel by default; `bun test --parallel` | `tsc -b` or `tsc --noEmit -p <tsconfig>`; there is no per-file type check |

Give the test runner every file of a run in one command: never one call per file, and never two `flutter test` calls of your own side by side in one checkout. Each `flutter test` starts its own compiler, and one run took about 1 GB of memory. Measured 2026-12-24 on the same four test files: one call took 12 to 14 s of CPU and passed in all four rounds; a call per file took 28 to 37 s in the rounds that passed, and three of the four rounds that overlapped such calls failed, while the same files passed one after the other. Another worker in the same checkout can overlap your run without your seeing it, so rerun a failure you cannot explain once on its own before you look for a cause in the code.

Do not pipe `flutter test` into a reader that stops early (`head`, `grep -m`, `grep -q`), directly or further down the pipe. The next line Flutter prints then crashes it with exit 255, and its temp directory (about 90 MB) stays. Filter with `grep` and `tail`, or write to a file and read that.

Caveats: Pest `--dirty` picks changed test files, not the tests of changed source. A PHPStan run on a path list starts with a cold result cache, and reports only errors in the listed files. Vitest `related` follows static imports only.

## Diagnostics are a hint; the CLI is the ground truth

Claude Code's LSP client tells the server only about changes made through Edit and Write. A change made by Bash, git, a formatter or another session never reaches it, so the server keeps analysing old content. Its diagnostics also arrive a turn late, so they can describe a half-finished edit you have since completed, and each one is shown only once: dismiss it and it does not come back until the file is edited again. Several sessions on one repository each run their own server, and none sees the others' writes.

So before you act on a diagnostic, and before you call one stale, run the CLI analyzer on that file:

| Language | Ground truth for one file | What it covers |
|---|---|---|
| Dart | `dart analyze --fatal-infos <file>` | errors, warnings and lints |
| PHP | `vendor/bin/phpstan analyse --no-progress <file>` when the project ships PHPStan | types and symbols, at the project's level |
| PHP without PHPStan | `php -l <file>` | syntax only: it cannot confirm or refute a type or symbol diagnostic, so read the code the diagnostic names |
| TypeScript | none per file | a worker trusts the LSP on files it changed with Edit or Write (the client syncs those) and leaves everything else to the orchestrator's one `tsc` |

The CLI reports it: it is real, fix it. The CLI is clean and covers that kind of diagnostic: it is stale, say so in one line and move on. Never dismiss a diagnostic as an old index without that run. On the main thread the `ac` PostToolUse hook already runs part of this check: after a `.php` edit, `php -l` errors land next to the tool result and a clean run says nothing; after a `.dart` edit, `dart analyze` runs in the background and arrives later as a "Background dart analyze" reminder only when it finds issues, so silence after a Dart edit means clean or skipped, not a missing check, and does not call for a second run of your own. It does not run inside a subagent, so a worker runs the analyzer itself, and a type or symbol diagnostic on a PHP file still needs the project's PHPStan run by hand.

## Writing tests that stay fast and CI-safe

- No real network. Laravel: `Http::preventStrayRequests()` then `Http::fake([...])`. Flutter: the test binding already fails real `HttpClient` calls; inject a fake client.
- Fake the side effects you are not testing: `Queue::fake()`, `Bus::fake()`, `Mail::fake()`, `Notification::fake()`, `Event::fake()` (after factories that need model events), `Storage::fake()`.
- No sleeps and no wall clock. Laravel: `freezeTime()`, `travelTo()`, `Sleep::fake()`. Dart: `fakeAsync((async) { async.elapse(...); })`.
- Flutter: `pumpAndSettle` never settles on an endless animation such as a spinner and fails after its timeout; use `pump(Duration)` there. Use `runAsync` only for real asynchronous IO.
- Each test owns its data and runs in any order. Laravel: `RefreshDatabase` (migrates once, wraps each test in a transaction). Check the order with a shuffled run before you finish: `--order-by=random`, `--test-randomize-ordering-seed=random`, `--sequence.shuffle.tests`, `bun test --randomize`.
- Test behaviour through the public surface the code already exposes. A test that needs a sleep, a retry or a fixed port is flaky by construction; restructure it instead of retrying it.
- Keep a new test's runtime in the same range as its neighbours. One slow test runs on every later wave and every CI run.
