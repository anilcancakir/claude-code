# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.68.1] - 2027-01-02

### Changed

- The Kiro port follows `ac` 0.68.0 and is checked on kiro-cli 3.14.0. `ac-flow` writes its plan before the research and keeps every request in it in your words, has `ac-oracle` read a large plan before anything is built, works past six slices in stages instead of asking, and also answers "plan this". The agents join several searches and reads in one command, because Kiro bills every call, and pass all test files to one test command.
- `kiro/install.sh` puts `ac-text` on the PATH beside `ac-replace`, sets Sonnet 5.6 to medium effort and no longer copies the `claude-cloud` skill, which only Claude Code can use.
- The Kiro agents can be started without a user present, for example by Claude Code as a background worker: `ac-main` then takes its recommended option instead of asking and lists what it assumed, and `ac-worker` also takes a brief shorter than its six sections. Workers no longer `git stash` in a checkout they may share.

### Fixed

- `kiro/install.sh` leaves a file it did not write alone. A skill of your own in `~/.kiro/skills` was overwritten when a Claude Code skill had the same name.

## [0.68.0] - 2027-01-01

### Added

- `ac:vision-model` chooses the kind of model for a camera or picture feature and proves it with an exam before anything is trained. It says which question wants which kind of model, how to keep an exam honest, and what to train first when the ready models fall short, with numbers from three projects. `score.py` compares several ways on the same pictures.
- `ac:label-hub` says how to let a detector draw several boxes and Claude choose the right one, which gives labels that are right more often than the detector's surest box.
- `ac label export --hold-out <value>`, with `--group-by`, makes the items of the named values the test split and no others, and shares the rest between train and val as `--split` says. With few places, devices or drives a split by hash could leave test empty; now the one kept for the exam is named. Blind sample items outside it go to val, and the export warns that `ac label compare` then flatters a model trained on it.
- A `box` or `polygon` field takes `overlap`, the IoU from which a predicted shape counts as right on the blind sample (default 0.5). Where one large thing fills the picture, a box drawn blindly over the middle often reaches 0.5, so such a task wants a stricter value.

## [0.67.0] - 2026-12-31

### Added

- Session transcripts can be trimmed on their own. Claude Code keeps every message and screenshot although a resume starts at the last compaction; one session had reached 2.4 GB. With `AC_TRANSCRIPT_TRIM_DAYS=14` a session start, and a turn end at most once in 6 hours, drops what stands before the last compaction, the subagent files that ended before it, and sessions unused for 14 days, in that project only. A 1,133 MB session came to under 30 MB and resumed with the same context. It is off by default because it cannot be undone: `search-history` keeps the conversation for the ages in `AC_HISTORY_RETENTION`, but never screenshots or the output of tools that succeeded. `ac transcript trim --dry-run` shows what would go.

### Fixed

- `search-history` keeps up with a transcript that was cut in the middle. The archive took its old, larger read position for a faster sync's and stopped recording that session.
- `search-history` reads a transcript over 512 MB. It decoded the whole file as one string, which Node refuses, so the first sync that met such a file failed and took the search with it.

## [0.66.0] - 2026-12-29

### Added

- Projects can be kept out of `search-history`. `AC_HISTORY_PRIVATE_PROJECTS` takes project folders separated by `:`; their conversations are found only from a session started inside one of them, in every output mode; `ac history search` in a shell goes by the folder it runs in. Before, an agent of any project could read what was said in every other one, and act on it there.

## [0.65.0] - 2026-12-29

### Added

- `ac:review-hub` flows can be walked as a live demo. Start it at any screen of the Flow tab: the screen runs on the left at its phone or web size, pressing its real button opens the linked screen, and the right side shows the way you came, what leads on, what leads here, and takes pins and notes for the screen you are on. A press beside the buttons frames the ones that lead on; a button that stands for several cases asks which one. The header counts the screens seen, and notes left on other screens stay listed until one button sends them all.
- `ac review add --link to=label::control` names the button that takes a link, when the label names a case instead, and `ac review link` sets it for one link without restating the others.

## [0.64.0] - 2026-12-28

### Changed

- Compaction in a long session is two to four times faster. It takes as long as its summary takes to write, and each summary copied the one before it: over 83 compactions one session's summary grew from 20,000 to 104,000 characters and the wait from 59 to 308 seconds. The `PreCompact` hook now asks every main-thread compaction, not only one inside an `ac` run, for a fresh summary under 30,000 characters in six capped sections, and `ac-checkpoint` asks for the same bound when it compacts while agents run. The user's rules get the largest section, and limits on security and permission stay word for word. Replayed, that compaction took 70 seconds, and seven in a row stayed under 30,000 characters. Checked against 64 facts from the old summary, the new ones kept 91% to 96%; finished work and code are left out on purpose. Your own `/compact` text and a Compact Instructions section in CLAUDE.md win over the sections, and `AC_COMPACT_SHAPE=0` turns them off.

## [0.63.0] - 2026-12-28

### Added

- Agents generate images, videos and music in the background. On Claude Code `generate_image`, `generate_video` and `generate_music` start the render and return at once with an `ac-media` command that waits for the file; run with `run_in_background`, it notifies whoever started it when the file is saved. `ac-media generate_image` and the others also start and collect in one step. Before, a subagent waited out every render, and asking for one "in the background" opened an agent that only waited. Kiro and opencode calls still wait, and so does a call with `chat_id`.
- `ac-text` reads PDFs, from a URL or a file, when `pdftotext` (poppler) is installed. A PDF without a text layer is an error, not a page without hits.

### Changed

- `media_result` is no longer listed on Claude Code; `ac-media media_result` collects a handle.
- `ac-replace` accepts a SEARCH that is part of a line when it stands in exactly one place, as the Edit tool does, and prints what it kept around it. One call in eight was refused before, most of them for this. It still refuses a part that cuts a word or number, stands in several places or lacks the indent a longer REPLACE needs, and a REPLACE that would double the text around it, naming the reason; `REPLACE ALL` still takes whole lines only.
- `ac-replace` skips a block whose SEARCH and REPLACE are identical and applies the others, instead of refusing the call.
- `ac-replace` runs from a small bundle of its own, so a call no longer loads the whole CLI.
- The SubagentStop guard no longer tells a subagent to stop a running `ac-media` render, which would lose a file whose quota is already spent, and the Stop guards of `/ac:execute` and `/ac:auto` count one as work that wakes the session.

### Fixed

- `ac-text --find 'a' 'b' 'c'` searches for all three phrases. It took every one after the first for a file and reported it missing, which hit one call in five.

## [0.62.0] - 2026-12-26

### Added

- `ac:label-hub` and `ac label` run an image labelling job in any project. Claude, Kiro or your own model labels each picture with a confidence, and you answer only the items under a threshold and a random blind sample on a local page. `ac label compare` shows which model is right most often on that sample, `status` proposes a threshold from it, and `ac label export` writes a training-ready dataset (Hugging Face image folder, classifier folders, YOLO or COCO). Tasks and your answers live in `.ac/label/`, committed with the project.
- `ac label cascade` leaves you less to review. Haiku labels every picture, Sonnet gets only what Haiku was unsure about, and Opus what Sonnet was unsure about; with Kiro the order is Haiku, `auto`, `auto`. The last model also checks a random 10% of the answers the earlier ones were sure about. You see what is still open, the disagreements and a blind sample as small as you like: `ac label sample --size` can now shrink it.
- `ac label` sends Claude the pictures inside the prompt, without tools and without a prompt cache, which cost 46% less than having them opened with the Read tool (Sonnet, five 1286x580 pictures: 0.028 against 0.052 USD). A picture over 2000 px or 3.75 MB, or one turned by EXIF, still goes through the Read tool.

## [0.61.0] - 2026-12-26

### Added

- `ac-text <file or URL>...` prints the visible text of HTML pages in the shell, so agents no longer write a throwaway tag strip for each page or drawing. `--find <words>` prints only the places that hold the words, upper and lower case alike, Turkish letters included. It takes several sources in one call, stays under the size at which Claude Code hides a result, and checks every redirect of a URL against private addresses.

### Changed

- Shell reads and searches (`cat`, `sed -n`, `head`, `grep`, `rg`) are no longer denied or forbidden to agents: each denial cost a whole request and most agents stayed in the shell anyway. A heredoc write of a project file is still steered to Write once per agent.
- `ac pr-watch` names the tests, classes and files over Kodizm CI's speed limit, which fails a pull request whose jobs all passed. Its `DETAIL` line showed the first merely slow test before. A job that errored or a missed coverage floor still comes first.
- `web-fetch` refuses hosts in 100.64.0.0/10 (carrier-grade NAT, which Tailscale also uses), as it does the other private ranges.

## [0.60.0] - 2026-12-25

### Changed

- `ac-replace` helps a refused call along. A SEARCH that holds part of a line, or the wrong indentation, is answered with the file's own lines, or with the line numbers when several places match, and a refused call with several blocks keeps its input in a temp file, so only the wrong block has to be corrected.
- The Bash guards say that nothing in a denied command ran. In a chain such as an edit followed by its tests, the other parts are easily taken for done.

## [0.59.0] - 2026-12-25

### Added

- `ac tmp sweep` deletes the temp directories a killed `flutter` command leaves behind, about 90 MB each. `session-lease-sweep.sh` starts it in the background on startup and at a turn end, about once in 30 minutes. A directory goes only when it is yours, at least 30 minutes old, named by no running process or open file, and no running `flutter` tool could own it; when `ps` or `lsof` fails, nothing goes. `ac tmp sweep --dry-run` prints the verdict and the reason for each directory, and `AC_TMP_SWEEP=0` turns the hook part off.

### Changed

- `ac repo` cleans up after itself. A copy nobody used for 48 hours is deleted on the next call, and after a download the least recently used copies go until the rest fit in 1 GB. A copy used in the last two hours always stays.
- The main thread, `ac:oracle`, `ac:plan-code-review` and the `junior-high` and `senior` plan workers put a copy of the project they need for a probe into one `ac-probe.XXXXXX` temp directory and delete it when they are done. `ac tmp sweep` removes one that was left behind after 24 hours.
- Those two workers no longer pipe `flutter test` into `head` or `grep -m1`. The reader closes the pipe early, which kills Flutter before it can delete its temp directory.
- `/ac:qa` deletes the scratch directory of a run at the end, once everything it started has stopped, and keeps the files the report cites. Saved browser sessions go first, whatever their file name.

### Fixed

- During `/ac:auto` the Bash guard lets an agent delete its own `ac-probe.XXXXXX` directory and the `tmp/` of an `/ac:qa` run. Every other `rm -rf` stays denied. During `/ac:execute` a plan worker may edit files inside its probe copy.
- `ac lease reap` finds an orphaned `flutter test` on Flutter versions that run it as `dartvm`.
- Headless Chrome no longer leaves a copy of its app bundle in the macOS temp folder each time `ac design shoot` takes screenshots or `/ac:qa` starts a Tapir web session.

## [0.58.0] - 2026-12-24

### Changed

- "Plan this" now runs `ac:flow`, whatever the size of the work, and `/ac:plan` starts only when you name it. Past six slices the flow works in stages instead of asking whether to hand over to a bigger tool. `/ac:auto` starts a new request through `ac:flow` too, and carries a flow already under way with its plan as the frozen criteria.
- `ac:flow` writes its plan before the research and keeps every request in it in your own words, messages sent during the run included. The closing report answers each one.
- `ac:flow` has a large plan reviewed before anything is built. `ac:plan-reviewer` reads a flow plan by its own short checklist: does each request have a slice, what else in the repository uses the code a slice changes, can a worker start from the row, do parallel slices share files, can each check fail. On a real plan with seven planted defects it found all seven in about three minutes.
- `ac:product` writes a spec out of the conversation. After a discussion, "write this up as a spec" is enough: it collects the decisions and the rejected options, asks only what is still open, and writes one file for a fresh agent session, with the existing code, a check per requirement and a build order. It no longer writes `.ac/tasks/` files, and touches the roadmap only when the project has one or you ask.
- Fewer slices go to the Opus worker. `ac:flow` and `/ac:plan` now send a slice to `senior` only for a named reason: a decision about state that has to survive a failure, concurrency or time, a security, money or data-loss decision, or an open design or unknown cause. File count, layer count and the word migration no longer count, and everything else heavier than `junior` goes to `junior-high`. In replays of 14 past senior slices on the 5.6 models, Opus was better on most work with such a reason and close to equal on most work without one, at 1.4 to 2.3 times the cost.
- Plans have a new tier rule, `rule-6-state`, and `ac:plan-reviewer` flags a senior step with no reason as well as a cheaper step that hides one.
- The four plan workers say in their descriptions what they are for, so a worker started outside a plan is picked by the same rule.
- Tests cost the machine less during a build. The plan workers run all their test files in one command instead of one call per file: on the same four Flutter files that took 12 to 14 s of CPU against 28 to 37 s, and calls started side by side in one checkout often failed tests that pass alone.
- `pretooluse-subagent-bash-guard.sh` denies a plan worker's whole test suite once per agent and points at the related tests, because the orchestrator runs the suite after the build. `AC_SUITE_GUARD=0` turns it off.
- `ac-lsp` reports less that is not about the code. New `dart`, `python` and `go` profiles drop unresolved packages before `pub get` has run, modules the Python interpreter does not hold, and undefined names in a Go module outside the session's project. Replayed over two weeks of delivered diagnostics, Dart went from 2,649 to 1,464, Go from 1,731 to 33 and Python from 2,491 to 723. The `typescript` profile also covers the missing Bun types (TS2867, TS2868).
- `ac-checkpoint` compacts by itself when a turn ends to wait for background agents and the context is over the threshold (500,000 tokens or 70% of the compaction window). The agents keep running, their ids and tasks go into the summary, and the first report starts the next turn. From half of the window on, each prompt and agent report also tells the model how full the context is.
- The history archive has an age limit. `search-history` now deletes tool calls after 14 days, agent replies after 30 and everything after 90, a slice per search until it is through, once a day. `AC_HISTORY_RETENTION=tools=30,replies=180,all=365` changes the ages in days, and `0` keeps a kind for good. Claude Code deletes its own transcripts too, so what the archive drops cannot be read again: set the variable before you update if you want to keep more.
- `search-history` starts faster: a transcript that has not changed since the last search is no longer opened.
- The history archive no longer stores the skill texts Claude Code loads into a conversation. They were thousands of copies of the same files.
- `/ac:qa` tests normal web pages with [agent-browser](https://www.npmjs.com/package/agent-browser), always headless, and falls back to playwright-cli where it is not installed (`npm i -g agent-browser`). The same 13 steps took 0.17 s of CPU against 5.6 s. On an app with 12 seeded bugs the old and the new tester both found all 12, at about the same time and cost.
- `/ac:qa` runs a project's own Playwright, Cypress, Dusk or Pest browser suite once, as a regression case, and no longer writes new cases in it.
- `/ac:qa` has tested rules for Tapir web sessions: a fresh start that goes back to the first page before `hot-restart`, no second browser on the app while Tapir drives it, and the phone case in a browser with a phone user agent, because `resize_viewport --mobile` keeps the desktop layout.
- `/ac:qa` drives a Flutter app the way the project's installed `tapir` skill says, starts a Tapir web session without a visible Chrome window, and stops an unusable session before it falls back to a browser.
- `/ac:qa` tests a Flutter app on Flutter's windowless `flutter-tester` device when the installed tapir and dowel support it (tapir and dowel from 1.2.0 on). Such a run opens no browser and never touches an app session you have open; Chrome replaces it when you ask for it or when the change cannot run there, and what the device cannot show is reported as not covered.

### Removed

- `/ac:coordinate`, the `ac:lane` agent, its Stop guard, and the `--lane` and `--revise` modes of `/ac:plan` and `/ac:execute`. Large work runs in `ac:flow` stages. `ac cost` still prices past lane runs.

### Added

- `ac history prune` applies the archive's age limits at once, removes the repeated skill texts stored earlier and shrinks the file.

### Fixed

- `ac-lsp` no longer shows `LSP server ... crashed with exit code 1` when a language server is killed or exits on its own. The proxy stays, answers the open requests with an error and starts a new server on the next message; a server that dies more than three times in ten minutes is still reported.
- A language server restarted after an idle stop starts in the nearest directory that exists when the session's launch directory has been deleted. Pyrefly and Dart used to exit at start there.
- `bun run build` replaces the bundles file by file instead of deleting their directories first, so a session that starts the MCP server or a language server during a build no longer finds the file missing.

## [0.57.0] - 2026-12-22

### Changed

- `stop-guard-reply-language.sh` reads the transcript only when the reply is English. It used to scan the whole file at the end of every turn, 2.2 s on a 64 MB transcript, and ran into its 10 s timeout on long sessions. The same stop now takes about 0.1 s.
- `session-start-user-requests.sh` filters the transcript with one `perl` pass instead of `grep` and `awk`: 0.6 s instead of 7.2 s after a compaction on the same file, with the same output.
- `pretooluse-memory-file-gate.sh` and `session-start-working-rules.sh` scan the transcript with `perl` as well, so an edit of a memory file and a session start after a compaction no longer wait seconds for `grep`.
- `pretooluse-explore-budget.sh` and `pretooluse-subagent-bash-guard.sh` leave before starting `jq` when the call cannot be theirs, which is most calls.

### Fixed

- The shell replace rule no longer denies a `sed -i` on `/dev/null`.
- Live frames in the review hub open at a screen's height. A frame that started at 0 collapsed every layout drawn against `100vh`, and a page with a part of that height grew without end.

### Removed

- `iterm-agent-status.sh` and its ten registrations. iTerm2 3.7.10 sets the tab status through its own `it2 handle-agent-hook`, where we saw none of the `osascript` calls this hook existed to avoid, so with both installed every event updated the dot twice. If you followed the earlier terminal guide, run iTerm2's Claude Code integration installer again, because that guide removed its hooks and your tabs would have no status dot. Run `/reload-plugins` in open Claude Code sessions after the update, or restart them, since they keep calling the removed script until then. `docs/terminal-setup.md` says what to delete.

## [0.56.0] - 2026-12-22

### Changed

- `/ac:memory` brings notes and indexes to their size budget. `ac memory scan` flags every note over the budget with its size, opened lately or not, and names each index past 90% of its budget and a `MEMORY.md` with pointer lines over 200 bytes. The skill condenses the notes you approve (a long list goes to `ac:plan-worker-junior`). It compacts the index without asking, because every note keeps its pointer: shorter lines first, then whole themes of a full `MEMORY.md` into `_index-<theme>.md`. `ac memory fix-index --before <backup>` names each pointer that went missing, `fix-index` also links a sub-index nothing points at, and `ac memory mark` lists what is still over. The limits come from the budget hook's `AC_MEMORY_NOTE_MAX_*` and `AC_MEMORY_INDEX_MAX_*` variables.
- `ac memory scan` shows a settled note with its new signals only, so a note that grew too long is not judged again for the old ones.

## [0.55.0] - 2026-12-22

### Added

- `/ac:memory` audits one project's auto-memory: it merges duplicates, corrects or deletes outdated notes, and moves unfinished work out of the durable notes. A script picks the notes worth reading, a long list goes to `ac:explore` in shares, and merges, deletions and corrections are applied only after you approve them, with a backup taken first. `--dry-run` only lists the proposals.
- `ac memory scan|backup|fix-index|mark`, the part of the audit that needs no model. `scan` flags likely duplicates, paths git deleted, finished or open work, long and unopened notes, and skips what an earlier audit settled.
- Work notes: unfinished work is kept in `work/<topic>.md` beside `memory/`. A session start lists them in one line each, the session that wrote one gets it back after a compaction, and a note drops off the list after 14 days without an update; nothing deletes it silently. `AC_WORK_NOTES=0` turns the list off. Claude Code treats the directory as protected, so outside `bypassPermissions` it can ask before a write.
- A reminder, shown to you and not to the model, when 20 or more notes changed and the last audit is over 30 days old. `AC_MEMORY_REMINDER=0` turns it off.

### Changed

- `/ac:init-project` no longer audits auto-memory; `/ac:memory` does.

## [0.54.0] - 2026-12-22

### Changed

- `ac:prompt-writer` targets Opus 5.6 and Sonnet 5.6, which the `opus` and `sonnet` aliases resolve to from Claude Code 2.1.354. `references/opus-5-5-tuning.md` and `references/sonnet-5-5-tuning.md` become `opus-5-6-tuning.md` and `sonnet-5-6-tuning.md`: the 5.6 prompting deltas from Anthropic's pages with their snippets, the 5.5 guidance Anthropic says still holds, labelled as carried, and the 2.1.354 host facts. Haiku stays on its 5.5 card. The shared model reference, the knob table, the built-in prompt reference and the agent and skill bodies that named the current model follow.
- The working rules' outward-action line also covers any other hard-to-reverse action and says an approval covers only the context it was given in. Claude Code 2.1.354 no longer sends Opus 5.6 and Sonnet 5.6 the built-in "confirm first" sentence that carried both, so the working rules are now the only place they reach those models.

### Fixed

- `ac cost` priced `claude-opus-5-6` at the old Opus family rate ($5 / $25, cache read $0.50) and `claude-sonnet-5-6` at the Sonnet 5 cache-read rate. Both now price at the 5.5 rates, which Anthropic kept for 5.6.

## [0.53.1] - 2026-12-21

### Added

- The Kiro port's `ac-rule-read-gate` hook (`kiro/hooks/rule-read-gate.py`, PreToolUse on `execute_bash`): a `sed`, `cat`, `head` or `tail` read of a file a path-scoped project rule covers is turned back to `read_file` once per rule and session, naming the rule. Kiro attaches a `fileMatch` steering file only when a matching file goes through its file tools, and the auto model read almost everything through the shell, so the rules `ac kiro-sync` mirrors never loaded. Edits, searches, reads no new rule covers and a repeated read pass; a failure in the gate gives no opinion. `kiro/install.sh` also stops copying the Claude Code side `kiro-agents` skill into Kiro.

### Fixed

- `ac kiro-sync` carries the project's local-scope MCP servers too (`claude mcp add` without `--scope`, kept in `~/.claude.json` under the project's path, or `CLAUDE_CONFIG_DIR`). A worktree takes the main repository's entry, as Claude Code does, and a local server wins a name clash with `.mcp.json`. These servers often carry a token in the URL, so they go only into a `.kiro/settings/mcp.json` git ignores (the one kiro-sync creates is excluded), the file is set to mode 0600, and a tracked or unignored file gets none of them, with a warning naming them. A `~/.claude.json` that does not parse skips them with a warning instead of stopping the Kiro launch.

## [0.53.0] - 2026-12-21

### Added

- `search-history` covers opencode and Kiro CLI conversations next to Claude Code. The archive moves to schema v2 in place, with a `source` column (`claude-code`, `opencode`, `kiro`) on every turn and session; each search also reads Kiro's session logs under `~/.kiro/sessions` and opencode's database (`~/.local/share/opencode/opencode.db`, read-only), each from its own cursor. The tool and `ac history search` take a `source` filter and search all three when it is omitted. Kiro rows written by an earlier ingester under bare `sess_` ids are relabelled as Kiro during the migration. An `ac mcp` process started before the upgrade sees the new schema and goes read-only until the session restarts.
- `ac mcp --client kiro|opencode` serves the same MCP surface to Kiro CLI and opencode: tool descriptions and server instructions name no Claude Code built-ins, and the media tools point at `ac-prompt-writer` instead of `ac:prompt-writer`. The `kiro` client adds `ask`, Kiro's missing AskUserQuestion: one MCP elicitation form with one to four questions, recommendation first, answered in a single model turn; it waits up to 25 minutes, and a cancelled or unanswered form tells the model to go on with the recommended options. opencode keeps its own `question` tool, so it gets no `ask`.
- `ac kiro-sync [dir]` mirrors a Claude Code project for Kiro CLI, which reads none of Claude Code's own files: `.claude/rules`, nested CLAUDE.md files and `@imports` become `.kiro/steering/claude-*.md` (path-scoped rules keep their globs), nameless skills get a named copy under `.kiro/claude-skills/`, and `.mcp.json` servers merge into `.kiro/settings/mcp.json`. A manifest removes what no longer has a source, the generated files are excluded from git, a project without Claude Code configuration gets no `.kiro` directory, and a symlink on the way to a target aborts the run.
- `plugins/ac/cli/opencode-claude.js`, an opencode server plugin built from `cli/ac/src/opencode-claude-plugin.ts`, carries a Claude Code project's files into opencode: `@imports` of CLAUDE.md and unscoped `.claude/rules` ride along as a system part, a path-scoped rule is appended once per session to the first read, edit, write or patch of a matching file, and `.mcp.json` servers are registered unless the opencode config names them. CLAUDE.md, CLAUDE.local.md and `.claude/skills` stay opencode's own.
- `kiro/`, a light port of this setup to Kiro CLI, installed by `kiro/install.sh` into `~/.kiro` (re-runnable, with a manifest that removes what it no longer writes). Seven agents (`ac-main`, `ac-oracle`, `ac-explore`, `ac-librarian`, `ac-worker`, `ac-worker-quick`, `ac-qa-tester`) and the `ac-flow`, `ac-auto`, `ac-qa`, `ac-commit` and `ac-github-cli` skills, the ac MCP server as `ac mcp --client kiro`, and permission rules that ask only for destructive commands. Each agent body overrides, by name, the lines of Kiro's server-side system prompt that would make it agree scope up front, ask when in doubt or stop once validation passes. Four hooks hold what prose did not: a Stop hook that keeps an away run going, a close gate that needs a final review and a QA result, a Stop gate that sends `ac-main` back once when it changed two or more code files without an `ac-oracle` review, and a force-push gate that asks only for protected branches.
- `opencode/`, the same light port for opencode 2.5, installed by `opencode/install.sh` into `~/.config/opencode`: six agents on ChatGPT subscription models, the `ac-flow`, `ac-commit` and `ac-github-cli` skills, `ac mcp --client opencode`, and the `opencode-claude.js` plugin. It replaces the earlier TypeScript plugin port and its API gateway provider.
- `ac:prompt-writer` covers Kiro CLI (`references/kiro-tuning.md`): the server-side `# KIRO - System Prompt` head that Kiro 3.10.1 puts ahead of every agent, custom and Haiku-pinned ones included, verbatim; the order of the ten layers a request carries; the head defaults a port has to override by name; and Kiro's tool names.

### Fixed

- `ac:design-drafter` serves its screenshot check on a port the OS picks (`http.server 0`, read from the task output) and stops it only through `TaskStop`. Parallel drafters and the review hub (8766 to 8799) collided on fixed ports, and a kill by port or pattern ended the hub or another drafter's server.

## [0.52.0] - 2026-12-19

### Added

- `/ac:install` Group H, credential reads, opt-in and default off: one question offers a `Read(<path>)` deny for each known credential location that exists on the machine (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.azure`, `~/.config/gcloud`, `~/.kube/config`, `~/.docker/config.json`, `~/.config/gh/hosts.yml`, `~/.netrc`, `~/.git-credentials`, `~/.npmrc`, `~/.claude.json` and others), tested with `test -e` and never opened. The rules hold in `bypassPermissions` too and cost no context; `ssh`, `git`, `gh` and the cloud CLIs still read their own files, while the agent's Read, Edit and Write tools can no longer open them, `~/.ssh/config` included (a new file there, or a write through Bash, needs an `Edit` deny of its own). A project `.env` and shell rc exports stay readable. `--upgrade` asks again only when a new credential location appears. Recorded as `H.credential-reads`.

## [0.51.0] - 2026-12-19

### Added

- `ac-replace`, a plugin `bin/` command (Claude Code puts it on the Bash tool's `PATH`) that applies Aider-style SEARCH/REPLACE blocks from stdin through `ac replace`. Each SEARCH is whole lines and must match exactly once (or every time under `>>>>>>> REPLACE ALL`), every block is checked in memory before any file is written, and a miss names the line it nearly hit (wrong indent, part of a line). From 2026-11-18 to 2026-12-18, 3,423 python heredoc edits ran across all projects: 55% had no guard, so a miss silently changed nothing, and 21% checked only `in`, so `replace()` changed every occurrence. The working rules and the four plan workers now name it as the alternative to a python replace, never to the Edit tool. Files that are not UTF-8 or not writable are refused untouched.

## [0.50.0] - 2026-12-16

### Added

- `ac:designer`, the design-first flow, with the `ac:design-drafter` agent that draws screens. Screens are self-contained HTML in `.ac/design/screens/`, built from component partials and the `DESIGN.md` tokens by `ac design build`, which rewrites only the marked regions and, with the installed Chrome over the DevTools protocol (no new dependency), shoots a full-page PNG of every new or changed screen. Each PNG carries the hash of the HTML it shows, so a hand edit is re-shot and a still made by another tool is left alone until `ac design shoot --force`. `ac stitch` reaches Google Stitch with `STITCH_API_KEY` and no MCP server: one Stitch project per repository, `DESIGN.md` imported as its design system and re-imported when it changes, and generations, variants, edits and downloads into `.ac/design/stitch/`.
- `ac:review-hub` and the `ac review` CLI: a local review page (`ac review serve`) for images, live HTML, video, audio, markdown and text scripts, PDFs and decisions, with pins on the exact spot, a Flow tab drawn from item links, and `ac review watch` streaming each answer to the agent as it is given. State and history live in `.ac/review/` (`hub.json`, `events.jsonl`), committed with the project; `ac review init` lets the folder through a `.ac/` ignore rule. Every hub change also rewrites `.ac/review/README.md`, the hub as Markdown that GitHub renders (status counts, item stills in a grid, decisions with the chosen option, one Mermaid flowchart per group), linking each image where it already is, so a pushed branch carries the review without Pages or copied files. `ac review export` writes a static read-only copy for anyone without repository access.
- `ac:execute` asks the `ac-checkpoint` mod for a compaction at each verified wave boundary (new step 2g2), skipped on the last wave, in a lane and after a wave that left a step unticked (a resume would run it again). The resume line carries the run's flags, `--auto` included whenever auto mode is on, and the instructions carry `STEP_FAILURES`, `MODIFIED_FILES` and `ACCUMULATED_WISDOM`, which the plan file cannot rebuild. Until now only `ac:flow` called the mod: from 2026-12-01 to 2026-12-15 it ran 17 times and scheduled 2 compactions, while the main threads compacted 187 times, and execute and auto runs hit their Stop guards at a mean of 476k to 480k tokens of context. A live two-wave run on 2.1.345 (threshold lowered through `AC_CHECKPOINT_MIN_TOKENS`) scheduled the checkpoint after wave 1, compacted, resumed with the same flags and finished wave 2 and the review with one worker per step and no step run twice.
- `stop-keep-awake.sh`, a Stop and SessionEnd hook that keeps a Mac awake while a session waits on background work. Claude Code 2.1.345 holds its own `caffeinate -i` only while a turn runs and drops it about 30 seconds after the turn ends, so a run that ended its turn to wait on workers let the Mac idle-sleep a minute later (measured with a background `sleep 150`). A Stop whose `background_tasks` count anything under `lib/wake-count.jq` in loose mode now holds a detached `caffeinate -i -w <claude pid>`, capped at `AC_KEEP_AWAKE_SECONDS` (default six hours), and a Stop that counts nothing or SessionEnd releases it, so the Mac sleeps once every session is done. The display still sleeps and the screen can be locked; a closed lid still sleeps the Mac. `AC_KEEP_AWAKE=0` turns it off.
- `ac repo <owner/repo>[@ref]` downloads a repository once per commit SHA as a tarball into `$TMPDIR/ac-repos/` and prints `REPO <path> sha=<sha>`, refusing one over `--max-mb` (default 200). `ac:librarian` reads many files of one repository there with Read and Grep; from 2026-10-15 to 2026-12-16 it made 2,571 raw `gh api` contents calls, one file each.
- `ac pr-threads <pr>` lists review threads one per line (thread and comment ids, path and line, author, outdated or resolved, the first 300 characters, reply count) and `ac pr-reply <pr> <comment-id> --body <text> [--resolve <thread-id>]` answers and resolves one, replacing the GraphQL queries `ac:github-cli` used to spell out.
- `ac pr-watch` prints `MERGE state=<mergeable_state> behind=<n>` before a green or red verdict, so a branch behind its base shows without another `gh pr view`, and a failed Kodizm CI check with no failure summary names the `kodizm ci runs` and `kodizm ci logs` commands.
- Rule f of `pretooluse-subagent-bash-guard.sh` steers file reads, searches and writes off Bash on the main thread and in every ac agent. A pure read (`cat`, `sed -n 'N,Mp'` or `head` of a project file), an unpiped recursive `grep` or `rg`, and a `cat >` heredoc are denied once per class per agent with a pointer to Read, Grep or Write; the second attempt passes, because a deny costs an extra model turn. Pipelines, mixed commands, temp, system and transcript paths, files Read cannot page (lock, map, jsonl, minified, binary), flags Grep lacks and `ac:auto-verifier` criteria pass untouched. Over 2026-10-15 to 2026-12-16, `sed -n` and `cat` of files returned 291M characters across 66,652 calls. Agent bodies that told agents to read through Bash (`ac:explore`, `ac:oracle`, `ac:design-director`, `ac:librarian`) now say the same as the hook. `AC_BASH_FILE_GUARD=0` turns it off.
- `ac:prompt-writer` gains `references/gemini-image-assets.md` and `scripts/image_assets.py` for `generate_image` assets with a transparent background, sprite sheets of animation frames and icon sets drawn in one call: the prompt shapes, then keying out the background, slicing the sheet and exporting PNGs.

### Changed

- Skill listings are shorter (`description` plus `when_to_use` of the flow, plan, commit, qa and writer skills), and the working rules and the global CLAUDE.md section lost their repeated lines, so every session starts with less resident context.

- `subagentstop-report-length.sh` bounces an `ac:explore` report only past 1,350 words and an `ac:librarian` report only past 1,800 (1.5 times the 900 and 1,200 caps), and still asks for a rewrite under the cap. At the bare cap it fired on 45.6% of explore and 56.3% of librarian runs since 2026-12-01; a rewrite of a report within 1.25 times the cap shed a median of 135 words for an extra subagent turn, against 585 words past 1.5 times.
- The `search-history` notice about transcripts it could not read names the first one and its error, instead of pointing at the removed `ac history index`.

### Removed

- The opencode port (`opencode/ac/`), its CI job and the opencode client of the `ac` MCP server. It is no longer used.
- `ac:agent-creator`, unused since at least 2026-11-15. A subagent body now routes through `ac:prompt-writer` and its `references/subagent-prompts.md`.
- `ac run-stats`, `ac history index` and `ac history forget`, none of them run since 2026-11-15. `ac cost` and `ac plan-stats` cover the cost questions, and the `search-history` tool syncs the archive on every call. `HistoryStore.forget` went with its only caller, so nothing deletes archive rows any more.

### Fixed

- `ac-checkpoint` 0.1.1 measures its 70% rule against the compaction window instead of the model's window. With `autoCompactWindow` at 500k on a 1M model, the engine compacts by itself near 467k, so a checkpoint at 500k tokens or 70% of 1M could never be scheduled; it now schedules at 350k there and stays at 500k on a 1M compaction window. The window comes from `$.session.usage({ breakdown: 'summary' })`, which sends no request, and the answer names it ("24% of the 100000-token compaction window" in a live check with the setting at 100k).

## [0.49.0] - 2026-12-02

### Added

- `stop-guard-reply-language.sh`, a Stop guard for sessions whose `language` setting is Turkish. When the final reply to the user carries no Turkish in its prose (fenced code, inline code, URLs and quotes left out) and runs past 160 characters, it sends the turn back once and asks for the reply in Turkish, keeping code, commands and quoted output as they are; an artifact the user asked for (a commit message, PR or issue text, docs, a draft) is not translated, it gets one Turkish sentence. A typed prompt and an agent report each start a turn, so the reply that follows a report is judged on its own, and a stop while background agents will still wake the session is let through. Measured over 2026-11-17 to 2026-12-01: an Opus 5.5 main thread at `high` answered 46 of 506 long replies to Turkish prompts in English, mostly right after an agent report, against 1 of 388 on Sonnet 5.5 at `xhigh`. The guard reads the language from the transcript, where Claude Code records the setting as an attachment on the main thread only (at session start, after a change and after a compaction), so it follows every settings scope. A prompt in English prose or one that asks for English text, a subagent stop and a headless run are left alone.
- `ac-checkpoint`, a new plugin in this marketplace and the first Claude Code mod in it. Claude cannot run `/compact`, and no classic hook can start a compaction, but a mod can: the plugin registers a `checkpoint` tool (`mcp__ac-checkpoint__checkpoint`, input `resume` and `instructions`). Over 500k tokens of context with no agent running, it answers `Checkpoint scheduled:`; when that turn ends on the main loop it compacts the session with the given instructions (retrying while the turn winds down) and then runs the resume prompt, a slash command through `$.command.run` or plain text through `$.prompt.submit`. Otherwise it answers `No checkpoint needed:` or `Checkpoint not now:` and the model carries on. Reaching 70% of the model's window schedules too, so a smaller window is not auto-compacted mid-step first; `AC_CHECKPOINT_MIN_TOKENS` replaces the token threshold. A prompt the user types before the resume goes out cancels it. A live run on 2.1.330 went from the scheduled result to a compaction (33.7k to 9.4k tokens) and the resume prompt's answer with no input. Since 2026-11-17 the user ran `/compact` by hand 339 times (median 378k tokens) against 123 automatic compactions.
- `pretooluse-fork-guard.sh` denies a main-thread fork (`subagent_type: "fork"`) when the main context is over 150k tokens, naming the size and the extra cost per call; `AC_FORK_GUARD=0` turns it off. A fork shares the parent's prompt cache only on its first call and re-reads the whole parent context on every later one: since 2026-11-17 forks cost a median $7.83 against $2.36 for a fresh `ac:plan-worker-senior`, and the main context at a worker spawn had a median of 379k tokens, under 150k for only 5% of 1,219 spawns.
- `precompact-run-state.sh`, a PreCompact hook: while this session owns an `ac` run (execute, flow, away or coordinator), every compaction, manual ones included, is told to write its summary as a handoff in four parts and to keep each state file path, slug, agent id and step number verbatim.
- Every Stop guard (`stop-guard.sh`, `-auto`, `-coordinate`, `-announce`, `-reply-language`) allows the turn end that just scheduled a checkpoint, through the shared `lib/checkpoint-pending.sh`.

### Changed

- `ac:flow` writes a short `.ac/flow/<slug>/plan.md` (success check, decisions and defaults, slice table with Status and Worker) and a `.ac/state/flow.json` marker at phase 4, updates the plan as slices land, and deletes the marker at the report; `session-start-plan-state.sh` injects that plan after a compaction (through the new `lib/flow-marker.sh`). A dependent slice on the same files and tier goes to the finished worker by `SendMessage` instead of a fresh spawn (measured on two hook slices: $0.113 against $0.234), with a continuation message template in `worker-brief.md`, and no slice is forked. Between waves, and in `ac:plan` auto mode before chaining `ac:execute`, the skills call the checkpoint tool when the mod is installed and carry on as before when it is not. `/ac:flow resume <slug>` continues a run from its plan.
- `plugins/ac/docs/hooks.md` lists the reply-language guard and the report-length SubagentStop hook, which earlier releases left out, besides the new hooks.
- The global CLAUDE.md template gains an agent-language bullet, which `/ac:install` emits when the conversation language is not English: an Agent brief, a SendMessage and a subagent's report are English and LLM-friendly whatever language the user speaks, and a subagent reports to the agent that spawned it. Over the same window, 13 of 243 SendMessage texts on Opus and 32 of 177 on Sonnet were Turkish, and about 1% of subagent reports came back in Turkish, because a worker reads "talk to me in Turkish" as addressed to itself. The opencode `AGENTS.md` port carries the bullet for subagent briefs and reports; opencode has no SendMessage.
- `ac:frontend-design` says "Models add tests, docs and extra components nobody asked for" instead of naming Sonnet, since the main thread that builds UI can run either model.
- A video that `generate_video` or `media_result` collects with `marks_removed: false` now adds "Gemini's watermark could not be removed from it." to the saved-file line, as a picture does. Kodizm used to withhold such a clip with `watermark_removal_failed`; it now delivers it. A track that cannot be cleaned still fails.

## [0.48.0] - 2026-11-24

### Added

- The `ac` MCP proxy forwards kodizm's `generate_video`, `generate_music` and `media_result` tools when the operator has published them as custom Tools on their Mcp instance (bound to `google.generate_video`, `google.generate_music` and `google.media_result`). Kodizm renders a video or track in the background and answers a handle, so the proxy waits on the handle itself: it polls `media_result` (every 15 seconds for a video, 10 for a track, for up to ten minutes), sends a progress notification per pending poll, then downloads the signed link to `<tmpdir>/ac-media/` and returns the file path. The model makes one call and never polls. The submit is sent once and never retried, because a failed render still counts against kodizm's small shared quota; a wait that runs out, loses the connection or has a poll refused hands back the handle for `media_result`, which only collects and is safe to repeat. A cancelled call stops polling and aborts its download.
- The `generate_image` proxy tool describes the Gemini web options the operator's Tool row now opens: `model` (`hydrogen` or `neon`), `thinking`, `chat_id`, `aspect_ratio`, `style` and `size`. A Tool row parameter cannot carry a default, so the proxy sends `model: "neon"` when a call names none, and only when the remote declares `model`. Neon needs a Pro account on kodizm's Gemini web pool, so a call that names no model now routes to Pro accounts only; `hydrogen` runs on any account unless `thinking` or `chat_id` is set, which need Pro too. The reference sentence now says a call is independent only without a `chat_id`, so it no longer contradicts the conversation sentence. The description gains two sentences on `chat_id` conversations only when the remote takes `chat_id`, in both the Claude Code and the opencode text: a follow-up needs no reference, and it should be worded as an image request ("Generate an image: ..."), because Gemini answered a bare edit with text in live runs.
- A `chat_id` follow-up whose picture is byte-identical to any picture that conversation already returned is answered as an `isError` result and the copy is deleted. The Gemini web bridge was seen to answer such a turn with text and return an earlier picture as a success; the proxy keeps each picture's SHA-1 per `chat_id` for the life of the process, so it covers only turns made through that process. A download accepts `video/mp4` up to 64 MiB and `audio/mpeg` up to 24 MiB, under the same http-only, no-redirect rules as images. The proxy owns each tool's description and parameter text.

### Changed

- The signed-link download that `generate_image` used moved into `media-result.ts` and now serves images, video and music alike, each type with its own extension and size cap.
- A `generate_image` answer whose `output.marks_removed` is `false` (kodizm delivered the picture after its watermark pass failed) adds "Gemini's watermark could not be removed from it." to the saved-file line, so the model can tell the user before the picture is used.
- `generate_image` now gives the signed picture link 45 seconds per try instead of 30 and tries it three times, waiting 2 then 5 seconds, when it times out, drops the connection or answers 429 or a restart status (502, 503, 504, Cloudflare 52x). On 2026-11-23 the shared kodizm host was slow under load, and 1 of 5 finished pictures never reached the client. When every try fails, the error carries the link, valid for an hour, and tells the model to fetch it rather than draw again. A refusal (wrong type, size cap, redirect, certificate or DNS failure, a plain 500, other 4xx) is still not retried, and a cancelled call stops trying.
- `generate_image` collects a queued picture itself. When kodizm answers with a handle instead of a link (its `GEMINI_WEB_IMAGE_QUEUE` mode), the proxy polls `media_result` for up to 6 minutes: first after 5 seconds, then every 5 seconds, every 10 after the first half minute, which keeps four parallel pictures under that Tool's 60 a minute. It then delivers the picture the way an inline answer is delivered: saved file, inline image block, watermark note and download retry. A wait that runs out hands the handle back. `media_result` delivers a picture handle the same way, and a failed render now shows kodizm's own sentence beside its code.
- `ac:prompt-writer` has one media prompt guide, `references/gemini-media-prompts.md`, for `generate_image`, `generate_video` and `generate_music`. It is written for the path the prompt really takes (a Gemini web chat model reads it before Nano Banana, Gemini Omni video or Lyria does): open with a creation verb and address the media, pass the ratio as an option, word a `chat_id` follow-up as a new image request, ask video for one continuous shot with sound in its own sentences, and lead music with the genre. Each rule is labelled by its source (Google page, kodizm or bridge code, a live call, or inference). The image sections left `gemini-tuning.md`, and the Claude Code descriptions of all three tools point at the guide; the opencode text, which ships no skill, does not.

## [0.47.0] - 2026-11-23

### Changed

- `ac:prompt-writer` now covers only Claude Opus 5.5, Sonnet 5.5 and Haiku 5.5 on the Claude side, rebuilt from Anthropic's current pages, Claude Code 2.1.318 and live `claude -p` captures. New `references/claude-models.md` holds what all three share (model matrix, effort and thinking rules, sampling, prefill, append-only history, what Claude Code adds, a porting table, the checklist); `opus-5-5-tuning.md`, `sonnet-5-5-tuning.md` and `haiku-5-5-tuning.md` are rewritten as one card per model, each with a start-here list, a knob table, Anthropic's verbatim paragraphs, a Claude Code section and measured numbers from this repo's own runs. `opus-5-tuning.md` is deleted: the Opus 5 page rules that still matter (response and deliverable length, scope, subagent spawning, self-correction, code review) moved into the Opus card as Carried, and the Opus 5, Sonnet 5, Haiku 4.5, Opus 4.x and Fable material is gone. `SKILL.md` drops from 23.7 KB to 19.7 KB and puts the references table first, inside the 5,000 tokens that survive compaction.
- The other references lost their duplicated sections and older-model statements: `anti-patterns.md` (410 to about 240 lines, its source lines re-pointed to pages that exist), `snippets.md` (the fan-out, think-carefully and house-style snippets removed, the self-check snippet marked as not for Opus 5.5), `architecture.md` (the long-context claim now matches Anthropic's page, which says queries at the end can improve quality by up to 30 percent), `claude-code-conventions.md` (rewritten for 2.1.318), `subagent-prompts.md` (the fork variant is `subagent_type: "fork"`, not an omitted type) and `worked-examples.md`.
- `claude-code-builtin-prompts.md` and its twin in `ac:claude-md-rules-creator` are refreshed to Claude Code 2.1.318 from live captures of the three models: the default persona is now "You are an agent working with the user toward their goals, using your own judgment along the way.", the "Write code that reads like the surrounding code" line is gone, the Opus games line and the Haiku early-stopping bundle changed, and the built-in general-purpose agent prompt is quoted in full (its "Your strengths" and "Guidelines" blocks were missing). The CLASSIC block stays, marked as a 2.1.314 reading.
- The working rules' Web research section no longer restates the tool order the ac MCP server's own instructions already give (docs search, then built-in search and fetch, then the ac fallbacks); it keeps only what those instructions lack: the `selector` for a local fetch server, the step-down triggers, labelling snippets, and `gh` pinned to a commit SHA. It also stops naming ac tools an install without the MCP server lacks, so `ac:install` drops its known-limitation note.
- `ac:plan-worker-senior` step 11 is a one-line briefing check instead of a "re-read your changes with fresh eyes" self-verification paragraph: Anthropic's Opus guidance says the model verifies on its own and that such lines should go, and the caller-impact check in step 9 already covers silent semantic changes.

### Added

- `subagentstop-report-length.sh`, a `SubagentStop` hook, bounces an `ac:explore` report over 900 words or an `ac:librarian` report over 1,200 once, asking for the whole report again under the cap with every anchor and citation kept. A report enters the orchestrator's context and is re-read on every later turn: over 2026-11-17 to 11-23 explore reports had a median of about 7 KB against a body cap of 500 words and librarian about 8.5 KB against 700, and agent reports were about 9% of the main thread's resident context. The caps sit near those medians, so about half of the runs take one rewrite turn; a live run on Claude Code 2.1.330 went from 2,951 words to 630 with all 57 anchors kept. A brief that must keep one row per item ends with `REPORT-LENGTH: unbounded` and is let through, which the `ac:init-project` audit brief now does. One block per agent, fail-open, and a second stop always passes.
- `ac:prompt-writer` gains `references/gemini-4-neon-tuning.md`, the guidance for prompts that run on Gemini 4 Neon (released 2026-11-18, with its API rows holding for the other Gemini 4 models) and for Antigravity rules, skills and Orchestrator briefs. Each row is labelled Doc, Carried, Reported or Inference, because Google has published no Gemini 4 prompting guide and no Neon system prompt. It covers the thinking-level rules, the pre-tool text and per-turn state rules from Google's function-calling and Cloud pages, three reported agent failure modes (invented completions, overthinking, early stops on loose briefs) with draft paragraphs, and the Antigravity limits. The decision flow and the references table route a Neon prompt to it, and `gemini-tuning.md` now points to it and says Gemini CLI's README declares it not tuned for Gemini 4.
- `ac:prompt-writer` gains `references/gemini-model-cards.md`, the per-model layer for the other Gemini models, deepest for Gemini 3.8 Flash and then Hydrogen, Carbon and Argon: a matrix of default thinking level, level set, output hop and price from Google's pages, one card per model with Google's own statements, Artificial Analysis numbers and counted single-reporter failure modes (answering from memory instead of calling tools, over-working, early confirmation stops), the older Flash line and 3.1 Pro in brief, and a porting table between models. The decision flow routes a Gemini prompt to the target model's card after the generic file, and the Neon reference now says which of its API rows differ for Carbon and Argon.

## [0.46.0] - 2026-11-18

### Added

- `iterm-agent-status.sh`, registered on the ten events iTerm2's Claude Code integration listens on, drives the iTerm2 tab status dot through iTerm2's own `cc-status` with an API cookie cached in `ITERM2_COOKIE`, so `it2` no longer starts an `osascript` per hook. Each of those runs left WindowServer holding Mach ports; at about 25 a minute WindowServer hit the kernel's port-space limit after 6.7 days and macOS logged the user out. A cookie is tied to the iTerm2 process (pid and start time) that issued it, since iTerm2 keeps cookies in memory only: after each iTerm2 launch the hook asks for one reusable cookie in the background, through its own `osascript` with an hour's timeout rather than `it2 auth cookie`, which gives up after 120 s; it caches the cookie once two `it2 session get-status` calls accept it, so a single-use fallback cookie is not kept, checks a cached cookie once an hour so an expired "24 Hours" grant is replaced, and sends at most one request an hour. Opt-in: inert until `~/.config/iterm2/ac-agent-cookie` exists. `docs/terminal-setup.md` has the setup, which also removes the installer's direct `cc-status` hooks, and says what the cached cookie grants.
- `ac pr-watch` names why a check failed: after `CHECK <name>: fail` it writes one `DETAIL <name>: <cause>` line, the `### Failures` section of the failing check run's own output (one extra REST read, cut to 600 characters with the `gh api` command that reads the rest). A GitHub Actions job, whose check run holds no text, gets the title of its failing step and the last lines of its output read from the job log (colour codes and control characters stripped), then the `gh run view <id> --log-failed` command that reads all of it.
- `ac pr-watch` reports review threads, which only GraphQL exposes, just before the verdict: one `THREAD <PRRT id> comment=<id> <path>:<line> <author>` line for each open thread that began during the watch (`comment` is the root comment, the target of a reply, and the `PRRT` id is what `resolveReviewThread` takes), then `THREADS open=<n> resolved=<m> outdated=<k>[ before=<b>]`, where `before` counts the open threads that predate the watch without listing them again. One GraphQL point per run, no per-tick polling.
- `ac:github-cli` gains a Review threads section in `references/write-ops.md`: list the open threads, reply to an inline comment, resolve and unresolve a thread (`gh` has no subcommand for any of them), with the rule that each is a visible write done only on the user's or the project's say.
- `ac:qa` drives a Flutter app that wires `tapir` through Tapir instead of a browser tool: the detection reference lists it first, with the marker (`tapir` in `pubspec.yaml` plus `TapirPlugin.install()`), the boot (`dart run tapir start`, which detaches, with free ports and a cold-build timeout), the readiness and preflight checks, the command set, viewport emulation on a web session, the stop and the pid lease. `ac:qa-tester` judges each action by a new snapshot and never starts or stops the session. A project still on the predecessor package `fluttersdk_dusk` is no match and becomes a Known gap.

## [0.45.0] - 2026-11-17

### Added

- The `ac` MCP proxy forwards kodizm's `generate_image` tool when the operator has published it as a custom Tool on their Mcp instance (bound to `google.generate_image`, path pinned to the Gemini web bridge). The remote answers with a signed link, so the proxy downloads the picture, saves it to `<tmpdir>/ac-images/` and returns the file path together with an inline image block. The download accepts http and https links only, refuses redirects and non-image content types, and caps the picture at 8 MiB; the file is written readable by its owner only, and a picture above 3.5 MB is returned as a path without the inline block. A generation call is attempted once and never retried, because it draws on a shared quota, and its error tells the model that a picture may already exist instead of inviting a retry.
- The `generate_image` proxy tool takes an optional reference picture to edit or restyle. `reference_image_path` names a local PNG, JPEG or WebP file (an absolute path or `~/...`): the proxy reads it, checks the type from the first bytes and a limit of 740,000 bytes, and sends it to the remote as inline base64, so the model never writes base64 itself and any base64 it sends is dropped. `reference_image_url` takes the `image_url` a previous call returned. A path that cannot be used (relative, missing, not a picture, too large, or sent together with a link) answers an `isError` result that says nothing was sent, so no picture was generated or counted. The path parameter is advertised only while the remote tool declares the inline parameter. Each call stays independent: a follow-up edit passes the reference again.
- `ac:prompt-writer` gains `references/gemini-tuning.md`, the guidance for writing prompts a Gemini model understands best: delimiter and placement rules, the thinking and sampling deltas up to Gemini 3.6, a text and agent prompt skeleton, how Gemini CLI (Google's repository) and the Antigravity extractions structure their system prompts, and image prompt rules with the tool's measured behaviour, the editing templates for a reference picture and draft worked examples. The skill's decision flow routes a Gemini or `generate_image` prompt straight to that file, its `description` and `when_to_use` name the new use, and the Claude Code description of `generate_image` ends with a pointer to it. The opencode text of the tool carries no pointer, because opencode does not ship the skill.
- `ac pr-watch <number>` is a subcommand of the `ac` CLI that watches a pull request for `Monitor` (or a background `Bash`): one line per settled check, per new comment, inline comment and review (so a review bot's findings arrive while CI still runs), `GATE green` when the gate checks pass, and a final `VERDICT green|red|stuck` with exit 0, 1 or 2. It pins the pushed head, ignores the review-bot checks named by `--ignore` for the verdict but waits for them to settle (600 s at most) before a green verdict, polls the comment lists with conditional requests so an unchanged list costs no rate limit, and defaults its start wait to 300 s.

- `session-start-user-requests.sh`, a `SessionStart` hook on `compact`, hands the main thread the user's own requests of the session verbatim after every compaction, oldest first: typed prompts, prompts typed while the model was working (stored only as a queued command), slash commands with arguments, and `AskUserQuestion` answers with the user's notes. A compaction summary paraphrases what the user asked; the transcript keeps the records from before the compaction, so the hook reads them back. A paste is reduced to its size, a long request keeps its head and tail, the newest are kept under 9,000 characters, and the transcript path is named when anything was cut or dropped. The header calls the list history, so a later request overrides an earlier one and an old push or deploy request authorises nothing. Tool results, task notifications, local command output, interruptions and setting commands such as `/model` are left out. On a 461 MB transcript it runs in about 4 seconds. `AC_USER_REQUESTS=0` turns it off.

### Changed

Changes from a real-usage audit of 0.41 to 0.44 (264 sessions, 4 to 17 November).

- `posttooluse-cli-diagnostics.sh` prints nothing for a clean `php -l` run. The one-line `php -l: clean (syntax only)` was 8,940 of its 8,956 outputs, about 1.3 MB of context, and could not refute a type diagnostic anyway. Errors and timeouts are reported as before, and the first clean run after a reported error says in one line that it is fixed.
- `pretooluse-memory-file-gate.sh` lets the four `ac:plan-worker-*` agents write a memory file without proof that the writer skill was loaded. Their slice brief already scopes the edit, and the gate had denied 354 worker edits, each followed by a Read of an 8 to 16 KB `SKILL.md`. The main thread and every other agent are gated as before.
- The shell-edit rule of `pretooluse-subagent-bash-guard.sh` no longer judges python. A python script is how a block too large for an exact-match Edit gets rewritten, and its denial was the larger share of the rule's 820 denials. A single-file `sed -i` or `perl -i` replace is still denied once.
- `posttooluse-memory-index-budget.sh` drops its 150-byte limit per line, and `AC_MEMORY_INDEX_MAX_LINE_BYTES` with it. Most of its 70 blocks hit a `MEMORY.md` far under its 80-line and 10 KB budget. A memory note's guidance now names what to keep: what another session or agent on the project would get wrong without it, and a user request left for a later session, deleted once it lands.
- `stop-guard-announce.sh` continues a turn at most once per prompt instead of three times, and its continuation lists a choice the user owes first: which item comes next, a priority, or a merge, tag, deploy or publish the request did not name goes to AskUserQuestion, and the model does not pick one itself. The old reason opened with "offers to continue instead of continuing", and the model answered a real "which one next?" by choosing and starting, until the user stopped it; 45 of its 132 continuations over 13 days produced only another text ending. The judge now treats "the next step is yours" without a question as a handoff.
- The run guards (`stop-guard.sh`, `stop-guard-auto.sh`, `stop-guard-coordinate.sh`) let the turn end while a Monitor with a deadline is running, whatever its command. The Stop payload describes a Monitor exactly like a background Bash, so an `until` loop inside one did not count, and 55 of 78 run-guard blocks landed on a wait the model had armed, after which it polled in the foreground. `hooks/lib/wake-count.sh` reads the Monitor's `timeoutMs` and `persistent` from its tool result in the transcript and passes those task ids to `wake-count.jq`; a background Bash loop still does not count.
- The working rules say the same about memory: save a note only for what another session or agent on the project would get wrong without it, and keep a user request left for a later session as a project note until it lands.

### Removed

- `scripts/ci-watch.sh` and its `CI_WATCH_*` variables, replaced by `ac pr-watch`: `CI_WATCH_INTERVAL` is `--interval` (default 15 s before, 20 s now), `CI_WATCH_START_WAIT` is `--start-wait` (120 s before, 300 s now) and `CI_WATCH_QUEUE_LIMIT` is `--queue-limit` (900 s, unchanged). A project `CLAUDE.md` that names `ci-watch.sh` in its `## Verification gate: ci` section should say `pr-watch` instead.

## [0.44.0] - 2026-11-13

### Added

- A project can gate on CI instead of a local full test run. A `## Verification gate: ci` section in its `CLAUDE.md` makes `ac:flow` and `ac:execute` skip the local suite and the repo-wide lint: they push the task branch, open a pull request and watch CI in the background while the reviewer runs, and report only when CI is green on the pushed head. The section grants the push and the pull request, never a merge, and names what CI does not cover, how to read a failed job, the checks to ignore and a bootstrap command for a fresh worktree. A project without the section behaves as before. `ac:auto` and `/ac:coordinate` lanes keep the local run, because their pushes belong to the away guard and the coordinator.
- `scripts/ci-watch.sh` does the watching. It waits until the pull request shows the pushed head, treats a cancelled check as red (`gh pr checks --watch` exits 0 on one), gives up when every check stays queued for 15 minutes (a repository with no runner registered), and takes `--ignore <regex>` for checks that are not a gate, such as a review bot. `ac:execute` closes the gate in a new step 3f while its run marker is live. The opencode ports carry the same text and a byte-identical copy of the script.

## [0.43.0] - 2026-11-05

### Added

- The `ac` MCP proxy retries a transient remote failure of `web-search`, `search-docs`, `resolve-library` and `web-code-search` after 2 s and again after 6 s: HTTP 502, 503, 504, Cloudflare 520, 521, 522 and 524, and undici's `fetch failed` and `terminated`. A timeout, a 4xx and a plain 500 are not retried. If the failure outlasts the retries, the error text tells the model not to loop, to do other work, to retry that exact call once after about 60 seconds, and then to continue with another source.

### Changed

- The final error of `web-fetch` now says what to do next. After a transient remote outage it gives the same wait-and-retry instruction. After a remote that stayed silent until the 30 s deadline, or refused the page, it says not to repeat the call and to try a fetch tool not yet used on that URL, since over the 1,337 logged `web-fetch` calls since 1 September the hard failures landed on a few hosts (skandix.de, swedespeed.com, volvoforums.org.uk) rather than in an outage, and 65 of 82 were never retried. `web-fetch` itself is not retried: its local fallback answers while the remote is down, and a retry would hold that answer back.

## [0.42.2] - 2026-11-04

### Changed

- The agents that can run inside an `ac:lane` worktree (`ac:lane`, the plan workers, `ac:plan-reviewer`, `ac:plan-code-review`, `ac:oracle`, `ac:qa-tester`) are told what Claude Code's worktree isolation refuses there: a command whose git use it cannot verify from the text, most often a compound or multi-line command with a heredoc, a loop or `$variable` feeding `sed`, `rg` or `git`, a computed command name, or `git -C`/`cd` aimed at another checkout. Over the four days to 4 November those checks refused 806 commands on the author's machine, 98 of them on the main thread, and Claude Code offers no setting to turn them off. `/ac:execute` and `/ac:plan` no longer append to `wisdom.md`, `review-log.md`, the plan log or the review log header through Bash (the `review-log.md` header `printf >>` was refused in 16 of 25 lane runs); they append with `Edit` instead.

## [0.42.1] - 2026-11-04

### Fixed

- `ac-lsp` 0.5.1: the `php` profile drops Intelephense class type mismatches (P1006) wherever it drops undefined symbols, on a file outside the server's project and in a project without `vendor`. There `throw new` of a `RuntimeException` subclass or of Laravel's `HttpResponseException` came back as `Expected type 'Throwable'`, and a Mockery mock as the wrong class. A mismatch whose value is a builtin type (`Found 'string'`, `Found 'null'`) needs no class hierarchy and is kept. Replayed through the filter, the 1,483 diagnostics of the 24 hours to 4 November lose 970 instead of 776; 172 of the 194 extra are `Expected type 'Throwable'`.

## [0.42.0] - 2026-11-04

### Added

- `ac-lsp` 0.5.0: Intelephense checks a project as the PHP version its `composer.json` targets (`config.platform.php`, else the lowest version `require.php` allows), not as PHP 8.5. In a `^7.4` project a PHP 8 function or syntax used to pass without a word; in a real session it now arrives as `Undefined function 'str_contains'` (P1010) and `PHP 8.0+ syntax found. Targeting PHP 7.4.` (P1022). The proxy's new `--composer-php` flag adds the version to Claude Code's answer to the server's `workspace/configuration` request, the only place Intelephense reads settings from once the client declares that capability, and gives each version its own cache directory (`workspace-php-<version>`), because Intelephense reuses a cache built for another version and kept `str_contains` defined. A project switching versions is indexed once from scratch.

## [0.41.0] - 2026-11-04

Changes from a real-usage audit of the 0.34 to 0.40 features (156 sessions, 24 October to 3 November), reviewed by `ac:oracle` before any was built.

### Changed

- `/ac:execute` keeps one marker per plan, `.ac/state/execute/<slug>.json`, instead of one checkout-wide `.ac/state/active-execution.json`, and the Stop guard one counter per plan beside it. A second run in the same checkout used to overwrite the first run's marker, file scope and stop budget. Every hook acts on the markers its own session owns (file scope is the union of their `wave_files`; the Stop guard names each plan still in flight), a run refuses to start only when the same plan is already running in another live session, and each run deletes only its own marker. The old path is gone; a run started before the update is not resumed by the hooks.
- `session-start-plan-state.sh` reports each execute marker, saying whether this session owns it, and never a plan without one. It used to fall back to the first plan directory holding an unchecked step, which injected one abandoned plan (42 of 44 steps checked) 59 times into sessions that never ran it.
- `posttooluse-cli-diagnostics.sh` no longer holds an edit. PHP gets `php -l` alone, one line when clean (`php -l: clean (syntax only)`); PHPStan is no longer run from the hook, because one file took about 20 seconds on a real Laravel project and the 15 second budget timed out edit after edit (workers and the final review still run it). `dart analyze` moved to a second, `asyncRewake` registration: it runs in the background and wakes Claude only when it finds issues, or once after such a report to say that disagreeing LSP diagnostics are stale; a clean run stays silent. Clean runs were 76% of the old hook's outputs and about three quarters of all the text the hooks injected.
- `/ac:plan` stops asking what was always answered the same way over the latest 100 plans: `Proceed?` (49 of 49 Proceed) is gone, `TDD?` defaults to `tdd` when the project has tests (37 of 40) and `QA?` to the planner's own rule, both shown as one `Defaults:` line in the `Lock all?` question where they can still be changed; a verified `Premise failed?` refutation takes the recommended revision and is logged as not user-approved. The plan drops the sections nothing read (Tier Calibration, the Git context stub, an empty Cross-Project Observations, `n/a` convention lines), `Why this tier` is a rule token, and a step Description has a hard size cap because it is pasted into every worker briefing.
- `/ac:execute` no longer asks `Execute?` (11 of 11 answered Execute), writes the conventions, guardrails and objective once to `briefing-common.md` instead of into every worker briefing, and keeps its report to Summary, Verification, Deferred and Notes (the dropped sections repeated the plan checkboxes, `git log` and `wisdom.md`).
- `ac:claude-md-rules-creator` and `/ac:init-project` treat an index of `.claude/rules/` in CLAUDE.md (a table, a list, a pointer per rule) as duplicate context and remove it: Claude Code loads each rule itself.
- The memory budget hooks (`posttooluse-memory-file-budget.sh`, `posttooluse-memory-index-budget.sh`) block a file once per session and then stay silent while it is no larger than at that block; they block again only when it grows past it. Their reason names a target of 90% of each cap. A rule file hovering a few bytes over its cap had been blocked nine times in a row. The MEMORY.md reason now says `line numbers over 150 bytes`, since the list is line numbers, not a count.
- The shell-edit guard lets a one-file replace on a file under `${TMPDIR:-/tmp}`, `/tmp` or `/private/tmp` through, and its deny says to Read the file first.
- The announce judge accepts a final paragraph that complies with a request to stop, pause or wait, and treats every item of a multi-part request as covered work: an "istersen ... yaparım" that leaves one of them undone continues the turn, unless that item was only to be investigated. In a replay of the owner's real prompts the main thread left two of four listed asks as such offers.
- `ac:flow` sends `ac:explore` at `medium` depth by default and `thorough` only for a question that spans modules or naming conventions; half of all explore briefs were `thorough` at effort `high`. A flow run now records its fixes and re-spawns in `.ac/flow/<date>-<slug>/wisdom.md` and its review findings in `review-log.md`, in the execute record format.
- `ac plan-stats` counts records without a tier (`untagged`) and reads `.ac/flow/` runs, keeping their records out of the tier shares. In one project 26 of 53 remediation lines named no tier (and only 23 named one; the rest are the documented `Step - -` form), so a tier change could not be judged from them; `/ac:execute` now checks its records for a tier before it closes.
- The criteria schema of `/ac:auto` and `/ac:coordinate` keeps a `command` criterion read-only on the tree: a reset, clean, whole-tree checkout, recursive `rm` or force push is denied by the away guard, so a criterion built on one ended the verdict on `human_needed` for tooling reasons.

### Added

- `pretooluse-shell-syntax-guard.sh` denies a foreground `sleep` of 25 seconds or more that sits after the first segment of a command (`cmd; sleep 45`). Claude Code blocks a leading one itself and misses these; a sleep in a polling loop, in the background or under 25 seconds passes. A `run_in_background` call, a subshell or brace group, and an and-or list sent to the background with `&` are exempt as well. `AC_SLEEP_GUARD=0` turns it off.

### Fixed

- `posttooluse-memory-file-budget.sh` read the whole session transcript on every Write and Edit, of any file, to see whether `/ac:init-project` was running. On a 400 MB transcript under memory pressure that held each edit for over 13 seconds. It now reads it only when it is about to block. Both memory budget hooks also clear their per-session state when a shrinking Edit brings the file back under budget.

## [0.40.0] - 2026-11-03

`ac-lsp` 0.4.0 ships with this release.

### Added

- `ac-lsp` stops a language server that has been idle for ten minutes and starts it again on the next request (`--idle 600000` on every server). Claude Code keeps a server for the whole session and never restarts one that exits cleanly, so on 3 November nine sessions on a 16 GB Mac held 6.7 GB in language servers, one Dart server untouched for 30 hours, with the machine 7 GB into swap. The proxy stays alive and stops only its child, with `shutdown` and `exit` (a kill after 5 and 8 seconds); the next client message starts a new server, which is sent the original `initialize`, `initialized`, the last configuration and a `didOpen` for every open file with its current disk text before the message itself. Only Claude Code's messages count as activity, and a server is never stopped while a request is unanswered in either direction, while a diagnostic set is held, or (Intelephense, the one server with `--busy`) while it is indexing.
- `ac lease reap` stops test runners that a killed or timed-out command left behind: processes of the current user reparented to launchd (ppid 1), older than `--min-age` (1800 seconds), whose command is a Flutter test binary or driver, `dart test`, `artisan test`, PHPUnit, Pest, ParaTest, `bun test`, Vitest, Jest or `playwright test`, each matched at the executable so a command that only mentions one (`claude -p "fix the playwright test"`) is left alone. Dev servers, queue workers, emulators and language servers are not on the list. `session-lease-sweep.sh` runs it on startup and on every `Stop`, behind a single `ps` and `awk` pre-check that starts node only on a hit (about 60 ms otherwise). Four `flutter_tester` processes had been orphaned for 16 to 21 hours.

### Removed

- `ac-lsp` no longer serves CSS, SCSS and Sass. Over the 2,471 transcripts (sessions and subagents) of the week to 3 November, `some-sass-language-server` produced one diagnostic and the LSP tool never called it, while each instance held 516 to 586 MB: it parses every style file it can glob at start, `vendor`, `build` and worktree copies included. Run `/plugin update ac-lsp@ac` and restart open sessions to stop running instances.

### Fixed

- `ac-lsp`: Intelephense is rooted at the project that holds the session's working directory (`--git-root`, the nearest directory with a `.git` entry). Claude Code roots it wherever the session has `cd`'d when the first PHP file is touched; a session that had moved into `packages/kodizm-gateway` before its first PHP edit got a server that indexed that package alone and delivered 2,347 diagnostics over two days, nearly all undefined types and methods of the application's own classes. The `php` profile also drops the undefined-symbol codes (P1009 to P1014) on a file outside the server's project, such as a worktree opened from the main checkout (837 of the 4,067 PHP diagnostics agents saw from 1 November 12:00 to 3 November); a directory without `.git` and a nested repository the index walks into are never foreign, and `.ac/worktrees` and `.worktrees` join `.claude/worktrees` in the Intelephense excludes and the watcher's ignore list.

### Changed

- `ac:frontend-design` Stitch reference: a key check that makes one read call (an invalid key passes `initialize` and fails only on `tools/call`), a page structure that pins the copy and forbids invented features, field names and numbers, a per-control `COMPONENTS` line, and where `download_file` puts the image and the page. `ac:design-director` carries the same prompt shape.
- The CLI diagnostics hook (`posttooluse-cli-diagnostics.sh`) no longer piles up analysis servers when sessions run in parallel. A timed-out `dart analyze` used to leave its 500 to 700 MB analysis server running as an orphan (the alarm killed only the parent), and in git worktrees, where the run is always cold, the hook timed out on edit after edit. It now runs on the main thread only (a worker runs the file's analyzer itself, as `verification.md` already requires), runs `dart analyze` and `phpstan` one at a time per machine with a short wait and a skip note, pauses a project for 180 seconds after a timeout, skips a Dart file whose package has no resolved packages of its own (a pub workspace member uses the workspace root's inside the same checkout), runs the tool at `nice 10`, and ends the tool's whole process group on a timeout and after every run (`hooks/lib/run-bounded.pl`). The default timeout drops from 20 to 15 seconds and is capped at 20. Workers now run `dart analyze --fatal-infos` themselves (`verification.md`), as the hook did for them.
- `opencode/ac` targets opencode 2.2.5: `@opencode/plugin` 2.2.5 and OpenTUI 0.8.1 (opencode 2.2.3 made OpenTUI 0.8 a requirement for TUI plugins). Typecheck and the `opencode/ac` tests pass on the new versions, and a 2.2.5 service loads the plugin, its agents and the `ac` MCP server without a log error. New knobs: `AC_CLI_DIAGNOSTICS_WAIT`, `AC_CLI_DIAGNOSTICS_BACKOFF`, `AC_CLI_DIAGNOSTICS_SUBAGENTS=1`. The plan-worker bodies, `execute` and `verification.md` now say the `CLI check for <file>` line is main-thread only.
- `opencode/ac` routes every chain through one provider, apimaster.ai (billed per token, key in `APIMASTER_API_KEY`), on GPT-6.1 Sol (`high` for the Opus-shaped tiers, `medium` for the Sonnet-shaped ones), GPT-6 Luna (Haiku-shaped) and GPT-6 Astra (second rung only: 54.7 against Sol's 54.1 on the Artificial Analysis Coding Agent Index at five times the price). The codefast providers (GLM, Kimi, DeepSeek, Qwen, GPT), the Claude rungs and the `--preset` installer option with its three preset files are removed, and the policy allows apimaster alone. Chains stop at `high` effort because effort now costs tokens (the index scores GPT-6.1 Terra 42.0, 46.3 and 48.1 at medium, high and max, for about 0.68, 0.94 and 2.13 dollars a task at 90% cached input). The GPT overlay gains a token-economy section: narrow reads, trimmed tool output, wide searches handed to a cheaper subagent. The fallback cools only the refused model on a 403 (apimaster answers `insufficient_user_quota` per model) instead of the whole provider for 30 minutes, which with one provider would have emptied every chain; the Anthropic spend-limit 400 matching is gone with the provider.

## [0.39.0] - 2026-11-01

### Added

- `ac:architecture-md-writer` writes and audits an `ARCHITECTURE.md` for agents. The old `ac:design-md-writer` architecture mode is its starting point, rebuilt around what current sources say survives for an agent reader: Anthropic's best-practices page lists "describe your architecture and file layout" as retired advice, and a 2026 study of context files (arXiv 2602.11988) found repository overviews unhelpful and added over 20 percent cost. The file keeps a codemap of modules whose boundary the name does not show, invariants with a verify command (many of them absences), main flows, decisions with rejected alternatives, a change guide written from the git log, cross-cutting rules, traps and an optional glossary. A two-question line test and a "decide first" bar (no file below roughly 10k lines or without real boundaries) keep it thin.
- The memory-file hooks govern `ARCHITECTURE.md` like `DESIGN.md`: the gate denies a write until `ac:architecture-md-writer` is loaded, and the budget blocks growth past 300 lines (`AC_ARCHITECTURE_MD_MAX_LINES`).
- `ac:frontend-design` Stitch branch: a prompt shape for Stitch (an idea sentence, platform, numbered page structure with real copy, vibe, exclusions; no hex, font or radius once a design system is bound; one change per edit), the hand-off from Stitch HTML to the project's own stack, and corrected tool and model facts. `ac:design-director` ends a `commit` output with that block when the brief says the build goes through Stitch.
- `anti-slop.md` gains a Subject, hero and copy section from Anthropic's current `frontend-design` skill: ground the design in the subject, open with its most characteristic thing, type and line-length guidance, structure that encodes information, and UI copy rules.

### Changed

- `ac:design-md-writer` is visual identity only. It writes the Google Labs `design.md` format (YAML tokens plus rationale) from an existing theme or a chosen `ac:design-director` direction, never invents a palette, and lints with the pinned `npx @google/design.md@0.4.0`. Its reference now covers the full spec read at commit `6e5da53`, the lint rules, the `omitted` key, the `css-vars` export and the fact that the 0.4.0 parser merges every fenced `yaml` block into the tokens; the example file lints with 0 errors and 0 warnings. An existing DESIGN.md that describes architecture is moved to `ARCHITECTURE.md` only with the user's say.
- `/ac:init-project` now handles the project documents on an existing or new project (new phases 2f and 3h, `--no-docs` to skip). It inventories `PROJECT.md`, `ARCHITECTURE.md` and `DESIGN.md`, decides per document whether to write, audit and fix, move or skip, lists that in the single approved proposal, and runs the matching writer skill. A missing `ARCHITECTURE.md` is written only when the project clears the writer's size bar (about 10k lines or real module boundaries), a missing `DESIGN.md` only when a theme exists to derive tokens from, and an existing document is repaired in place, never replaced wholesale. A `DESIGN.md` that describes architecture is offered a `git mv` to `ARCHITECTURE.md`.
- Pointers to the architecture doc in `ac:flow`, `ac:project-md-writer`, `ac:claude-md-rules-creator`, `ac:init-project`, `ac:skill-creator`, `ac:prompt-writer`, `ac:agent-creator` and the READMEs now name `ARCHITECTURE.md` and its writer; skill count is 19.

## [0.38.1] - 2026-11-01

### Fixed

- `ac-lsp` 0.3.1: Intelephense errors about symbols from `vendor` no longer reach the agent in a worktree before `composer install`. A server that started before `vendor` existed reported 47 errors (`Undefined type 'Illuminate\Validation\Rule'`, `Undefined method 'getKey'` and the like) on a copy of a real Laravel backend; the stock server never withdrew them, and the 0.3.0 proxy delivered them after 8.9 s although the server cleared them at 46 s, after which Claude Code still showed them. The `php` profile drops P1009, P1010, P1011, P1012, P1013 and P1014 where a `composer.json` exists and no `vendor` does between the file and its project root (the nearest `.git`, so a worktree does not borrow the checkout's `vendor`), and the new `--busy <start>,<end>` flag holds the rest while the server reports indexing (`indexingStarted,indexingEnded` for Intelephense), then restarts the quiet time. A genuine undefined class written once `vendor` is indexed still arrives.

### Removed

- `ac-lsp` no longer serves Markdown. The `marksman` entry, the `markdown` noise profile and the `severity` field of a noise rule (only that profile used it) are gone. Its one check for an agent was a link to a document that does not exist; it cost a process of about 150 MB in every session that edits a Markdown file, it flagged two links in this repository's own READMEs as non-existent although their targets exist, and it published nothing in a git worktree, whose `.git` is a file. Run `/plugin update ac-lsp@ac` and restart open sessions to stop the server. A fork of `.lsp.json` that still has a `markdown` entry with `--profile markdown` must drop that entry, because the proxy now rejects the profile name.

## [0.38.0] - 2026-11-01

### Fixed

- `ac-lsp` 0.3.0: the proxy holds a server's non-empty `publishDiagnostics` until the file's project (nearest ancestor with `.git`, so a worktree is its own project) has been quiet for `--settle` ms (6000 by default), replaces a held set with the next publish, drops it when the server withdraws it, and never forwards one for a file that no longer exists. Claude Code registers every non-empty publish and never withdraws one, so a diagnostic that resolved a second later (a test written before its implementation, or a worktree removed while its files were still open, after which Dart republishes errors for the gone files) was still shown a turn later and read as stale. In the transcripts of four sessions that ran with the proxy, 683 of 837 diagnostics were on files that have since been deleted, and 270 of 663 in worktrees were delivered after the command that removed the worktree (delivery is a turn late). A real, persistent error still arrives once, after the quiet time; `--max-hold` (300000 ms by default) bounds the wait in a project that never goes quiet, and `--settle 0` turns holding off. When the server's output stops being whole frames or ends, held sets are written out first so a later write cannot land inside a frame. The gate and the filters also recognise a `textDocument\/publishDiagnostics` written with an escaped slash, as sourcekit-lsp writes it.
- `cli/ac/src/lsp-proxy.test.ts` covers the gate with a fake clock and through the real entry point against a fake server, and the severity cap and profiles (36 new tests).

### Added

- `ac-lsp` 0.3.0 runs seven more language servers through the same proxy: TypeScript and JavaScript including Node.js (`typescript-language-server`), Python (`pyrefly lsp`), Go (`gopls`), Swift (`sourcekit-lsp`), HTML (`superhtml lsp --syntax-only`), CSS, SCSS and Sass (`some-sass-language-server`) and Markdown (`marksman`). Each is configured lean for an agent: one tsserver process instead of two and no unused-variable hints, no inlay hints or completion in pyrefly, 35 style, simplification and modernisation analyzers and `staticcheck` off in gopls, and Tailwind and vendor-prefix lint off in some-sass. The README tabulates resident memory per server on a one-file fixture (the whole process tree with the proxy, from 47 MB for HTML to about 400 MB for Dart).
- `lsp-proxy --max-severity <1-4>` forwards only diagnostics at or above that severity, and every `ac-lsp` server sets it to 2 (errors and warnings). Hints and information made up 1,351 of 13,227 diagnostics (10%) in the session transcripts from 24 September to 31 October; 909 of them were Intelephense unused-symbol hints that `unusedSymbols: false` already removed.
- `lsp-proxy --profile <name>` drops diagnostics that describe a missing environment rather than the code. `typescript` drops the missing-dependency codes while no `node_modules` exists above the file, and keeps a relative import that cannot be found; `swift` drops the package-access-level message, and `No such module` in a project with no `Package.swift`, `compile_commands.json` or `buildServer.json`; `markdown` drops marksman's broken wiki-link error. A publish that loses nothing keeps the server's own bytes.

### Changed

- `ac-lsp` descriptions and keywords in both manifests now name the nine languages.
- Kotlin and Java are deliberately not shipped (the README says why and how to enable `kotlin-lsp` in one project).

## [0.37.0] - 2026-11-01

### Changed

- `ac:git-master` is folded into `ac:commit`, which is now the single git skill (18 skills, down from 19). `/ac:commit` used to load itself (8 KB) and then `ac:git-master` (14 KB) and gather the git state twice; it now loads one 7 KB body and gathers once. Rebase, squash, cherry-pick and history tracing (blame, bisect, pickaxe) moved to `skills/commit/references/{rebase,history}.md`, read only when the request asks for them. Across the transcripts on this machine `ac:git-master` was loaded 40 times against 175 loads of `ac:commit`, always in a session that also loaded `ac:commit`.
- `ac:commit` no longer fixes up a pushed commit and then asks about a force push: a fixup targets only a commit that has not been pushed, and rewriting published history is rebase mode with its own request. The style-detection block is one line instead of a table.
- `ac:github-cli` points to `ac:commit` for local commits, rebases and history, and `ac:commit` points back for GitHub issues and PRs.
- Skill bodies are leaner by the `ac:skill-creator` rules, with no rule, gate, heading or phase number changed: rationale, measurement history and restated text were deleted, and two report templates moved to references. SKILL.md bytes across the 18 skills fall from 442 KB to 373 KB (15.7%), with `execute` 67.4 to 53.9 KB, `plan` 55.4 to 44.3 KB, `init-project` 68.8 to 55.2 KB, `install` 56.5 to 42.9 KB and `coordinate` 29.4 to 26.1 KB. The skill listing drops from 4,861 to 4,015 characters: `qa`, `auto`, `frontend-design`, `flow`, `product` and `commit` descriptions are shorter. The opencode ports follow.
- `skills/install/references/final-report.md`, `skills/init-project/references/{final-output,provenance}.md`: the final report templates and the editor provenance list, read at the moment they are used.
- `plan` cites the `qa` detection reference through `${CLAUDE_PLUGIN_ROOT}` instead of a `../` path out of its own directory.
- The execute stop guard names the plan-spec branch as Phase 3c, where `execute` has it; it said 3d, which is Convergence.
- The `mcp --client opencode` proxy test runs `search-history` against an empty `CLAUDE_CONFIG_DIR` instead of the developer's real `~/.claude/projects`. It took 15 s on an 11 GB history against a 30 s limit and timed out twice under load; it now takes 0.2 s.

### Added

- `ac:github-cli` covers GitHub Actions in `references/actions.md`: finding runs and job ids, debugging a failed run (`--log-failed`, per-job logs, debug rerun), waiting with `run watch --exit-status`, triggering a `workflow_dispatch` and recovering the run id, artifacts, caches, secrets and variables, and the `gh api` paths gh does not wrap. The Actions write sections moved there from `write-ops.md`, so nothing is stated twice.
- `cli/ac/src/skills-shape.test.ts` pins the skill cost shape: a listing entry of at most 320 characters, every `${CLAUDE_SKILL_DIR}` pointer in a SKILL.md resolving, a Standing rules block closing inside the 20,000-byte compaction window, and no em-dash or en-dash in a skill body.

## [0.36.1] - 2026-10-31

### Changed

- The shell-edit guard now also covers the main thread and `general-purpose` (they made 15% and 69% of their edits through the shell), recognises `gsed`, and ignores the words of a trailing `#` comment. The search rules still judge `ac` subagents only; a main-thread command that does not mention `sed`, `perl` or `python` exits before perl starts.

## [0.36.0] - 2026-10-31

### Added

- `plugins/ac/docs/hooks.md`: every hook with its event, matcher, when it fires, what it does, whether it can block and how to switch it off, plus which hooks start a `claude -p` process. It replaces a 700-word README paragraph whose counts and per-event split had gone stale.
- A guard against shell edits. `pretooluse-subagent-bash-guard.sh` denies, once per command and only for the four `ac:plan-worker-*` agents, a small replacement written as a `python3` script with `.replace(`, `sed -i` or `perl -pi` on one file, with a hint to use Edit; an identical retry, a rewrite across many files and any shape it cannot classify pass. `AC_BASH_EDIT_GUARD=0` turns it off. Measured over 7.6k transcripts since 1 October: the senior and junior-high workers made one shell edit for every two Edit calls, and a shell edit skips the user-visible diff, Claude Code's stale-write check and every hook matched on `Edit|Write|MultiEdit`. The four worker bodies carry the same rule in one sentence.
- A size ceiling for auto-memory topic notes: after a write that grows a note past 40 lines or 3 KB, `posttooluse-memory-index-budget.sh` blocks with a condense instruction (`AC_MEMORY_NOTE_MAX_LINES`, `AC_MEMORY_NOTE_MAX_BYTES`). Across 65 projects 1,463 notes held 4.5 MB; about 90 ran past 80 lines and the largest was 75 KB, which costs about 19k tokens each time a session opens it.
- opencode port, caught up and extended. The `opencode-ac` provenance job is green again: the `github-cli` skill, `execute/references/verification.md` and the 0.35.0 and 0.35.1 changes of the plan, execute, commit and coordinate skills, the criteria schema, the librarian and the worker agents are ported. New on opencode: the `flow`, `auto`, `product`, `frontend-design`, `design-md-writer` and `project-md-writer` skills, the `ac/design-director` agent, and the `/ac/flow`, `/ac/auto` and `/ac/product` commands. The core prompt now sizes a request S, M or L and sends M and L through `flow`. `src/away.ts` gives an `/ac/auto` run its marker at `.ac/state/active-auto.json`: a shell guard that allows only the outward git and gh verbs the request named and always denies the irreversible ones, a question denial, and a stop nudge that sequences the run to its gate; every guard fails open. `opencode/ac/README.md` covers install, presets and the provenance stamp.

### Changed

- `ac:librarian` runs at effort `high` instead of inheriting the session. Since 30 October 27 of its 40 runs inherited `xhigh` and cost $0.98 a run against $0.26 for the 13 that inherited `high`; Sonnet 5.5 starts its own review rounds at `xhigh`, which a read-only researcher bounded by a search budget does not need.
- The README, `plugins/ac/README.md`, the marketplace and plugin descriptions, tags and keywords lead with the outcome instead of the mechanism, and correct what had drifted: 19 skills and no commands, 13 agents, 21 hooks (8 gated to an `ac` run or subagent, 13 registered for every session), and the MCP server's five tools that go through the kodizm service. `CONTRIBUTING.md` names the Node 22.13 floor and the opencode checks; `cli/ac/README.md` describes the real command surface.
- The working rules' memory bullet now says when to save: only what a later session would get wrong without it, about the user or the project and never one run's log or status, under 40 lines. Since 1 October, by a count of distinct Write and Edit calls on `memory/*.md`, main threads made 1,251 writes, `general-purpose` subagents 33 and `ac` agents none, across 415 notes; about a sixth of the notes are dated audits or status.
- opencode diagnostics run `dart analyze --fatal-infos` and the project's PHPStan beside `php -l` and `pint --test`, and stop starting new files once one call has spent its time budget.
- `ac-lsp`: Intelephense's "declared but not used" hints are off, which was 3,062 of the 35,968 Intelephense diagnostic lines Claude saw since 1 October (8.5%, repeats included). Every other diagnostic stays on.

### Fixed

- The issue template config no longer lists contact links that pointed nowhere. The working rules' progress list is never a new file, and the `ac:auto` example in that sentence is gone.
- `ac:github-cli` `references/write-ops.md` ran two bullets together.
- The README claimed a verifier "cannot change what it is judging", that `/ac:plan` warns off a one-line fix, and that the MCP server is fully local.

## [0.35.1] - 2026-10-31

### Fixed

- The memory-file gate and budget hooks decided that a session had run `/ac:init-project` or `/ac:install` by finding the command text anywhere in the transcript, so a session that had only read the hook source (or any file quoting the command) counted as an init run and the budget hook stayed silent. They now match only a typed slash command, the user line whose content opens with the command marker.

## [0.35.0] - 2026-10-31

### Changed

- `ac:auto` is an away mode over whatever is already running (a `/ac:coordinate` run, an execute or plan run, ad-hoc work, or a new task) instead of a separate run that refused inside other flows: of 13 real invocations, 10 had been declined or narrowed. It opens no second run or branch for running work, takes the Recommended option at every non-blocking decision and logs it to `.ac/away/<slug>/decisions.md`, stops only the blocked part, and ends at one `ac:auto-verifier` gate. The Bash guard now allows `git push`, `gh pr merge`, `gh pr create` and `gh release` only when the user's request named them (`allowed_outward` in the marker) and always denies force pushes, hard resets, `git clean` and recursive deletes. The plan and execute bodies stop surfacing gates while the away marker is live.
- The research chain is one order everywhere (working rules, `ac:librarian`, the MCP server instructions): a library question starts at `resolve-library` and `search-docs`, real usage at `web-code-search`; search is WebSearch then the ac `web-search`; fetch is WebFetch, then a local fetch server when present, then the ac `web-fetch` for exact text; GitHub content goes through `gh`.
- The three slash commands are skills now (`plugins/ac/skills/{commit,init-project,install}/SKILL.md`); `/ac:commit`, `/ac:init-project` and `/ac:install` are unchanged. `ac:command-creator` is folded into `ac:skill-creator` (`references/user-typed-skills.md`) and removed. `ac:skill-creator` and `ac:agent-creator` are re-grounded on 2.1.314 and about half their former length; skill hooks are documented as registered for the rest of the session, not only while the skill runs.
- `/ac:init-project` audits an existing setup: every CLAUDE.md, CLAUDE.local.md, rule and the project's auto-memory, classified line by line (keep, move, merge, derivable, outdated, history) with evidence, settled with the user in rounds, then applied as edits, rule splits by narrower `paths:`, skills and docs. `--propose-only` writes everything under `.ac/init/proposed/` and changes nothing else, for a project with another run in flight. First run on a 498 KB, 40-file setup plus a 174-file auto-memory.
- The global CLAUDE.md block keeps a one-line Delegation grant; the routing lives in the working rules, where it was duplicated.
- `ac:explore` and `ac:plan-worker-quick` no longer carry the LSP tool (3 of 1,055 and 0 of 113 runs used it, at about 600 tokens per spawn); the reviewers and the main thread are told to load it with ToolSearch for callers and definitions.
- `/ac:product` adds a market pass sized by mode (alternatives, pain evidence, pricing, positioning hypothesis, channel hypotheses, break-even sizing; every number tagged sourced, derived or assumption) and a Market section in the PRD.
- Verification is scoped. Workers run format, lint, the single-file analyzer and the related tests on their own files, and no build, project typecheck or full suite. The `/ac:execute` wave barrier checks the wave's touched files plus one project-wide analyzer (or the callers' tests when the project has none), and Phase 3a runs the full suite and lint once, in the background beside the reviewer. `ac:flow` follows the same split. An LSP diagnostic is now a hint to confirm with the CLI analyzer before fixing or dismissing it, never an old index to wave away.
- The working rules size every request as S, M or L instead of routing to `/ac:plan`. M and L start with `ac:explore` and `ac:librarian` research, ask only what blocks, and run the new `ac:flow` skill; `/ac:plan` and `/ac:coordinate` start only when the user asks. Measured over 14 days of main transcripts: the model invoked `ac:plan` 51 times in 15 sessions where nobody typed `/ac:plan`, `/ac:auto` or `/ac:coordinate`, and 5 of 117 ad-hoc sessions spawned `ac:explore` (10 spawned `ac:librarian`). The `ac:plan` trigger and the four plan-worker descriptions follow; the opencode ports are re-stamped.

- `ac:claude-md-rules-creator` is shorter and re-grounded on Claude Code 2.1.314. SKILL.md is 167 lines (was 403) with the rules first. Budgets are 40 to 80 lines for a root CLAUDE.md (ceiling 120), 15 to 50 for a rule, 10 to 30 for CLAUDE.local.md; each fact has one home; deterministic behaviour belongs in settings, not prose; the `# CLAUDE.md` preface is dropped. Stale claims fixed across its references: the 40,000-character cap applies only to on-demand files (launch files load whole up to 4 MiB), `AGENTS.md` is read natively since 2.1.277, path-scoped rules also load on Write, Edit and single-file Bash reads, `/context` verifies the launch list, settings reload on save. The new `references/settings-wiring.md` holds the per-project settings menu.
- `/ac:init-project` also writes the project settings that earn their keep: `Edit` denies for off-limits paths, `Read` denies for generated trees, a push confirmation, `worktree.symlinkDirectories` and `claudeMdExcludes`, each only with its signal. The language server key now goes to `.claude/settings.local.json` by default instead of `~/.claude/settings.json`. It cites skill sections by name instead of line numbers and uses the shorter budgets.
- `claude-code-builtin-prompts.md` (both copies, now identical) is re-read from 2.1.314 sessions on Opus 5.5, Sonnet 5.5 and Haiku 5.5: the Haiku 5.5 bundle, the `# Environment` note, the longer `<pasted_content>` bullet, the new closing line of the user-context block and an Agent tool description that argues against casual delegation. The matching claims in `ac:prompt-writer` are corrected.

### Added

- `ac:github-cli`, the GitHub CLI skill moved into the plugin, current to gh 2.102 (code search is 10 requests a minute), research recipes first and writes in a reference; `ac:librarian` preloads it.
- Two hooks keep memory files in shape: a `PreToolUse` gate denies a write to CLAUDE.md, CLAUDE.local.md, AGENTS.md, a rule, PROJECT.md or DESIGN.md until the matching writer skill is loaded (a subagent proves it by reading the skill body), and a `PostToolUse` budget blocks a write that grows one past its ceiling (CLAUDE.md 120 lines, CLAUDE.local.md 60, a rule 120, PROJECT.md 150, DESIGN.md 300). `AC_MEMORY_FILE_GATE=0` and `AC_MEMORY_FILE_BUDGET=0` turn them off.
- `ac-lsp` 0.2.0 replaces `ac-php-lsp`: Dart and Intelephense now start through `lsp-proxy.js`, built from `cli/ac/src/lsp-proxy.ts`. Claude Code tells a server only about its own Edit and Write changes, never sends `didClose` or `workspace/didChangeWatchedFiles`, and Dart ignores the disk for any file the client has opened, so changes from Bash, git, formatters and other sessions left both servers analysing old content. The proxy sends a full-text `didChange` when an opened file differs from the disk (before each client message and on a directory watch) and, for Intelephense, batches `workspace/didChangeWatchedFiles` from a root watch. Live on 2.1.314: a type error appended by Bash reached the model as a diagnostic through the proxy and never with the stock Dart plugin; a method renamed by Bash in an unopened PHP file surfaced as `Undefined method` in the open caller.
- A PostToolUse hook runs `dart analyze --fatal-infos`, or `php -l` plus the project's PHPStan, on every edited Dart or PHP file and hands the result to the model beside the tool result, so an LSP diagnostic is confirmed or refuted in the same turn. `php -l` alone says it checks syntax only. `AC_CLI_DIAGNOSTICS=0` turns it off.
- `references/verification.md`: who checks what (workers their own files, the orchestrator the wave's files plus one project-wide analyzer, the full suite once in the background beside the final review), per-ecosystem commands for Laravel, Dart and TypeScript, the diagnostics rule, and rules for fast CI-safe tests.
- `ac:flow`: the default build flow for a medium or large request. Parallel research on Haiku and Sonnet agents, an `AskUserQuestion` interview scaled to the size, building in slices through `ac:plan-worker-*` with a briefing cut down from the execute template, an oracle review, and a one-question ceiling (about six slices or more than one sitting) instead of an automatic `/ac:plan`.
- `/ac:product` (`ac:product`): idea to feasibility-checked PRD and parallel-ready roadmap. Sized research (full for a new product, light for a feature), a lint-checked interview protocol, `docs/prd/<slug>.md`, `docs/ROADMAP.md` with Now, Next and Later bundles (`covers`, `after`, `touches`, `acceptance`), `.ac/tasks/<slug>-b<N>.yaml` files for `/ac:plan`, and printed handoff commands. User-started only.
- `ac:frontend-design` and the read-only `ac:design-director` agent (Opus, effort medium): the director proposes three directions for a greenfield UI, commits a token plan inside an existing system, or critiques screenshots; the implementer writes the code. References carry HIG, Material 3 and Refactoring UI numbers, a motion and performance decision table, the patterns that make generated UI look alike, a screenshot, axe and `design.md` lint verification loop, and an optional Google Stitch branch with its known failure modes.
- `ac:project-md-writer` and `ac:design-md-writer`: write, update or audit a `PROJECT.md` (what, core value, scope with reasons, constraints with reasons, decisions with rejected alternatives) and a `DESIGN.md` (components, data flow, invariants with a verify column, a change guide) in the shape Claude reads best. Both stay out of the always-loaded layer: the skill wires a one-line pointer into CLAUDE.md or AGENTS.md instead of an `@import`. `ac:design-md-writer` also carries a visual-identity branch for Google Labs' DESIGN.md token format and a naming rule for a project that needs both.

## [0.34.1] - 2026-10-30

### Changed

- `ac:librarian` adoption candidates no longer list the licence in the trade-off line (now size, breaking-change history, runtime cost, ecosystem fit), and the `opencode/ac` port is re-stamped. Licensing, terms of service and compliance are the project owner's call, so a research run spends no tokens on them; an adopt-vs-build report notes a candidate's licence only when the brief asks.

## [0.34.0] - 2026-10-28

Cost and speed work from a measured audit: 20 days, 77 sessions, about $13.9k at API list prices, 54% of it the Opus main thread's resident context and most of the rest Opus subagents. Every change below is measurable with the new `ac cost` and the extended `ac plan-stats`. `ac cost` splits each agent type by the effort its runs used and `ac plan-stats` sums findings per reviewer, so a later effort change can be judged on both.

### Added

- `ac cost [--days N] [--since YYYY-MM-DD] [--project <substring>] [--all-sessions]`: prices the main thread and each subagent type, split by the effort its runs used, from the session transcripts: runs, turns, output and context per turn, active minutes and dollars per run, and the share of cache writes that rebuilt a context after an idle gap. It uses the published per-model rates, older models included, with one-hour cache writes and the Haiku 5.5 tier above 100k prompt tokens, and counts a message a resumed session copied only once.
- `ac plan-stats --since YYYY-MM-DD`, lane plans archived under `.ac/coord/<slug>/bundles/`, and for executed plans the `[RETRY]` and `[REMEDIATION]` records per tier (as a share of that tier's executed steps) from each `wisdom.md`, plus findings per reviewer from the `Review:` lines of each `review-log.md`.
- `/ac:execute` records every retry rung and terminal step failure as `[RETRY] Step <N> <tier>: <rung 1|rung 2|terminal>, <cause>` and every orchestrator fix as `[REMEDIATION] Step <N> <tier>: <fix>`, both outside the wisdom caps, and opens each review-log entry with one `Review: <reviewer> CRITICAL <n> IMPORTANT <n> MINOR <n>` line per reviewer, so a tier or effort downgrade has a quality signal.
- `/ac:coordinate` writes `.ac/coord/<slug>/research.md` after Phase 2, stamped with the sha it describes, and names it in a ninth lane brief field, `research:`; `ac:plan --lane` reads it at Stage 1, skips the angles it anchors, and treats files an earlier merge changed as unanchored.
- `/ac:coordinate` asks `TDD?` once, beside `Roadmap?` at the lock, stores the answer as `tdd_mode` in `state.json` and passes it to every lane as a tenth brief field, `tdd:`. `ac:plan --lane` takes that mode when the stack has test infrastructure and returns no per-bundle `TDD?` entry; `Per bundle` (`tdd: ask`) keeps the old behaviour. Two Sonnet-coordinated runs on 2026-10-28 asked it per bundle 11 times and got `TDD` every time.

- `plugins/ac/hooks/pretooluse-shell-syntax-guard.sh`, a PreToolUse guard on Bash for every session. It denies `${(flags)name}`, a subscript flag such as `${a[(i)x]}` and a nested `${${...}}`, also after a `#` or `!` prefix and inside backticks, the zsh-only forms measured on Claude Code 2.1.311 to stop at the "Dangerous rm operation not ruled out" prompt, which is a safety check that bypass mode does not skip and which held an unattended `ac:explore` run overnight. The deny names a rewrite that bash and zsh read alike. Single-quoted text, `$'...'`, an escaped `$`, a comment, a heredoc body and an arithmetic subscript such as `${a[(i+1)]}` pass. It also denies a subshell closed right against the `$(...)` around it, `$(cmd | (cd dir && other))`, which the parser reads as an arithmetic close and which held a run at the same prompt; the deny names the one-space fix, `other) )`.

### Changed

- `opencode/ac` ports carry these changes where they apply (oracle gating on planner signals, the `[RETRY]`, `[REMEDIATION]` and `Review:` records, the research digest, the report budgets, Layer B); the Claude Code only `effort` and `cacheTtl` settings have no port. The earlier push left the `opencode-ac` provenance test red until the ports were re-stamped.
- `ac:plan-reviewer` runs on Sonnet 5.5 at effort `xhigh` (was Opus 5.5 at `medium`). The code-review replay ran a third arm on Sonnet `xhigh`: $11.07 and 22 CRITICAL or IMPORTANT findings, against Opus `medium` at $12.90 and 17 and Opus `high` at $15.07 and 29. Sonnet `xhigh` beats Opus `medium` on both, so the advisory plan pass moves; the final code review stays on Opus `high`.
- `ac:lane` runs on Sonnet 5.5 at effort `xhigh` (was Opus 5.5 at `high`). A lane orchestrates `ac:plan` and `ac:execute`; the steps that decide quality stay on Opus (the senior worker, the final code review, the oracle and the verifier). The same two-lane fixture run cost $1.01 a lane against $2.33 and took 16.5 minutes against 13.5, with a passed verdict and no CRITICAL or IMPORTANT review finding either way.
- Coordinate contract fixes from a review of a real run that switched to Sonnet mid-way:
  - A lane writes its report to `outcome.md`: Claude Code refuses a subagent's write to `report*.md`, which left four bundles of that run with no report in their archive. When a DONE block names none, the coordinator writes the block's text there before `diff -rq`.
  - `ac:plan --lane` always returns the Stage 3a `Proceed?` pair, and a product, naming or data reading the card does not settle is a question, never a choice the lane takes and reports afterwards.
  - Only `criteria.md` rows gate a merge: the coordinator no longer turns IDE hints into merge conditions or sends a lane code edits, and it asks the owner instead of accepting a lane's unasked reading.
  - `merge_after` records a merge order without a build dependency, and Phase 6g defines how the owner relocks a criterion or adds a bundle mid-run, under the fixed headers `Relock?` and `Add bundle?`, which the question-timeout hook always holds for the owner (`criteria_relocked`, `bundle_added`). In opencode away mode no contract change is made.
  - Every lane block is logged as `lane_status`, and a bundle question carries its bundle id in the header.
  - `stop-guard-coordinate.sh` sends a turn back once per prompt when it ends without the three status lines naming the marker's phase (bold, bulleted or space-trailed lines count; a timed-out question's one-line wait is exempt).
- `ac cost` splits the main thread by the model and effort each turn ran on, so a session that switches the orchestrator to Sonnet can be read against Opus.
- `ac:lane` sets `experimental: {cacheTtl: 1h}`. A lane ends its turn while its workers run, and 66% of its cache writes were full context rebuilds after the five-minute subagent TTL expired (median idle gap 526 s). Checked live on 2.1.311 that a plugin agent with the key writes one-hour cache entries.
- `ac:oracle` stays at effort `high`; only the advisory Stage 1 architecture oracle of `ac:plan`, which gates nothing, passes `effort: "medium"`. A `medium` default was tried in this release and reverted on the code-review replay below, because an oracle done-review is the same kind of read and is often the only independent one a change gets.
- `/ac:execute` 3b spawns `ac:oracle` only on the planner's own signals (a `rule-5-criticality` tier or a Stage 3.5 findings section). A path match alone, which fired an oracle on about 56% of execute runs, now adds a criticality line to the code-review brief instead.
- The orchestrator's context, measured over 43 execute and coordinate sessions: file reads were a fifth of what it carried, agent reports a sixth and skill bodies a seventh. Four cuts follow from that.
  - `plan/references/model-tiers.md` keeps the tier table, the five rules and the routing notes (6.5k characters, was 23.5k); the benchmarks, effort curves and cost measurements move to `model-tiers-evidence.md`, which no run reads.
  - `ac:plan-code-review` lists only the table rows that need action (not MET, not PASS, BROKEN) beside the summary counts, restates no met criterion in any form, and aims for under 900 words. Its median report ran 15.4k characters, mostly rows confirming a met criterion.
  - `ac:oracle` caps Coverage at three lines, CONFIRMED premises at eight (every REFUTED and UNSUPPORTED one is still listed, since plan 3.5c and execute 3c branch on them) and Dismissed candidates at three, and aims for under 900 words; its median report ran 10.9k characters.
  - `/ac:execute` Layer B no longer reads a file the wave created, which the diff already shows whole, reads a persisted diff in windows when the output came back as a 2KB preview, and reads beyond the diff in a window around the hunk instead of the whole file.
- `ac:plan-code-review` stays at effort `high`: the `medium` experiment was replayed on four real plans at both levels, and `medium` cost 14% less ($12.90 against $15.07) while returning 17 CRITICAL or IMPORTANT findings against 29, missing a defect the built app showed. A skill's `effort` frontmatter applies only to the turn that invokes it, and `/ac:execute` continues on task-notification turns at the session level, so its orchestrator effort is the session's to set, not the skill's.

### Fixed

- `ac run-stats` summed the first streamed copy of each message's usage, which carries a partial `output_tokens`; it now keeps the largest count per message id.

## [0.33.0] - 2026-10-20

Adds `/ac:coordinate`, a coordinator for a request too large for one plan. It researches the request, settles a roadmap with the owner, has `ac:oracle` review it, splits it into bundles and runs each through an `ac:lane` subagent in its own git worktree, merging finished bundles in dependency order into a local `coord/<slug>` branch. It ends with an `ac:auto-verifier` verdict and one push the owner approves. Checked live in fresh interactive Claude Code 2.1.303 sessions driven through tmux: one lane, two parallel lanes, a forced BLOCKER resumed with `RESOLVE`, a two-bundle away-mode run, and a real four-bundle run on a clone of this repository whose fixes ship in this release.

### Added

- `plugins/ac/skills/coordinate/SKILL.md` and its `references/`, the `/ac:coordinate <request> [--lanes N] [--max-workers N]` skill. The coordinator is the only writer of `.ac/coord/<slug>/`, relays the lanes' plan decisions to the owner in batches, re-runs the gates after each fast-forward merge, archives each bundle's plan, and never pushes without a `Push?` answer.
- `plugins/ac/agents/lane.md`, the `ac:lane` agent: opus, effort high, `isolation: worktree`, `autoCompactWindow: 400000`, denylist `NotebookEdit, EnterWorktree, ExitWorktree`. Spawned only by `/ac:coordinate`; runs `ac:plan --lane` then `ac:execute --lane` for one bundle and reports through a status block.
- `--lane` and `--slug` on `ac:plan`, and `--lane` and `--max-parallel N` on `ac:execute`. Lane mode implies auto mode, returns owner questions to the coordinator as pending decisions instead of asking, and skips the QA pass and the push.
- The coordinator marker `.ac/state/active-coordinate.json`, read by `session-start-plan-state.sh` (a SessionStart note with the slug and phase) and by `posttooluse-question-timeout.sh` (72 h bound, a coordinator continue text, with `Push?`, `Lane block?` and `Conflict?` always waiting).
- `plugins/ac/hooks/stop-guard-coordinate.sh`, a fourth Stop guard, registered in `hooks.json` beside the auto guard. It blocks a coordinator turn that ends with no verdict and nothing running, 3 blocks per phase, and fails open on every other condition. `ac:lane` is exempt from `pretooluse-file-scope.sh` and `subagentstop-background-guard.sh`, and `lane` joins the bare-name roster in `hooks/lib/ac-agent-scope.sh`.

### Changed

- `plugins/ac/references/working-rules.md` and `global-claude-md-section-template.md` gain one routing line for `/ac:coordinate`. `README.md` carries the new component, agent and hook counts; `hooks/lib/question-wait.sh` names the fourth Stop guard.
- Version 0.33.0 in `cli/ac/package.json`, `plugins/ac/.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`.
- Tuned from a real four-bundle run: the coordinator's slot budget prices a planning lane at 4 and an executing lane at `1 + min(max_workers, steps_total)` (the old 7 held a third lane for 15 minutes); a lane spawns at most 2 `ac:explore` and 1 `ac:librarian`, none when the brief anchors the files; a new `REVISE` message replaces the coordinator's own plan review and STOP-redispatch, and briefs carry requirements, never implementations; the lane loop relays owner questions last and asks a timed-out blocker once; criteria are command-tier wherever a command can show them, so a clean run can reach `passed`; a lane's `plan` blocker carries its header, so `Oracle CRIT?` and `Premise failed?` continue once in away mode as under `ac:auto`.

### Fixed

- `plugins/ac/hooks/lib/wake-count.jq` counted `gh pr checks <n> --watch --interval 30` as a never-ending follower (`\bwatch +-` matched the flag), so the execute and auto Stop guards blocked a legitimate background CI wait; `watch` now counts only in command position.
- `ac:plan --lane` returns `BLOCKED` on a plan-directory collision instead of appending a suffix the coordinator would not archive; the coordinator keeps the `plan-check` step total as `steps_total`; the SessionStart note after a compaction names `ac:coordinate` when only a coordinator run is live.

## [0.32.0] - 2026-10-18

Stops `ac:*` subagents from staying open on background work they started, replaces the unbounded searches that timed out in subagents with a deny that carries a working recipe, and makes every ac actor stop the test resources it starts, with `ac lease` stopping anything left behind at session end or at the next session start. Checked in 19 live scenarios in nested Claude Code 2.1.302 sessions with this plugin loaded from the working tree.

### Added

- `plugins/ac/hooks/pretooluse-subagent-bash-guard.sh`, a PreToolUse hook on Bash that denies an unbounded search from an `ac:*` subagent (or one of the eleven bare names): `find`, a recursive `grep`, `rg` or `fd` rooted at `/` or the home directory, `grep`, `rg` or `cat` over `~/.claude/projects`, `strings`, `grep -a` or `rg -a` on a file over 100 MiB, and a recursive `grep` from a repository root, which ignores `.gitignore` (one ran 31 minutes over a 44 GB repository). Each denial carries a working recipe (Glob, or Grep with `path`, the `search-history` MCP tool, a python `mmap.find`). Measured over the previous week: about 107 Bash timeouts across all projects, of which recursive search was 23, binary grep 21, root or home `find` 10 and transcript grep 4.
- `plugins/ac/hooks/subagentstop-background-guard.sh`, a SubagentStop hook that blocks an `ac:*` subagent once at its final report while a background task it started is still running. It reads the task from the subagent transcript (`backgroundTaskId`, Monitor `taskId`, text fallbacks), names each id and command, and asks the agent to `TaskStop` them unless its briefing keeps them, then to repeat its full report. On Claude Code 2.1.299 and later a background subagent with a live background shell parks after its report and wakes again when the shell ends: over the previous week 93 background children outlived the report of the agent that started them (75 agents), 49 of them commands auto-backgrounded on timeout.
- `ac lease` and `plugins/ac/hooks/session-lease-sweep.sh`. `ac lease add --kind <pid|adb-emu|simctl|playwright>` records a resource a session started (a pid with its start time and command match, an emulator serial, a simulator UDID, a Playwright session). The hook runs `ac lease sweep --session <id> --reason <r> --detach` on `SessionEnd` (not on `resume`) and `ac lease sweep --stale --detach` on `SessionStart` `startup`, which stops the leases of sessions whose `claude` process is gone. The sweep is detached because SessionEnd hooks share a 1.5 s budget that plugin timeouts do not raise. It stops only those four kinds through argv, never `close-all` or `kill-all`, checks pid identity before it kills, and skips a target that another live session leases. A pid lease is refused for a process with a controlling terminal (one the user started in another tab), an emulator lease records its AVD name and is skipped when another emulator holds the serial, `ac lease release` drops a lease the actor stopped itself, the stale sweep judges each entry by its own owner, and a sandboxed session's store under `/tmp/claude-<uid>` is swept too. `working-rules.md` gains a stop-what-you-started bullet under "Before you call it done" with the lease command, and the `SessionStart` working-rules hook now substitutes the plugin root into the text it delivers. The `ac:qa` skill reuses a running device, leases what it boots, checks pid identity before a kill, and stops an Android emulator with `adb -s emulator-<port> emu kill`.
- `TaskStop` in the allowlists of `ac:plan-worker-quick`, `-junior`, `-junior-high`, `-senior`, `ac:qa-tester`, `ac:auto-verifier` and `ac:explore`, so each can stop the background task the new guard names. `ac:oracle`, `ac:librarian`, `ac:explore` and `ac:plan-code-review` carry bounded search recipes and a no-servers rule.

### Fixed

- The `ac:explore` read-only guard (`pretooluse-explore-budget.sh`) denied commands that were read-only: about 160 false denials a week, from a `>` or `|` inside a quoted argument and from `git tag --list`. The redirect and segment checks now run on the command with quoted spans blanked by the new `plugins/ac/hooks/lib/blank-quotes.sh`, redirects into `/tmp` or `$TMPDIR` are allowed, and the `git tag` list forms are allowed. Replaying 99 sampled past false denials: 0 are denied now.
- The workers' sentence "In a subagent, ending the turn ends your run" was false: a background subagent with a live background task parks after its final turn and wakes again when the task ends. It is replaced by an instruction to stop what the agent started before it reports.

## [0.31.1] - 2026-10-17

Brings the terminal guide in line with what iTerm2 3.7.6 and Claude Code 2.1.302 actually do: a session waiting on you bounces the dock icon while a finished turn stays quiet, `Cmd+c` is no longer offered as a way to copy in fullscreen, and two-finger swipes switch tabs with alternate mouse scroll off. CI installs ripgrep so the announce guard tests run.

### Added

- `plugins/ac/docs/terminal-setup.md` has a Notifications section. A user-level `Notification` hook bounces the iTerm2 dock icon (OSC 1337 `RequestAttention`) when a session is blocked on a question, a permission prompt or an MCP elicitation. `messageIdleNotifThresholdMs` at 24 hours stops the "Claude is waiting for your input" banner that followed every finished turn. Measured with logging hooks on 2.1.302: `AskUserQuestion` fires `PermissionRequest` at once and `permission_prompt` about 6 seconds later, and `idle_prompt` comes about 60 seconds after a turn ends. A hook has no controlling terminal, so the script writes to the tty of the nearest ancestor that has one, and wraps the sequence for tmux.

### Fixed

- The terminal guide no longer lists `Cmd+c` as a way to copy a Claude Code selection in iTerm2. iTerm2 3.7.6 drops Command-modified keys under the kitty keyboard protocol unless the profile's Command keys are set to Super (`iTermModernKeyMapper.swift`), and setting them to Super sends every Command shortcut to the app ahead of the menus (`PTYSession.m`, `handleKeyDownWithBuckyBits:`), which breaks `Cmd+v`, `Cmd+t` and `Cmd+w` in those tabs. The guide's Apply step therefore leaves Claude Code's Copy on select at its default (on) instead of turning it off, so a drag still lands on the clipboard, and it points to `Ctrl+c` with a selection, `Ctrl+Shift+c` and `/copy`. iTerm2's own copy on select stays off.

- `plugins/ac/docs/terminal-setup.md` now also turns off iTerm2's Advanced setting `AlternateMouseScroll` ("Scroll wheel sends arrow keys when in alternate screen mode"). With it on, a two-finger swipe in a fullscreen Claude Code tab still did not switch tabs after `ReportHorizontalScrollEvents` was off: iTerm2 3.7.6 sends the horizontal scroll as `←` and `→` keys before it tries swipe to switch tabs (`PTYMouseHandler.m`, `scrollWheelShouldSendDataForEvent:at:`), and its own settings text says "Alternate mouse scroll takes priority over swipe to switch tabs." Captured on 2.1.302: Claude Code sets mouse modes 1000, 1002, 1003 and 1006 and never `?1007h`, so the profile's own alternate scroll stays off and only the Advanced setting was in the way. CI also installs ripgrep, which the announce guard tests need and the runner image lacks.

## [0.31.0] - 2026-10-17

Lets an `ac` session carry on while you are away. A question that times out under the new opt-in AFK timer gets a wait by default, and only plan-side questions in an `ac:auto` run continue on their Recommended option; `ac:auto` can also adopt work already under way when you hand off mid-session. An opt-in hook keeps session titles current instead of frozen on the first prompt, with your own naming prompt or a tracker-key format, and never over a manual `/rename`. The dash rule now covers only artifacts a person reads, so plans and logs are no longer dash-checked. Also adds an iTerm2 terminal setup guide.

### Added

- `ac:auto` adopts in-flight work when a session hands off to it mid-run. Phase A admits four sources: an `ac:plan` interview checkpoint (the slug is passed verbatim), an execute run in this session (never re-invoked, staying on the current branch), a written plan not yet executed, and ad-hoc work. Ad-hoc work with inadmissible criteria finishes normally with a closing report and no marker. Criteria gain `adopted_from` and a per-criterion `anchor`, and `ac:auto-verifier` caps `adopted_from: adhoc` at `human_needed`.
- `hooks/posttooluse-question-timeout.sh`, a PostToolUse hook that answers a timed-out `AskUserQuestion` with a wait by default. `AC_QUESTION_TIMEOUT=0` turns it off, and `AC_QUESTION_TIMEOUT_SHAPE` (`context` or `block`) selects how the answer is delivered. On an idle timeout only plan interview gates and plan-side questions continue, at most one Oracle CRIT? per run, recorded as "timed out, not user-approved" and only in the session that owns `.ac/state/active-auto.json`. Execute BLOCKERs still wait.
- `hooks/lib/question-wait.sh`, a latch that lets the three Stop guards allow a turn waiting on a timed-out question. The guards' halt clause now reads "stop, pause, or take back control".
- AFK timeout opt-in in `/ac:install` (W.afk). It adds `CLAUDE_AFK_TIMEOUT_MS=180000` and `AC_AFK_TIMER=1` to the `claude` shell wrapper, or to the user settings `env` when no wrapper is used. Measured on Claude Code 2.1.302 with Opus 5.5 on 2026-10-17: supervised sessions waited in 3 of 3 runs on the hook's wait text, and sessions owning the `ac:auto` marker continued in 3 of 3.
- `hooks/userpromptsubmit-session-title.sh`, an opt-in UserPromptSubmit hook (`AC_SESSION_TITLE=1`) that keeps a session's title current. Claude Code titles a session once, from its first prompt: on 2026-10-17 every one of 190 sessions with an `ai-title` held a single value. On the first typed prompt and every `AC_SESSION_TITLE_EVERY`-th (default 10), a detached `claude -p` on Haiku names the session from its active context (the latest compaction summary, then the last 50 prompts, replies and tool calls), and the name is applied on the next prompt through `hookSpecificOutput.sessionTitle`, so no prompt waits on the model. The default is 2 to 4 kebab-case words. `AC_SESSION_TITLE_PROMPT` or `~/.claude/ac/session-title.md` replaces the naming prompt, and `AC_SESSION_TITLE_PATTERN` sets the format a title must match, for example tracker keys such as `RYTC-123`. A title set with `/rename` or `--name` stops the hook for that session. A prompt that neither applies nor generates a name reads only a small state file, and the transcript is scanned incrementally, since a full scan of a 495 MB transcript took 3.6 s. Verified live on 2.1.302: the title followed a topic change, survived `claude -c`, and held after a manual `/rename`. 2.1.302 sends no `source` in the UserPromptSubmit payload, so task notifications and peer-session messages are recognised by their text and not counted; a prompt typed while the model is busy (stored only as a `queued_command` attachment) reaches the excerpt; `{{CURRENT}}` falls back to Claude Code's own `ai-title`, kebab-cased for the built-in prompt, since `session_title` carries only a custom title. Haiku answered the built-in prompt with five words in about one run in five, so its answer is kebab-cased and cut to four words before validation. A collision suffix is accepted as the hook's own only on the first scan after it applied that name. `/ac:install` offers the key as Group G.
- `plugins/ac/docs/terminal-setup.md`, a machine setup guide for iTerm2 with one Claude Code session per tab, independent of the plugin: the fullscreen renderer (and removing `CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN`, which overrides `tui`), `leftArrowOpensAgents` and `copyOnSelect` off in `~/.claude.json`, and iTerm2 `CopySelection` and `ReportHorizontalScrollEvents` off so a two-finger swipe switches tabs again. Checked on Claude Code 2.1.302 and iTerm2 3.7.6 on 2026-10-17: `/tui` reported fullscreen once the env key was gone, `←` on an empty prompt opened agent view with the key `true` (its default) and did nothing with it `false`, and `/config leftArrowOpensAgents=false` writes the key.

### Changed

- `ac:plan` asks `Proceed?`, `TDD?` and `QA?` in a single `AskUserQuestion` call.
- `ac:auto` A4 treats the question timer as absent in a background session (`CLAUDE_JOB_DIR` set): Claude Code 2.1.302 never arms the timer when the session kind is `bg`, so a question there would wait forever. `/ac:install` Phase 5 now says that a shell rc edit reaches only a session started from a shell that read it, that `/exit` only detaches a daemon-hosted session, and that the timeout does nothing in background sessions. Found on this machine: after an upgrade and a "restart", the reattached background session still had no `AC_AFK_TIMER`.
- The dash rule in the global CLAUDE.md template and `language-style-template.md` now covers only artifacts a person reads (commits, PRs, code comments, public docs, tickets, emails), and drops the "anything you cannot place counts as an artifact" fallback, which pulled plans into scope. Working files (plans, logs, evidence, reports, notes, memory) are written LLM-friendly and never checked for dashes, not even as one clause inside a larger check command; `ac:plan` and `ac:execute` say so for everything under `.ac/`. A prompt file that ships (a CLAUDE.md, a skill, agent or command body) is named as an artifact. Measured with headless Opus 5.5 runs on 2026-10-17: a dash check on a freshly written plan dropped from 2 of 3 runs to 0 of 4 once the inline-clause wording landed, and commit messages stayed dash-free in 3 of 3.
- The `<auto_mode>` tables in `execute` and `plan` gain an "On AFK timeout" column.
- `working-rules.md` gains a hand-off line, and plan resume restores `topic`.

## [0.30.0] - 2026-10-17

Moves the ac workflow rules out of the global CLAUDE.md and into the main thread only. Measured on Claude Code 2.1.301, every subagent spawn re-wrote its CLAUDE.md as cache creation, so the roughly 2,200 tokens of workflow text were paid fresh on each of nine agents' spawns. The rules now ship as `references/working-rules.md` and reach the main thread through `--append-system-prompt-file` on a wrapper launch or a SessionStart hook otherwise; the CLAUDE.md block keeps the personal rules subagents still need. A Claude Mod was the first choice and is deferred: `prompt.compose` is bypassed for user-installed plugins on managed or Team sign-ins. Also adds the `ac-php-lsp` plugin, per-spawn effort, and an `ac:qa` hardened for background testers.

### Added

- `ac-php-lsp` 0.1.0, a second plugin in the marketplace: Intelephense with `**/build/**` and `**/.claude/worktrees/**` added to its default excludes. On the stock `php-lsp`, a Flutter `build/` of 62,788 files and 823 symlinks, mostly Xcode SourcePackages, stalled Intelephense's file search: no index within 150 s rooted at that checkout and none within 6 minutes from the main checkout holding it as a worktree, so cross-file LSP requests returned nothing. With the exclude it indexed 11,614 files in 9.4 s. Nested worktrees cost a main-checkout server 378 MB for one worktree, plus a duplicate definition per copy.

### Changed

- The ac workflow rules move out of the global CLAUDE.md block into `plugins/ac/references/working-rules.md` and reach the main thread only. Wrapper launches pass `--append-system-prompt-file` (the wrapper also sets `AC_WORKING_RULES_APPENDED=1`, which keeps the hook silent), and every other launch gets the rules from the `SessionStart` hook `plugins/ac/hooks/session-start-working-rules.sh`. Subagents never receive them. Measured on Claude Code 2.1.301 (2026-10-16): each subagent spawn wrote its `messages[0]` (CLAUDE.md hierarchy plus brief) as cache creation, about 23k to 34k tokens created against about 9.2k read, and the global block's workflow sections were about 8,700 bytes, about 2.2k tokens, re-written on every spawn. No settings key or env var exists for the append flag, so the shell wrapper is the only route.
- Why not a Claude Mod: on an org-managed Team sign-in, Claude Code 2.1.301 logs the `prompt.compose`, `prompt.section` and `prompt.context` hooks of a user-tier plugin as "bypassed by cc-plugin-sec-default (tier user)", so a mod cannot change the system prompt there. Only `agent.spawn` still runs on that sign-in.
- The `SessionStart` hook stays silent on `--resume` when the transcript already holds the rules, and while the global CLAUDE.md still carries the old workflow headings. Measured: `--resume` persisted the earlier copy and the resumed session carried the rules twice. `--resume` and `-c` also restore the session's first system prompt from its `prompt_snapshot` and ignore the new launch's append flags (2.1.301 and 2.1.302), so behind the wrapper a session first opened without it had no copy at all; outside a fresh startup the hook now reads the latest snapshot instead of trusting `AC_WORKING_RULES_APPENDED`, and trusts that variable only when the nearest `claude` ancestor passed `--append-system-prompt-file`. The hook output stays under the 10,000-character cap per hook output; the text is 8,354 characters.
- `/ac:install` writes the split layout: the global CLAUDE.md block without the workflow sections, and the stable copy at `~/.claude/ac/working-rules.md`. On upgrade it migrates personal fragments into `## My workflow`. It offers to add the append-file flag to a shell `claude` wrapper and adds it only on a yes.
- Per-spawn `effort` replaces the inherited session effort in three places. `/ac:execute` Phase 2e retries a failed quick, junior or junior-high step once at the same tier with effort one step up (quick `high`, junior and junior-high `xhigh`) before it escalates a tier; senior has no effort rung, because Opus 5.5 scores best at `medium`, and `STEP_FAILURES` counts one entry per failed step. The execute criticality oracle and the plan Stage 3.5 oracle run at `medium` on the weakest signal. `ac:explore` spawns in plan research and `/ac:init-project` take effort from their depth: quick `low`, medium `medium`, thorough `high` (in `/ac:init-project`, whose briefs say shallow, medium and deep: `low`, `medium`, `high`). Only the subagent `effort` field is measured here (`"effort":"medium"` in the subagent transcript); the mapping itself is by design and has not been measured per depth.
- `ac:init-project` Phase 5 and `lsp-wiring.md` Rule 1b: the language-server proposal now drops extensions an enabled plugin already serves and plugins the user set to `false`, so it cannot re-enable `php-lsp@claude-plugins-official` over `ac-php-lsp`.
- CI and the preflight rules now run `bun run test:node`, the `node:sqlite` suites that bun cannot load, on Node 24. The 22.13 floor in `engines` is not exercised in CI.
- `/ac:install` Phase 3 and the global CLAUDE.md template: `Identity` keeps git work out of the author rule. Commits take their identity from `git config` as it stands, with no `-c user.name`, `-c user.email` or `--author`, and no `Co-Authored-By` or `Signed-off-by` trailer naming the operator unless the repository requires a DCO sign-off (`git commit -s`). Each earlier wording that mentioned trailers, "commit trailer" in the author rule and then an explicit trailer list with the git email, was followed by commits carrying a `Co-Authored-By` naming the operator, who was already the author; briefs and commits also passed `git -c user.email=` or `--author` and committed under the author address. Claude's own trailer stays with the `attribution.commit` setting.
- `ac:qa` and `/ac:execute` Phase 3e, hardened after 19 real runs (2026-10-13 to 2026-10-16). Measured: 25 of 27 tester spawns ran in the background against the skill's foreground rule; one tester called `Monitor`, got "No such tool available", then ran a 900 s sleep loop until killed; 5 of 19 runs had no usable closing block; 20 of 27 testers wrote to `/tmp`; one project's learnings hit the 150-line cap in three days. The skill now accepts an async tester that resumes on its notification, boots each Target kind before the tester starts, gives every run dir a `*` `.gitignore` and a scratch dir instead of appending `.ac/` to the project `.gitignore`, writes `result.txt` for Phase 3e to read, and with a plan sends open lows to Deferred Ideas. The tester never waits past about 120 s in one call, touches only what it created and checks learnings before filing; a live-walk plan step no longer replaces the QA pass.
- `git-master` and `/ac:commit` replace the file-count rubric (3 files need 2 commits, and so on) with one rule: one commit per atomic unit, such as a function with its test or a migration with the model change it needs. Commits stay local unless the caller asks for a push, and a rewritten history needs `--force-with-lease` and its own request: `/ac:commit` now asks before a force-with-lease push after fixups. Found by the prompt audit (Claude Code 2.1.301, `claude-opus-5-5`).
- `/ac:install` Group B "Auto-accept edits" now says it pins `acceptEdits` over the auto-mode default that Claude Code 2.1.284 and later use, so Bash and MCP prompts come back. The install question now says these keys change a permission default instead of loosening a gate.
- The README requires Git for Windows (Git Bash). The plugin's hooks are `sh` scripts, and without Git Bash Claude Code runs them in PowerShell, where a guard that fails blocks the call.
- `plan-worker-senior`, `-junior`, `-junior-high`, `-quick` and `plan-reviewer` are retuned for the 5.5 models, with junior-high described as a borderline signal rather than a stronger worker. `explore` and `librarian` drop the restate-the-target step and the clauses that conflicted with their budget rules.
- The global CLAUDE.md section template gains one sentence in `Run to completion` for subagents. The main-thread wait bullets stranded a subagent that ends its turn, and two `ac:plan-worker-junior-high` runs followed them into "No such tool available: Monitor".
- `skill-creator` and `command-creator` route through the qualified `ac:agent-creator` and `ac:command-creator` without an "if available" hedge, and the `prompt-writer` reasoning snippet no longer asks for `<thinking>` and `<answer>` tags, which current Opus, Sonnet and Fable models can decline as reasoning extraction.

### Fixed

- `search-history` no longer hangs when `kind` is combined with `since` or `until` in `content` or `sessions` mode. SQLite drove that join from the `turns_kind_ts` index and re-ran the FTS5 MATCH once per outer row; because `node:sqlite` is synchronous, the MCP server's event loop stayed blocked and every ac tool in the session went silent, past the 1,800 s tool timeout. Over 378 paired calls from 2026-08-27 to 2026-10-16, 16 of the 26 calls in that combination took over 20 s, against 5 of the other 352. Both builders now use a `CROSS JOIN`, which keeps FTS as the outer loop: on the real archive the call that timed out at 1,800 s returns in about 4 s, and one measured at 260 s in about 1 s, with identical rows, snippets and scores. A `node:sqlite` test asserts the plan starts at `turns_fts` for all 128 filter combinations in both modes.
- The strict wake-count guard counts a bounded `timeout N` (0 < N <= 3600 s) behind a redirect (`2>&1`, `&>log`, `>&log`) or a leading `cd <dir> &&`, `NAME=value &&` or `export ... &&` segment. Such a wait was not counted as background work before. `;`, `|`, a background `&`, a newline in the prefix, and any `$(`, backtick or process substitution before the `timeout` (double-quoted included) still reject the command. Found by the prompt audit (Claude Code 2.1.301, `claude-opus-5-5`).
- Agent and skill bodies no longer say the plugin-root variable expands only in hook and MCP strings: on Claude Code 2.1.301 the loader substitutes it in skill and agent bodies too, so the old sentence rendered with the path in it and refuted itself. `qa-tester`, `auto-verifier`, `auto` and `qa` now describe it in words, `ac:auto` still passes the schema path because only the spawning skill can expand the skill-directory variable, and `execute` and `qa` cite `wake-count.jq` through the plugin-root variable so the citation survives install.
- `claude-md-rules-creator` no longer tells the model to run `/memory`, a dialog the Skill tool cannot open. It reads the `Contents of <path>` headers in context for the pre-draft audit, and for every check after writing asks the user to run `/memory` (which reloads the memory files) or checks in a fresh session, since the headers keep the session-start load.
- Plan and execute contradictions: `plan` describes Stage 5.5 as a single advisory pass with no loop wording left, and `execute` Phase 3e defers open lows and unfixed mediums to `## Deferred Ideas`, where it named mediums only.

## [0.29.0] - 2026-10-13

Adds a QA-engineer pass. Until now `ac` verified work per step (execute Layer C) and kept learnings per plan; nothing tested a finished change as a whole the way a person would. Measured on 2026-10-13 with one live `/ac:qa` run on a static fixture page carrying a deliberate fixed-width nav: the tester derived 20 cases (7 functional, 4 responsive, 4 design, 5 security, 1 regression) through the playwright-cli fallback, found the overflow at 375 and 768 px plus a form submit that reloaded the page, the orchestrator fixed both, and one retest confirmed the fixes, one sample. The tester returns its report as text and `ac:qa` writes `report.md`, because Claude Code 2.1.296 refuses a subagent `Write` to any `report*.md`, `summary*.md`, `findings*.md` or `analysis*.md` (read off the binary, `tengu_subagent_md_report_blocked`).

### Added

- `/ac:qa [--plan <slug>] [<focus>]`, a skill that detects the project's own test tool (Playwright Test, Cypress, Laravel Dusk, Pest browser, Flutter `integration_test`, with playwright-cli as the fallback and no MCP server), briefs `ac:qa-tester`, fixes critical and high findings, runs one bounded retest, and prints a `QA result:` block. Standalone runs land in `.ac/qa/runs/<YYYYMMDD-HHMMSS>/`. An environment failure ends the run as `could-not-run` and never raises a question.
- `ac:qa-tester`, a sonnet agent at `effort: high` with `Read, Grep, Glob, Bash, Write`. It covers functional, responsive, design and security cases, probes only the local or dev URL in its brief, and writes only inside its run directory, never application code.
- `.ac/qa/learnings.md`, written by `ac:qa` with six sections (boot and run, auth and fixtures, stable selectors, flaky areas, known gaps, recurring defects), capped at 150 lines.
- `/ac:execute` Phase 3e, after the final code review and before the final commit, runs `ac:qa` for plans whose `**QA**` line is true and files its run under `.ac/plans/<slug>/qa/<YYYYMMDD-HHMMSS>/`. `--no-qa` skips it; an absent line counts as false.
- `/ac:plan` asks a Stage 3 `QA?` question and reads `.ac/qa/learnings.md` in its Stage 1 survey as a `QA learnings` convention.
- `plan-scaffold --qa <true|false>` writes the `**QA**` frontmatter line, and `plan-check` requires it. `/ac:execute` runs a plan written before the field with QA off rather than stopping on that one error.

## [0.28.0] - 2026-10-12

Brings the plugin in line with Claude Code 2.1.296 and Haiku 5.5, which `model: haiku` resolves to on the Anthropic API since 2.1.293 (Haiku 4.5 on Bedrock, Vertex, Foundry and Claude Platform on AWS). Both haiku-tier agents now pin `effort: medium`, because Haiku 5.5 accepts an effort and `ac:explore` had been inheriting the session's `high`. Measured on 2026-10-12 over every local subagent transcript, `ac:explore` on Haiku 4.5 (572 runs) produced about 8,000 output tokens in 124 s per run; on Haiku 5.5 at the inherited `high` (150 runs) it produced about 26,100 in 166 s, with tool calls moving from 34.9 to 30.9 and the estimated cost per run from about $0.20 to $0.03. A live spawn after the pin ran at `medium` (the subagent transcript records `"effort":"medium"`) and spent 1,484 output tokens on a one-pass brief that took 2,068 at `high`, one sample each.

### Added

- `effort: medium` in the frontmatter of `agents/explore.md` and `agents/plan-worker-quick.md`, Haiku 5.5's default. It replaces inheriting the session effort, which cost `ac:explore` about 3.2 times the output tokens of Haiku 4.5.
- Haiku 5.5 guidance in both agent bodies, a paragraph in `ac:explore` and two constraints in `ac:plan-worker-quick`. The 2.1.296 binary adds its own anti-early-stopping section to the main-thread prompt, which a subagent does not receive (read off the binary, not measured), so `ac:explore` now finishes every target the brief names and checks that each cited `file_path:line_number` was opened, and `ac:plan-worker-quick` finishes the step's full scope and reads the verification result before it reports.
- `ac:prompt-writer` ships `references/haiku-5-5-tuning.md`, the Haiku 5.5 delta from Anthropic's prompting guide and docs: start at `medium`, `low` for chat and short tool tasks, `high` for knowledge work, longer agent tasks and strict instruction following, and `thinking: disabled` accepted at `high` or below (400 at `xhigh` and `max`). The skill's knob table carries Haiku 5.5 in place of Haiku 4.5.
- `ac:agent-creator` documents `autoCompactWindow` (new in 2.1.296, lowers the window a subagent inherits), `omitClaudeMd` (2.1.271), the Agent tool's per-invocation `effort` parameter (2.1.292) with the full precedence order, the 32-skill preload cap (2.1.295), and the `claude --debug` hint for unrecognised frontmatter fields (2.1.296).
- A one-step install line, `/plugin install ac --marketplace anilcancakir/claude-code`, in `README.md` and `plugins/ac/README.md`, which `claude plugin validate` asked for. The two-step form stays.

### Changed

- `model-tiers.md`, `plan-template.md` and `ac:execute` split the quick tier by provider: Haiku 5.5 at `medium` is the tier on the Anthropic API ($0.10 / $0.50 per MTok, 1M context, FrontierCode 1.1 Main 46.4% against Sonnet 5.5's 52.1%, Terminal-Bench 4.0 39.2% against 70.6%, no SWE-bench published), and Haiku 4.5 is the third-party fallback. The reason to escalate a quick step in an inconsistent codebase is now the capability gap, not a missing effort lever. The quick row's cost column keeps the Haiku 4.5 tokens it was measured on and says so.
- Sonnet 5.5's cache read is $0.10 per MTok since 2026-10-07 (was $0.20), updated in `model-tiers.md` and the prompt-writer knob table. The per-step cost column and its 1.9x / 2.3x / 4.3x ratios were priced before the cut and say so; they were not recomputed.
- The lean roster in `global-claude-md-section-template.md`, both copies of `claude-code-builtin-prompts.md` (`ac:prompt-writer`, `ac:claude-md-rules-creator`) and the CLAUDE.md creator's docs adds `claude-haiku-5-5` as of 2.1.296, and states that a model missing from the registry, or any haiku or sonnet name outside the roster, falls back to CLASSIC. Whether Haiku 5.5 carries bundle sections is marked not verified, since no `prompt_snapshot` was taken on it.
- `pretooluse-explore-budget.sh` and `stop-guard-announce.sh` label their historical measurements with the model they ran on (Haiku 4.5), comment changes only. The explore budget hook stays: on Haiku 5.5 `ac:explore` still averaged 30.9 tool calls over 150 runs. Haiku 5.5 has not been run on the announce judge's labelled set, so the judge stays on `sonnet`.
- `ac:agent-creator`, `ac:command-creator` and `ac:skill-creator` say Haiku 5.5 supports `effort` and that only Haiku 4.5 does not, replacing "Haiku supports no effort value".
- `install-settings.md` records that `OfferChromeSetup` (2.1.296, deferred and experiment-gated) is deliberately left off the Group D unused built-ins list, since widening the option would re-ask it on every `--upgrade`.

### Fixed

- The Claude Code facts the plugin stated that no longer hold: "There is no Haiku 5" (both `opus-5-tuning.md` copies, in `ac:prompt-writer` and `ac:skill-creator`) and "Haiku supports no effort parameter" (`ac:agent-creator`, `ac:command-creator`, `ac:skill-creator`, `model-tiers.md`, `plan-template.md`, `ac:execute`); "only Read loads path-scoped rules" (`ac:claude-md-rules-creator`, `loader-and-injection.md`, `rules-writing.md`, `layered-context.md`, `anti-patterns.md`), which is now Read, Write or Edit since 2.1.288 and a single-file Bash `cat`, `head`, `tail`, `sed -n` or `grep` since 2.1.293, with MultiEdit and NotebookEdit marked not verified; and the 64-character agent `name` cap in `ac:agent-creator`, which is 256 since 2.1.292.

## [0.27.0] - 2026-10-01

Makes a machine's context trims installable, and lets `/ac:install` upgrade an earlier setup instead of re-asking everything. On the author's machine on 2026-10-01 (Claude Code 2.1.286, Opus 5.5 1M), an empty `claude -p ok` went from 28,290 to 17,204 input tokens, most of it from unsetting `ENABLE_TOOL_SEARCH=auto` (about 9,600), which `/ac:install` now detects and reports, and from Group D denies the operator opts into; auto-memory indexes that had grown to 17KB and 20KB, about 5k tokens on every session of their project, came down to between 2.3KB and 6.2KB under the new hook's budget.

### Added

- `posttooluse-memory-index-budget.sh`, a `PostToolUse` hook on `Write|Edit|MultiEdit`. Claude Code loads the first 200 lines or 25KB of a project's auto-memory `MEMORY.md` into every session and only steps in itself near that cap. When a write to `projects/<project>/memory/MEMORY.md` leaves the index over 80 lines, 10240 bytes, or any line over 150 bytes (counted in bytes, so a Turkish letter is two), the hook answers `decision: "block"` with an instruction to shorten pointers, merge superseded memories and move large themes into `_index-<theme>.md` sub-indexes; it never edits the file. `AC_MEMORY_INDEX_MAX_LINES`, `AC_MEMORY_INDEX_MAX_BYTES` and `AC_MEMORY_INDEX_MAX_LINE_BYTES` move each limit, and 0 turns one check off. It fires inside subagents too and fails open; an index moved by `autoMemoryDirectory` is not covered. Its contract is pinned by a Bun test that runs the script, the first hook in the repo with one.
- `/ac:install` Group F asks once whether to set `autoUpdate: true` on the `github`, `git` and `url` marketplaces in `extraKnownMarketplaces` that carry no `autoUpdate` key, since third-party marketplaces default to off. `claude-plugins-official` and any marketplace already toggled under `/plugin` are left alone, and the question is skipped with a note while `DISABLE_UPDATES`, `DISABLE_AUTOUPDATER` or `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` switches the update pass off. "Leave them off" writes `autoUpdate: false`, the value they already behave as, so the answer is on disk and no later run asks again.
- `/ac:install` reports three things it never edits: an `ENABLE_TOOL_SEARCH` of `auto` or `false` in the environment, `settings.json` or a shell rc file (unset defers every MCP tool schema; unsetting `auto` saved about 9,600 tokens per session on a 1M window), a legacy top-level `autoUpdates` key, and a hand-installed `hooks.PostToolUse` copy of the memory index hook that would fire twice.
- `/ac:install --upgrade` brings a machine set up by an earlier `/ac:install` up to the installed plugin version and asks only what it has never asked. It keeps both style skills without asking, reads the languages and every CLAUDE.md placeholder from the current file, folds the CLAUDE.md confirmation into one gate that shows the diff of the fenced block (and skips it when nothing changed), applies Groups A and C as always, and offers only the opt-in options that are not yet answered. The answers live in a new `~/.claude/ac-install.json`, written by every non-dry run; on a machine set up before it existed (recognised by the CLAUDE.md fence markers, an install backup or the Group C deny entries), an option whose keys are all on disk counts as applied, so only the options that are partly or not at all present are asked. Each answer is recorded from the disk after the write, so a plain re-run cannot turn an applied option into a decline; a declined option stays declined when a release widens it, and a missing style skill is offered once rather than rebuilt on every upgrade. Under `--dry-run` it lists what a real upgrade would ask.
- `/ac:install` prints a `diff` of `settings.json` against a snapshot taken in the same run, with the MCP token masked inside the command.

### Changed

- Group D's "Unused built-ins" also denies `ShareOnboardingGuide`, `DesignSync`, `ReportFindings` and `Agent(statusline-setup)`. `/code-review` uses `ReportFindings` only when `CLAUDE_CODE_REPORT_FINDINGS` is set and prints its findings as text otherwise, so it keeps working; the `code-review` skill is deliberately left on, because `/batch` invokes it by name.

### Fixed

- Group B's "Skip dangerous prompt" wrote `permissions.skipDangerousModePermissionPrompt`, where Claude Code never reads it; the 2.1.286 binary reads the key only at the top level. It now writes the top-level key, and the Group C migration moves a nested `true` written by an earlier run.

## [0.26.0] - 2026-09-28

Brings the plugin in line with Sonnet 5.5, which `model: sonnet` resolves to from Claude Code 2.1.284 (every build up to 2.1.283 resolved it to Sonnet 5). Both junior worker tiers and `ac:librarian` already run it; the one frontmatter change is `ac:plan-worker-junior` moving to `high` effort.

### Added

- `ac:prompt-writer` ships `references/sonnet-5-5-tuning.md`, the Sonnet 5.5 delta over Sonnet 5 from Anthropic's prompting guide, what's-new page and system card: recalibrated effort levels, `thinking: {"type": "between_tools"}` as the floor where `disabled` now returns 400, forced `tool_choice` returning 400, early check-ins at `low` and `medium`, unrequested tests and docs at every level, self-started review rounds at `xhigh` and `max`, search over training knowledge, and what Claude Code 2.1.284 gives the model. The skill's knob table, anti-pattern rows and checklist carry Sonnet 5.5 in place of Sonnet 5.

### Changed

- The announce guard's judge stays on the `sonnet` alias and now runs Sonnet 5.5. Its 44-stop measurement ran on Sonnet 5, and 5.5 recalibrates effort and thinks before almost every reply from `medium` up, so the agreement and the latency are unmeasured until the labelled set is re-run (a four-case smoke test matched every label at 2.5 to 2.8 s); `AC_ANNOUNCE_JUDGE_MODEL=claude-sonnet-5` restores the measured judge.
- `ac:plan-worker-junior` and `ac:plan-worker-junior-high` name Sonnet 5.5 and add the two habits Anthropic documents for it: they leave out tests, docs and supporting files the step did not ask for, and they carry a step through instead of stopping to confirm, stopping early only for a briefing gap, a contradiction, a tier mismatch or a blocker they cannot clear. `ac:plan-worker-junior` moves from `medium` to `high` effort: on the Sonnet 5.5 system card's per-effort FrontierCode curve, the benchmark closest to a fixed-scope plan step, `medium` scores about 36.5% against 49.4% at `high` for roughly 1.7x the output tokens. Both junior tiers now run `sonnet` at `high`; `junior-high` stays as the planner's borderline signal until 5.5 runs show whether it should move to `xhigh` or fold into `junior`.
- `ac:librarian` checks release-sensitive specifics (a default, a limit, a price, a model ID, a flag) against a page fetched in the same run, because Sonnet 5.5 tends to answer those from training knowledge.
- Every place that selects a model names the alias (`haiku`, `sonnet`, `opus`) rather than a versioned ID: the routing tables in `model-tiers.md`, the plan template and `ac:execute`, the `model:` examples in the skill, command and agent authoring templates, and the skill-creator override table. Versioned IDs remain only in API code samples and model rosters, where the API needs them.
- `model-tiers.md` and the plan template carry Sonnet 5.5's system-card numbers for both junior tiers: SWE-Bench Pro 81.3% against Sonnet 5's 63.2% and Opus 5.5's 89.9%, all from one table at `max`. Sonnet 5's price is corrected to $2 / $10, since the planned rise to $3 / $15 was cancelled; Sonnet 5.5 costs the same. The per-step cost column is repriced at today's Sonnet 5.5 and Opus 5.5 prices on the measured tokens (junior $0.68, junior-high $1.26, senior $2.94), so the senior premium that `ac:plan`, `ac:execute` and `ac:plan-reviewer` cite drops from 5.9x junior to about 4.3x. The system card's per-effort FrontierCode curve is recorded next to the junior effort choice.
- Every place that said Claude Code gives "every Sonnet" the classic system prompt now says Sonnet 5 and earlier. Sonnet 5.5 gets the lean prompt with no bundle sections, the same text as Opus 5.5, read off a 2.1.284 session's `prompt_snapshot`; the six classic-only rules no longer reach a Sonnet main thread.

## [0.25.1] - 2026-09-24

Stops the announce guard from blocking a turn whose next step belongs to the user. Its regexes now only nominate an ending; a Sonnet judge that reads your last request decides.

### Changed

- `stop-guard-announce.sh` asks a judge before it continues a turn. Over its first day live it blocked 18 stops and about 10 of them were handoffs the regexes cannot tell from an announcement: "order the parts, build it, tell me the result", "run `/ac:install --dry-run` yourself", a peer session's next step, "bekliyorum" meaning "I expect". A regex match now goes to an isolated `claude -p` on Sonnet (`hooks/lib/announce-judge.md`) that reads the ending together with the user's last request (a slash command counts as its name and arguments; a long request is sent as its head and tail), and only a parsed `"ok": false` continues the turn. A session pointed at another endpoint through `ANTHROPIC_BASE_URL` skips the judge, since `sonnet` would resolve to that provider's model. On 44 unseen regex-positive stops that cut wrong blocks from 24 to 5 and missed 3 of 20. Haiku was measured and rejected: it flipped 8 of 107 decisions between identical runs and repeated the regexes' handoff mistakes. An offer of extra work the request did not ask for is no longer blocked. A missing `claude` or `perl`, a 20 second timeout (`AC_ANNOUNCE_JUDGE_TIMEOUT`), an error or an unparsable verdict ends the turn normally; `AC_ANNOUNCE_JUDGE_MODEL` overrides the model.
- The announce guard continues a turn through `additionalContext` rather than `decision: "block"`, so the transcript shows hook feedback instead of a "Stop hook error", with the same loop protections. It continues at most once per stall and 3 times per prompt (was 2 and 4), and its instruction tells the model to end with one line, without repeating the report, when the next step belongs to the user.
- A `type: "prompt"` Stop hook was the obvious alternative and was rejected on 2.1.281 evidence: its evaluator receives the whole conversation, trimmed only above half the model's context window, under a system prompt that answers `ok: false` on insufficient evidence, on every stop of every session including `claude -p`.

### Fixed

- `hooks/lib/wake-count.jq` strict mode counts a shell that runs under `timeout N` (N above 0, optional `-k`, `-s`, `--foreground` and leading `VAR=` assignments) as finite, whatever it wraps, provided N is at most one hour and no `;`, `&`, `|` or newline sits outside quotes, so `timeout 86400 npm run dev` still does not switch a run guard off. An `/ac:execute` run was blocked twice on 2026-09-23 while `timeout 110 zsh /tmp/wait-step.sh` waited in the background, and the model then waited in the foreground. The run guards' block text now says a self-started wait is seen only under `timeout N`. A `Monitor` running an opaque script without `timeout` still does not count, because the payload carries no Monitor timeout.

## [0.25.0] - 2026-09-23

Ends the foreground polling that the Stop guards were causing. Over the week to 2026-09-23 every `stop-guard.sh` block in an `/ac:execute` run landed on a "waiting for workers" message while the workers ran in the background, and the model answered each block by polling evidence files with `until ...; do sleep 15; done` loops, often to the 900s Bash timeout: 19 loops and about 138 minutes straight after a block, and 60 loops and about 325 minutes after a task-notification with other workers still running. Claude Code 2.1.280 sends `background_tasks` in the Stop payload for exactly this case, and neither run guard read it. It also brings `/ac:init-project` up to the 2.1.280 setup model: one approved proposal, permission rules, a format hook, an `AGENTS.md` import and a review of the drafts.

### Added

- `hooks/lib/wake-count.jq`, shared by the three Stop guards: counts the background work and crons that will wake the session. `teammate`, `dream`, `auto-mode scan` and a websocket monitor never count. In `strict` mode, used by the run guards, only an allowlist counts: subagent, workflow, MCP task, cloud session, and a shell whose command is on a positive list of finite jobs (a test, build, analyze, lint or install run, `gh run watch`) and carries no `until` or `while` loop, no recognised log follow and no recognised long-lived process. An unknown task type and a recurring cron do not count, so an unrecognised command errs toward one extra block rather than a run left unguarded. In `loose` mode, used by the announce guard, a wait loop or log follow counts and only a recognised long-lived process with neither is left out. Known limits, stated in the file: the payload carries no `persistent` flag for a `Monitor`, and the binary clips `command` at 1000 characters.

### Changed

- `stop-guard.sh` and `stop-guard-auto.sh` let the turn end while counted work is in flight, without spending block budget; the guard re-arms once the work lands. Both block reasons say no worker is running, so a sleep or polling loop is the wrong move; `stop-guard.sh` adds that a finished worker's notification may still be queued behind the next tool call.
- `stop-guard-announce.sh` uses the same count, so a background dev server no longer switches it off for the session, and a `Monitor` tailing a log still counts. It drops balanced double-quoted and curly-quoted spans before matching, so a quoted trigger word is a mention rather than an offer.
- `ac:execute`, `ac:plan` and `ac:auto` list "a one-line wait status while background workers you spawned still run" as a legitimate turn ending in their standing rules, and say how to wait: end the turn, let each task-notification start the next one, never a `sleep` loop or repeated reads of evidence files.
- The global CLAUDE.md section counts four turn endings, the fourth a wait on background work that will notify you, and names holding the turn open with a polling loop as a stall.
- `/ac:init-project` follows the Claude Code 2.1.280 setup model. It shows everything it would write as one proposal and takes one approval before any file or settings write, the shape of the built-in `/init` under `CLAUDE_CODE_NEW_INIT=1`, in place of a question per surface. A new settings step writes `permissions.deny` rules for the secret-shaped files it found (team-shared, with gitignore negation for templates such as `.env.example`) and `permissions.allow` rules for the project's own non-destructive commands (local), and never `defaultMode`. The hook can be a formatter, a linter, or both in one script, since matching hooks run in parallel. One `ac:oracle` pass reviews the drafts against the project before they are written (`--no-oracle` skips it), told which model and prompt shape the readers run. Nothing, including the `CLAUDE.local.md` line in `.gitignore`, is written before the approval. A root `AGENTS.md` is imported with `@AGENTS.md` rather than restated, because Claude Code reads it on its own only when no `CLAUDE.md` exists and never in a session without feature-flag fetching; `.devin/rules/`, `.windsurf/rules/` and `.claude/skills/` join the discovery inventory; a multi-step procedure becomes a reported skill candidate instead of CLAUDE.md prose; and the closing step points at the `/doctor` CLAUDE.md trim check.
- `hook-wiring.md` covers the format-on-edit variant and the one-script rule for a formatter plus a linter.

### Fixed

- Stale line anchors into the Stop guards in `ac:auto`, `criteria-schema.md` and `plan-check.ts`, and into `ac:claude-md-rules-creator` in `/ac:init-project`.
- Path-scoped rules written by `ac:claude-md-rules-creator` and `/ac:init-project` loaded at every launch. The rule template put its attribution comment above the `---` frontmatter, and Claude Code parses frontmatter only at byte 0, so `paths:` was read as body text; verified on 2.1.280 with two otherwise identical rules. The template, the SKILL.md example and the pre-flight checklist now put the comment after the frontmatter, `anti-patterns.md` and the loader troubleshooting name the failure, and `/ac:init-project` flags an existing rule with content above its frontmatter and offers the one-line repair under every mode. A scan on 2026-09-23 found the shape in 27 of 123 rule files across six local projects.
- `ac:explore` could change the repository it was searching. In a live `/ac:init-project` run on 2026-09-23 a Haiku discovery agent ran `prettier --write src/api/users.js --check` and rewrote two tracked files, and two agents opened `.env` although the brief said "path only". `pretooluse-explore-budget.sh` now denies, inside `ac:explore` only, a `Read` or `Grep` of a secret-shaped file (templates such as `.env.example` stay readable) and any shell command that names one outside an existence check, plus the common write forms: a formatter or fixer in write mode, a package install, a destructive git command (including `git -C`), `rm`/`mv`/`cp`-style changes, `sed -i`, `tee` and redirects into files. Each check is anchored at the command word of each simple command, so a search that only mentions a tool is not denied, and a denied call does not count against the budget; the body and the init-project briefs say the same, with `--version` as the most a tool is run.
- `pretooluse-explore-budget.sh` kept its per-spawn call counters in the target project's `.ac/state/agent-budget/`, which left an untracked, unignored `.ac/` directory in every repository an `ac:explore` ran in, including ones that never used ac and a `/ac:init-project --dry-run` that writes nothing. The counters now live under `${TMPDIR:-/tmp}/ac-agent-budget/`, keyed by agent id.
- `/ac:init-project` no longer calls anthropics/claude-code#82482 open: it was closed as stale on 2026-09-22, not fixed, and path-scoped rules still load on the `Read` tool only, which the 2.1.280 binary confirms.

## [0.24.0] - 2026-09-23

Retargets the plugin at Claude Opus 5.5 on Claude Code 2.1.280. Three facts drove it. `model: opus` now resolves to Opus 5.5, whose effort labels do not port from Opus 5 (its `medium` matches Opus 5's `high`) and which receives none of the Opus 5 prompt bundle, so the host no longer damps delegation or carries `# Delivering work`. The global CLAUDE.md reached the model unsoftened, and a saved `CLAUDE_AFK_TIMEOUT_MS` was auto-submitting questions despite `askUserQuestionTimeout: "never"`. And an audit of every "devam et" nudge since 2026-08-01 found about 190 needless turn endings against 6 real blockers, most of them outside `/ac:execute` and `/ac:auto`, where the marker guards never armed.

### Added

- `stop-guard-announce.sh`, a Stop hook for every interactive main-thread session. It blocks a turn that ends on an announced step with no tool call, an offer to continue, or a question asked in prose, and names the three legitimate endings instead. It reads only the last paragraph of `last_assistant_message`, drops fenced and inline code, lets credential and physical handoffs through, allows the stop while a background task or cron will wake the session, skips `claude -p`, and stops after 2 blocks per stall and 4 per prompt. `AC_ANNOUNCE_GUARD_MAX_BLOCKS=0` turns it off. Replayed against the 224 audited stops it catches 157.
- `prompt-writer/references/opus-5-5-tuning.md`: the Opus 5.5 deltas over Opus 5 (effort default `medium`, thinking that cannot be disabled, forced `tool_choice` rejected, 128k `max_tokens`, thinking blocks bound to an unchanged prefix, unattended early stops, elapsed-time signals, pasted content, `reasoning_extraction` refusals) and what Claude Code 2.1.280 gives 5.5.
- `claude-code-builtin-prompts.md` in both `ac:prompt-writer` and `ac:claude-md-rules-creator`: the verbatim 2.1.280 system prompt text per shape and model, the per-model bundle sections, the CLAUDE.md wrapper as the model sees it, the subagent defaults, and the patterns worth copying. Both skills check a new line against it before writing.
- `/ac:install` writes `askUserQuestionTimeout` and `dialogExpiry` as `"never"`, `CLAUDE_CODE_RETRY_WATCHDOG=1`, `CLAUDE_CODE_THRIFTY_SONIC=0` and `CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS=1`.

### Changed

- `ac:oracle` is a review-first agent with a short advice mode. It quotes the load-bearing claims, tests each against the primary source, reviews by artifact type, classifies candidates as CONFIRMED, PLAUSIBLE or DISMISSED, and reports Coverage, Premises, Findings with a scenario and a fix, Bottom line and Confidence. `/ac:plan` and `/ac:execute` route its REFUTED premises and PLAUSIBLE findings.
- The generated global CLAUDE.md is rebased on the Opus 5.5 lean prompt: lines the host already carries are cut, `Decisions` sends every blocking choice through `AskUserQuestion`, `Run to completion` names the measured stall shapes, an outward action the request names is authorized, a multi-file or hard-to-reverse change goes to `ac:oracle` before it is reported done, and work past a couple of steps starts from a numbered list the user can see.
- Every skill, command, agent and MCP tool description follows Claude Code's own style, and the creator skills teach it: an imperative verb, one "Use when" sentence, one boundary, no mechanics. Description and tool text drops by about 4,200 characters, about 2,700 of it on every main-thread turn. The proxy now owns the five remote tool texts, which also fixes two references to tools it never exposes.
- Agent effort retuned for Opus 5.5: `ac:oracle` and `ac:plan-code-review` `high`, `ac:plan-worker-senior` and `ac:plan-reviewer` `medium`; `ac:plan`, `ac:execute` and `ac:auto` run at `high`, `/ac:install` and `/ac:init-project` at `medium`. `/ac:install` no longer writes a top-level `effortLevel`, which newer models ignore.
- `ac:explore` and `ac:librarian` set `omitClaudeMd: true`, honoured on plugin agents since 2.1.271; librarian carries the research rules it used to inherit.

### Fixed

- `/ac:install` wrote `API_TIMEOUT_MS=30000` and `MCP_TOOL_TIMEOUT=60000`, and offered `CLAUDE_AFK_TIMEOUT_MS`, which turns question auto-submit on whatever `askUserQuestionTimeout` says. A value-matched migration rewrites or removes what an earlier install wrote. The OTEL telemetry option is gone; the installer writes no telemetry key.
- `search-docs` now tells the model to retry with the next `resolve-library` match when a library is reported not found. The remote catalog ranks unsynced local entries such as `/lib/laravel` first, and those have failed on every call since at least August; the server-side fix belongs to the remote.
- The `/ac:execute` and `/ac:auto` markers carried a model-written session id and a local time with a `Z`, which left about half of them unarmed. The skills now write `${CLAUDE_SESSION_ID}` and `date -u`, and both guards tolerate the old skew.

## [0.23.0] - 2026-09-04

One real `/ac:plan` run produced a plan that `/ac:execute` could not parse, and lost its own `Lock all?` gate on the way. Both come back to the same thing: a step of a procedure that lives only in prose holds only as long as the model's attention does, and this run was 457K tokens deep with its checkpointing already skipped. So both fixes moved into the deterministic layer. The step shape moved from `plan-template.md`, which the planner never opened, into the scaffold the planner is already editing, with a validator behind it; the Stage 4 answer became a required argument of the command Stage 5 opens with.

### Added

- `ac plan-check <slug|path>` validates a plan file's machine-readable shape and exits 1 on any error: a checkbox count that disagrees with the `Steps` frontmatter, a `Type` outside `code`/`infra`/`verification`, a worker step with no `Tier`, a verification step with no `Commands` or `Evidence`, a missing `Auto mode` line, a scaffold placeholder left in place. It prints the step and tick counts on every exit, including a clean one, because Phase 1g is told to hold them. The error set is exactly what a downstream consumer parses; a field with only a human reader warns instead, since a gate that fires on four correctly written steps teaches its user to skim it. Exit 2 is reserved for a plan file that is not there, which is a different problem with a different fix. `/ac:plan` runs it at Stage 5 before the reviewer spawns and again after the reviewer's last edit, and `/ac:execute` Phase 1g runs it in place of its hand-rolled checkbox grep.
- `ac plan-scaffold` writes a worked step stub under `## Steps` instead of a `<fill>` marker, carrying the `- [ ] **Step N**:` line, the three `Type` values with what each one routes to, and every field the checker requires.
- `ac plan-scaffold --auto-mode <true|false>`, required with no default, recorded in the plan frontmatter as `**Auto mode**:`. Stage 5's first action is this call, so a run that skipped Stage 4 has no value to pass and finds that out immediately; Stage 6a reads the field rather than an in-context variable, so the decision survives the compaction that lost it.

### Fixed

- `/ac:plan` Stage 4's `Lock all?` gate has a forcing function instead of a prose instruction. The gate was skipped once and `AUTO_MODE` was never set for the rest of the run. The obvious explanation, that the preceding render was too long, is wrong and is recorded here so nobody re-derives it: the render was 908 characters, the two Stage 3 renders that carried their questions fine in the same run were 360 and 395, and the planner's own reasoning before the render already said it was moving on to write the plan. The synthesis is still split, with the full text going to `interview-log.md` and a roughly 2 KB chat form carrying only what the user can still change, but that is the cost rule the skill already argued and not a fix.
- `/ac:execute` Phase 1g repairs a plan whose steps are all present but unticked, instead of refusing it. Measured on the plan that prompted this: the repair took a user gate and 18 separate `Edit` calls before the first worker spawned. A plan whose steps are genuinely absent is now reported as truncated and still stops, because the two look identical from the checkbox count alone and the old message steered toward inventing checkboxes for steps nobody wrote.
- An unrecognised `Type` routes on the step's fields rather than blocking. A step carrying a `Tier` is a worker step, since `Tier` is meaningful on nothing else, and a step carrying `Commands` and `Evidence` without one is a verification step; `implementation` is the value this actually produces and it maps to `code`. A worker step missing its `Tier` stays a plan-spec BLOCKER and now explicitly outranks the field-routing rule, because a step reporting both would otherwise be read as a verification step, have its `Commands` run and its box ticked, and never have its code written.
- `plan-check` requires the space after the checkbox bracket that `stop-guard.sh` greps for. Without it the gate would bless a plan whose progress signal the `Stop` guard cannot see, which is worse than having no gate.
- `plan-template.md` listed three worker tiers where four exist, two lines above a rule that routes to the fourth.

## [0.22.0] - 2026-09-04

The generated CLAUDE.md gains a conditional section routing long-running watches to `Monitor`. The section is three sentences because the `Monitor` tool's own description is long, good, and unreachable at the moment the decision is made: the tool sets `shouldDefer: true` and the deferred-tools reminder carries bare names with no search hint, so the description arrives only once the model has already decided to reach for the tool.

### Added

- `## Watching something over time` in the generated global CLAUDE.md, emitted only when the operator has taken the Group D scheduling trim. It carries what arrives before `ToolSearch` and nothing else: that watching is the shape of the work, that there is no cron route, and the one routing decision taken while `Monitor` is still just a name. That decision only goes one way, because routing toward `Monitor` loads its description while routing away to `Bash` with `run_in_background` is the branch where the description never loads.
- `references/monitoring.md`, the depth behind that section: why cron is absent rather than denied, the two worked `Monitor` shapes with every schema-required field present, and the two gates that change what the section means (the `Monitor` feature flag, which defaults off, and the `backgroundTasksDisabled` branch in the tool's own description).
- `/ac:install` Phase 0b detects the trim from `~/.claude/settings.json` rather than asking, testing one key from each of the three claims the section makes. It reads user scope only, because the file being written loads in every project, and it fails closed: a false sentence in a global CLAUDE.md costs more than a missing section.
- Phase 4 gains a step that closes an ordering seam. Group D is answered after Phase 3 has written the CLAUDE.md, so an operator taking the trim in the same run would otherwise get no section; the step re-evaluates the conditional and re-merges through the existing fence markers instead of asking for a second run.

### Fixed

- Two mechanism errors caught in review before they shipped further than one file. `permissions.deny` strips a tool's schema, so a denied cron tool is absent rather than present-and-refused and no turn is spent reaching for it; the draft had borrowed the "costs a turn" clause that `Plan or work directly` uses correctly for `Agent(Explore)`, a rule on a tool that is still present. And a non-persistent `Monitor` is not armed forever: `timeout_ms` defaults to 300000 and caps at 3600000.

## [0.21.0] - 2026-09-04

Two findings drove this release, both measured against the shipped 2.1.260 binary rather than inferred. The lean system prompt shape that Opus 5 receives builds no response-length guidance at all: `# Tone and style` is produced by the classic branch only, and the communication section, present in both shapes, branches internally on a capability Opus 5 does not carry and collapses to one sentence about matching surrounding code. So the plugin now ships an output style and the generated CLAUDE.md carries a one-line floor beneath it. Separately, the skill and agent listings were spending more per-turn context than they earned, and an overflowing listing drops whole entries silently, so every description in the plugin was rewritten as a retrieval surface rather than a summary of its own body.

### Added

- An output style at `plugins/ac/output-styles/concise.md`, selectable as `ac:concise`. It leads with the result, holds a simple answer to one to three sentences, replaces a describing sentence with the artifact that settles the point, and carves out error output, failing tests, security warnings and destructive-action confirmations so brevity never costs correctness. It sets no `force-for-plugin`, so nothing applies it until the operator asks for it. `/ac:install` gains a Group E gate that writes the key, and Phase 5 tells the operator to confirm the result in `/config`: a style value that does not resolve returns null with no diagnostic anywhere in the binary and reads exactly like an unset key. Measured on 2.1.260, a plugin style is addressed as `<plugin>:<style name>`, so `ac:concise` resolves while bare `concise`, `concise@ac` and `ac@ac:concise` all silently do not.

### Changed

- The generated CLAUDE.md asks for two languages instead of one. The conversation language and the artifact language (code, identifiers, comments, doc blocks, commit messages, documents) are independent, which is the Turkish-conversation-with-English-artifacts case the old hardcoded English could not express. Both are collected in a new Phase 0d, before Phases 1 and 2 need them rather than in Phase 3 where they would have arrived too late for the two generated skills. The organisation-override sentence and the language-split bullet are each emitted only when their condition holds, so a matching pair does not ship a bullet explaining a distinction that does not exist.
- The dash rule is scoped rather than absolute. It holds in a finished artifact, meaning a code comment or doc block, a commit message, a PR description, a document, an email, a message to a person, and is free in the conversation and in our own working files. Two clauses keep the carve-out from leaking: the rule follows the content rather than the channel, so a commit message drafted inside a chat reply still takes the hyphen, and anything the model cannot confidently place counts as an artifact. `references/language-style-template.md` is rescoped to match, because leaving it absolute would ship two rules that contradict each other.
- Two `Core principles` bullets now cover answer shape and written-artifact length. On 2.1.260 an Opus 5 session with no output style selected receives no response-length guidance from any built-in block at all, which is wider than the earlier `# Tone and style` finding recorded. That block is built by the classic branch only, and its current four bullets no longer contain the "fewer than 4 lines" and "minimize output tokens" wording an audit would grep for. The communication section is present in both prompt shapes but branches internally on a capability Opus 5's roster does not carry, collapsing to one sentence about matching the surrounding code's style.
- `references/coding-style-template.md` and `references/language-style-template.md` carry the depth behind the two new bullets: doc-block content in the first, document and commit and PR length in the second. The one-line rule stays in the file that always arrives and the explanation stays in the skill that arrives on trigger.
- Every skill, agent and command description in the plugin is now a retrieval surface rather than a summary of its own body. Ten agent descriptions, eight skill descriptions and `/ac:commit`'s were rewritten to carry the trigger and the routing boundary and nothing else, because the listing is loaded on every main-thread turn under a budget of 1% of the context window and an overflow drops entries silently. The facts that left the frontmatter did not leave the plugin: tier routing lives in `skills/plan/references/model-tiers.md` and the `/ac:execute` routing table, the commit split thresholds in `ac:git-master`, and each worker's scope boundary in its own body. `/ac:install` Phase 5 now reports what the operator's listing costs and names `skillListingBudgetFraction` as their lever, and writes no setting for it.
- Every frontmatter `description` and `when_to_use` that needed it is now quoted. A value carrying `": "` or opening with a backtick is not valid YAML; Claude Code's own parser tolerates both, but the documented failure mode for malformed frontmatter is loading the body with empty metadata, which is silent.

### Fixed

- `skills/claude-md-rules-creator/references/layered-context.md` no longer tells an author that "be concise" is already in effect and safe to cut. Five places said so, across the reference and the skill body: the built-in defaults list, the do-not-restate paragraph, the conflict-precedence table, the quick cheat sheet, and stage 9 of the skill itself. All five describe the classic prompt shape and are false on the models this plugin targets, and that reference is exactly what would talk a future maintainer out of the rule above. The cheat sheet carried three further entries with the same defect, so each of the four now reads `[classic only]`.

### Removed

- `plugins/ac/bin/ac`, a five-line bash wrapper that exec'd `node ../cli/ac.js`. Nothing called it: `.mcp.json` invokes the bundle directly, `plugin.json` has no `bin` key, and the plugin manifest schema has no `bin` property for one to hang off. It was also redundant, since the build gives the bundle a `#!/usr/bin/env node` shebang and mode 0755, so `./plugins/ac/cli/ac.js` already runs on its own. Shipped 2026-05-13 and untouched since.

## [0.20.0] - 2026-09-04

`/ac:install` now generates the whole global CLAUDE.md rather than one section of it. The prompt for this was finding that the section template's entire design argument was pinned to a system prompt shape the current Opus models no longer receive. The release also runs `/ac:init-project` against this repository and rewrites every outward-facing surface against measured evidence.

### Changed

- The `ac:delegation` fence covers the whole generated `~/.claude/CLAUDE.md`: role, core principles, identity and coding anti-patterns as well as the working discipline. Those four used to be left to the operator, which meant a new machine never got them. Phase 3's interview grows to four rounds to fill them, and two sections are optional: extra anti-patterns, and a fallback for pages a WAF blocks.
- The section template is rewritten against the system prompt that actually renders. Claude Code assembles the main-thread prompt in a lean shape or a classic one and picks per model, from a capability roster that on 2.1.259 names five models for lean. The lean shape does not build `# Doing tasks` at all, so the OWASP bullet and the dev-server bullet the template defended as conditional duplicates are simply absent, and six further rules go with them. The maintainer notes now argue against the lean shape, carry a four-part keep test in place of the old omit-what-the-built-in-carries rule, and cite the shipped string plus a grep recipe rather than a minified symbol that will not survive a release.
- Every maintainer note is an HTML comment. The memory loader strips those before injecting a CLAUDE.md, so they cost nothing; the `[//]: # (...)` form the template used is a Markdown link-reference definition and ships as visible text.
- Three rules the lean shape drops are recovered at one line each: no guessed URLs, prefer an edit to an existing file, and do not refuse a request for being large. Prompt-injection flagging was considered and left out.
- The pair-programming rule stops contradicting the built-in. It said to push back and wait for approval where `# Delivering work` says to state the concern and keep building. It now splits by risk: stop on hard-to-reverse or outward-facing work, elsewhere name the assumption and finish.
- The security rule is a write-time constraint rather than a re-read instruction, because explicit verification instructions are documented to cause over-verification on the current Opus generation at no quality gain.
- `/ac:install` is half the size. A slash command body renders into the user prompt rather than the system prompt, so it competes with the request the operator actually typed; this one had reached 464 lines and 41KB, of which 175 lines were settings key tables. It is now 282 lines, with every key in a new `references/install-settings.md` that loads only when Phase 4 runs and costs nothing under `--skip-settings`. Nothing behavioural moved: the identifiers that appear to vanish are key-equals-value spans collapsed into table columns.

### Fixed

- The CLAUDE.md merge no longer duplicates the headings it now generates. An operator's own role and anti-patterns sections sit outside the fence, where a marker-to-marker replace never touches them, so an upgrade left the file carrying both copies and saying opposite things. The heading-collision report runs in both writing cases, and matches level-one headings as well as level-two, because the block now opens with one.
- A file with one stray fence marker stops the merge instead of appending beside it. Appending left the marker in place, so the next run read a start before an end and swallowed whatever the operator had written between them.
- The generated `my-coding` skill gets the three anti-patterns the style interview keeps missing. One run produced a thirteen-row table with none of them; they are seed rows now, written whatever the interview surfaced. The language template gains the matching rule in reverse: no author or identity section, because that is a one-line rule belonging in the file that arrives every turn.
- `ac:librarian` may not cite a URL it did not retrieve. No subagent receives either prompt shape, so the rule against guessing URLs reached the agent whose whole output is citations through neither.
- Phase 3 backs the global CLAUDE.md up before rewriting it. Phase 4 has always backed up `settings.json`; the phase that overwrites a file someone has been hand-editing for months backed up nothing.
- The apply gate can replace the whole file. When every heading outside the fence is one the block now generates, none of that content is losable, and reporting the collision as homework left the operator a file that said everything twice. The option is dropped when the collision is only partial, because then the out-of-fence content is content the block does not carry.
- Phase 3 no longer interviews for answers the operator's current file already holds. On an upgrade, identity, language, trigger words, tools and stack are all recorded in the copy about to be replaced, and asking again breaks the generated file's own rule against asking what a readable file already answers. It reads that file first and confirms in one round.
- A placeholder can no longer survive into a live CLAUDE.md. One of the eight occurs twice, so a first-occurrence substitution shipped a raw angle bracket, and nothing checked. A grep now runs before the gate, with the literal `<topic>`, `<slug>` and angle-bracketed email as the expected non-matches.
- An operator's existing optional section is carried forward rather than regenerated. Rebuilding `Blocked pages` from three interview answers would have discarded two measured timings and a failure mode from the section already there.
- Pre-filling the Phase 3 placeholders no longer skips the confirmation. A live run filled the name from two different lines of the same source file and shipped `Anilcan` in `Role` beside `Anılcan` in `Identity`; both sections now come from one string, on either branch, and the confirmation round has a stated shape rather than only a requirement to exist.
- Phase 3 drops the ac MCP fallback sentences when the Phase 0 probe failed. Phase 0 has always promised that and no later step performed it, because the template names those tools as static text with no placeholder to leave empty.
- The stray-marker branch names its two remedies again, and the summary stops carrying an MCP URL that the settings reference owns.
- The marketplace manifest declared a `$schema` that 404s. `https://anthropic.com/claude-code/marketplace.schema.json` does not resolve, so the manifest got no editor validation at all; it now points at the SchemaStore URL that `anthropics/claude-code` uses.
- Both manifest descriptions promised bug investigation "with hypothesis discipline". No such surface ships, and the official directory's own review prompt fails a submission whose install description does not match its behaviour. The descriptions now state what is actually there, hooks included. They carry no component counts: a count in a description goes stale silently, which is how the README came to claim nine subagents, then eleven, against an actual ten.
- The README carried five stale facts: a version badge pinned to 0.9.1, "nine subagents" and "11 subagents" against an actual ten, "8 skills" against nine, and a Node floor of 20 against the real 22.13.0. The hooks and the MCP tools were not mentioned at all.
- `.claude/rules/ac-plugin.md` described frontmatter that had drifted. `allowed-tools` and `disable-model-invocation` were missing from the command shape, `name` was listed as universal on skills when `plan` and `execute` omit it, and `user-invocable` was undocumented. `disable-model-invocation` is the costly one: it keeps a command out of the model's own list, so a plan step that says "run `/ac:install`" cannot execute, and nothing recorded that.

### Added

- `## Golden Rules` in the repository's `CLAUDE.md`, carrying the three rules that have to hold unconditionally. The build-artifact rule moved here from `.claude/rules/cli-build.md` because a path-scoped rule loads only when Claude reads a matching file; `Edit` and `Write` do not trigger one, which is exactly the path where hand-editing the bundle silently loses work.
- `.claude/rules/hooks.md`, scoped to `plugins/ac/hooks/**`. Seven shell scripts had no rule coverage: neither the markdown rule nor the CLI rule matches that directory. It records the `#!/bin/sh` plus `set -u` fail-open shape, the payload facts a gate depends on, and what a restart does and does not reload.
- A required seed list in `coding-style-template.md`, so the three anti-patterns the lean system prompt drops reach every generated `my-coding` skill regardless of what the interview surfaced.

## [0.14.2] - 2026-09-04

A pass over the workflow's own instructions, prompted by finding that several of them had been doing nothing for a while. The theme is that a rule which cannot be executed reads exactly like a rule that is being followed.

### Fixed

- The plan and execute skills no longer build a task list. Twenty-six instructions across `ac:plan`, `ac:execute`, `ac:auto` and `/ac:install` called `TaskCreate`, `TaskUpdate` or `TaskList`, and both `<bootstrap>` blocks tried to fetch them through `ToolSearch` along with `AskUserQuestion`, which is not deferred and was already present. None of it ran: `~/.claude/settings.json` can switch the task tools off, and where it does, every `TaskUpdate Stage N to completed` line is dead text. The progress surface is now the two things that already worked, the plan file's `- [ ]` checkboxes and the Phase 2h table, and Phase 1g checks the checkbox count against the plan's own `Steps` rather than assuming it.
- A plan can no longer name a step the executor cannot perform. `disable-model-invocation: true` keeps a command out of the model's own list, so a step saying "run `/ac:init-project`" was unexecutable as written; the plan template now forbids it and `/ac:execute` checks reachability before a wave launches. Both read the component's frontmatter rather than grepping the file, because several skills discuss the flag without setting it.
- `Done when` criteria are audited for whether they can fail at all. `grep -P` on macOS exits 2 with an empty stdout, so a "returns nothing" gate written that way passes on input it should reject; a pipeline ending in `head` can truncate before the value it asserts; and a criterion naming a number can contradict the fixture its own step prescribes. Stage 5 flags these as `criterion-needs-negative-test` and `ac:plan-reviewer` reports them as CRITICAL.
- The advisory agents' shell constraint says what it meant. `ac:librarian` forbade writes in one sentence and prescribed `gh repo clone` in the one before it; both agents now allow exactly the scratch writes they need under `${TMPDIR}`, name them in the report, and produce no side effect anywhere else.
- Slugs stop filling with Turkish filler. The stopword list was missing the common ones and matched literally, so `projesi` was filtered while `projeye` reached a slug; case suffixes are enumerated, duplicate tech tokens are deduplicated, and the topic that exposed this is a worked example.
- Two hook scripts and `ac:auto` no longer tell the model that a task list mirrors the plan file.

### Changed

- The progress-surface rule moved into the global CLAUDE.md section `/ac:install` merges, so it governs ordinary work rather than only a plan run.
- `ac:prompt-writer` gained a pre-flight item: a fenced command in a prompt body is code, and shipping it unrun is shipping untested code. Written after a shipped recipe turned out to be broken two independent ways, both invisible on reading.

## [0.14.1] - 2026-09-04

### Fixed

- The MCP server no longer dies on Node 18 and older Node 20. The shipped bundle is ESM in a file named `ac.js`, and Node only reads such a file as ESM when the nearest `package.json` says so or when its module-syntax detection is on. That detection is unflagged from 20.19.0 and 22.7.0 only: on 18.x it never existed, and on 20.0 to 20.18 and 22.0 to 22.6 it is off, so `node ac.js mcp` raised "Cannot use import statement outside a module" and the server never started. It worked on the author's machine purely because that machine runs 22.17. The build now emits `plugins/ac/cli/package.json` carrying `{"type": "module"}` beside the bundle, which is the explicit form and works on every Node that supports ESM at all. Reproduced and verified locally with `node --no-experimental-detect-module`, which turns a 22.x runtime back into a 20.18 one: the bundle fails without the manifest and starts with it.

## [0.14.0] - 2026-09-03

The three advisory agents rebuilt on measurement rather than on what their bodies claimed. `ac:oracle` now tests the premises a brief rests on before answering it, because both of its call sites hand it conclusions and an advisor that reasons inside a frame it was handed confirms that frame. `ac:explore` and `ac:librarian` were tuned apart rather than together: across 733 runs the same shape of instruction binds on Sonnet and does not bind on Haiku, so one agent got a harness-enforced call budget and the other got literal counts in its prose.

### Added

- A `PreToolUse` hook caps one `ac:explore` spawn at 60 tool calls, scoped by the `agent_type` the harness supplies. Two frontmatter mechanisms were tested first and neither works on 2.1.259: `maxTurns: 3` did not bind (61 turns ran), and a `hooks:` block in an agent's own frontmatter never fired, though the pinned reverse-engineered docs describe it as supported. What does work was measured directly: a plugin-level hook receives `agent_type` and `agent_id` inside a subagent and neither on the main thread. The cap is calibrated on the tail, never firing on a median 36.6-call run and cutting the 183-call outlier, and it denies with a next action so a tripped budget still returns partial findings with the unfinished angle named.
- Every research brief now carries a `DEPTH` and a `BUDGET` field. Both agents already defined what quick, medium and thorough mean, and across every shipped brief not one passed a value, so the lever existed on paper only. The instruction version already existed and already failed: the global CLAUDE.md says "say how deep to go" on every main-thread turn and no brief carried a hint. A blank field in a template gets filled; a sentence elsewhere telling you to fill it does not.

### Changed

- `ac:oracle` extracts the three to five claims a recommendation turns on and classifies each CONFIRMED, REFUTED or UNSUPPORTED against a primary source, with UNSUPPORTED as the default and a quote required to move a claim in either direction. That polarity is the design: this agent tagged 108 of 119 consultations high confidence and never once low, so a scheme where CONFIRMED is cheap returns all-CONFIRMED. Both callers now pass the sources it checks against, and a refuted premise gets its own branch at `/ac:plan` Stage 3.5c, above the finding severities, because it means the research under a locked decision does not hold.
- `ac:explore` routes by question instead of ranking tools. It named LSP first and used it zero times in 309 runs; it said "prefer Grep over Bash grep" while shell grep ran 1,512 against the tool's 1,489, and a measured comparison finds shell grep is not the wrong choice for agent search. Tool names are now required verbatim, since this agent emitted two calls to tools that do not exist.
- `ac:librarian` keeps its tool ladder, the only one of the three that matched its measured behaviour, and keeps its self-check language, which Anthropic names Opus 5 rather than Sonnet 5 as the exception for. Its stop conditions became counts: two consecutive queries returning no new URL, and five web searches against 13.3 measured and a documented accuracy plateau between three and five.
- The global CLAUDE.md research section drops `ast-grep` (0 calls across 174 sessions), demotes `LSP` out of first place (8 calls, not zero), and states the research procedure as five ordered steps. The step that was missing is asking whether the project already solves it before going outside for an answer.


## [0.13.1] - 2026-09-03

One fix, found from disk rather than from reading: the plan `Stop` guard was retiring itself at the first parallel wave, which is the first thing that makes a run long enough to need it.

### Fixed

- The plan `Stop` guard retired itself at the first parallel wave. Its no-progress test compared the plan's unchecked-checkbox count between blocks, and a wave verifies its steps together at the barrier, so from the first spawn until that barrier the count is pinned by design while several workers are mid-flight. Caught from disk after a real run: the counter read `{"blocks":1,"unchecked":9,"spent":true}` with a budget of 10, meaning it latched on the no-progress branch after a single block at wave 1 of 4 and was inert for the remaining three waves and the whole review phase. The progress signal is now tool activity rather than checkbox movement, which is what the first-party `/goal` loop uses for its own stall detector: the counter stores the transcript's byte size at each block and the next block scans only the bytes added since, costing about 10ms on a 14MB transcript. A payload with no `transcript_path` cannot fire the test at all, deliberately, because an unreadable transcript is not evidence of a stall and the block budget still bounds the run.


## [0.13.0] - 2026-09-03

Adds `/ac:auto`. The plugin could already plan and execute; what it could not do is be left alone, because nothing decided when a run was finished except the model doing the work.

The design came out of finding that Claude Code already ships a first-party answer, `/goal`, whose evaluator judges a condition after every turn. That is not wired in, because `ProposeGoal` is the tool that would let a plugin arm one and it is not exposed at runtime, verified by listing a clean session's tools on 2.1.259. So this ships its own Stop hook and pairs it with the one that already existed, which turns out to be the stronger arrangement: one guard reads plan checkboxes off disk and cannot be talked out of them, the other asks only whether a verdict file exists and never reads whether the work succeeded. Neither is the actor. The literature on autonomous loops is unanimous that an actor authoring its own check produces work that passes with the defects still in it, and every mechanism surveyed still bottoms out in a human-authored check or an iteration cap.

The refusals are the interesting part. It takes no request whose criteria cannot be listed before work starts, because criteria written afterwards are written knowing what got built. It auto-answers no BLOCKER. It never pushes. And the gate holds no tool that can change what it judges.


### Added

- `/ac:auto`, an autonomous mode for the ac plugin that runs a request to completion with a verdict delivered by a read-only gate. The orchestrator (`ac:auto` skill) freezes criteria to `.ac/auto/<slug>/criteria.md` under a sha256 digest before handing work to `ac:plan --auto`, which chains `ac:execute` itself rather than invoking it separately. The gate (`ac:auto-verifier`) runs in a separate subagent with a tool allowlist carrying `Read, Grep, Glob, Bash` and no `Edit`, `Write`, or `Agent`, so it holds no tool that can change what it judges. Two independent `Stop` hooks fire on every turn end and their predicates are deliberately disjoint: `plugins/ac/hooks/stop-guard.sh` asks whether the plan is finished, read from the plan file's step checkboxes on disk, and `plugins/ac/hooks/stop-guard-auto.sh` asks only whether `.ac/auto/<slug>/verdict.md` exists, never reading whether any criterion is met. A block from either beats an allow from the other, and when both block the model receives both reasons. `turn_budget` (default 40) and `failure_budget` (default 0.2, a fraction of total plan steps) both live in the run's `criteria.md`, not in the environment: the run continues while `failed_steps / total_steps` stays within the budget and hard-stops once it exceeds it, so on a 15-step plan three failures (3/15 = 0.20) continue and a fourth (4/15 = 0.27) stops the run. v1 accepts only requests whose success and failure criteria are enumerable before work starts; open-ended audits and multi-phase exploration are refused at Phase 0. The run never pushes: `/ac:execute` Phase 4 now passes `--no-push` to `/ac:commit` whenever `.ac/state/active-auto.json` exists, since an unattended run has nobody present to approve an outward-facing action and `/ac:commit`'s branch guard only asks before pushing on `main` or `master` in the first place. While a run is live, a new `PreToolUse` hook on the `Bash` matcher denies twelve irreversible verbs, among them `git push`, `git reset --hard`, `git clean` and `rm -rf`, and it does not exempt the orchestrator. It is inert whenever no auto marker this session owns is present, so an ordinary session is unaffected. It is a speed bump rather than a boundary and its header says so: quoting defeats it, and everything it denies lands on files a wave checkpoint commit already captured. A BLOCKER is never auto-answered: every interview gate in `ac:plan` Stage 3 and every BLOCKER in either chained skill reaches the user exactly as it would in a supervised run, and `overrides[].accepted_by` is never written by the model.

## [0.12.0] - 2026-09-03

Rebuilds `/ac:plan` and `/ac:execute` around the wave. The old pipeline was designed step by step and priced nowhere, so this release starts from measurement instead: one real end-to-end run at 389 turns and 415k average resident context, 367 worker runs behind the tier table, 88 reviewer runs behind the decision to drop the review loop, and 1,914 plan steps behind the field set.

The measuring found four rules that had never once executed and a fifth that contradicted itself, which is the part worth keeping in mind when reading the entries below. A review loop with a 94% reject rate was not catching bad plans, it was told to report everything and then blocked on the total. An explore floor of four spawned nothing. A re-read layer read nothing. Two escalation rules had no qualifying input in the whole corpus. None of that is visible from the prompt text; it is only visible from the transcripts, which is why `run-stats` and `plan-stats` ship in the same release as the redesign they were built to check.


### Changed

- `/ac:plan` and `/ac:execute` are rebuilt around the wave rather than the step, after measuring one real end-to-end run at 389 turns, 161.7M cache-read tokens and 415k average resident context. The orchestrator now takes one diff, one typecheck, one build, one test run and one commit per wave, issued as a single message. Per-step scoped tests are gone: the wave suite is a strict superset, and the same tests were running scoped per step, again at the barrier, and a third time in Phase 3. The QA scenario and the plan checkbox stay per-step, because the first is the only proof anything ran and the second is what the `Stop` guard reads as its progress signal.
- Layer B reviews the wave diff hunk by hunk instead of re-reading every changed file, opening a full file only on four named triggers. The diff is the stronger instrument against a worker that overstates what it did, because it is the delta against the claim rather than an end state you are asked to compare from memory. Two detectors cover what a diff cannot see: `LSP findReferences` on each new export and one repo-wide grep per new function name, since duplication lives in files nobody was going to open.
- Failure attribution moves from the per-step test to matching diff hunks against the workers' `### Changes Made` claims, by file first. Concurrent workers on a shared file report mutually inconsistent line ranges, so file ownership from the plan is the only deterministic key. An unclaimed hunk also catches a worker writing another step's file, which the file-scope hook permits because it gates on the wave's union.
- Workers no longer open the plan file. The briefing carries the step's pattern references and Reuse Map entries, the full codebase conventions, the Work Objectives invariants and the plan-wide `Must NOT Have` guardrails inline, which is roughly 8k tokens of subagent input per worker that stops being spent re-reading a file the briefing already quotes. Descriptions must now stand alone: 454 of 1,914 in the corpus name a sibling step by number, and a forward pointer has no source to fall back on.
- Plan review is one advisory pass with no verdict and no loop. Measured across 26 plans and 88 reviewer runs it returned 82 REJECT against 5 OKAY, with 69% of plans hitting the 3-pass cap and 27% exceeding it, so about 80% left the loop by hitting the cap and having the operator pick `Proceed anyway`. The 94% reject rate was a self-contradiction rather than a quality signal: the agent was told to report everything and let a downstream pass filter, while its own verdict rule blocked on accumulated findings, so the filter never ran.
- Tier routing is priced from 367 real worker runs instead of one. `ac:plan-worker-junior-high` costs 36.1 turns per step against senior's 58.7, reversing a claim the reference had carried from a single plan, and senior is 5.9x junior per step. The criticality rule now fires when a step DECIDES security-relevant behaviour rather than when it touches a surface, tested by a concrete before-and-after, because "touches" put half of every recent plan's steps on senior.

- Every shipped `description` and `when_to_use` is shorter and now states where the component stops rather than listing the phrasings that should fire it. Eleven agents, eight skills and `/ac:commit` were rewritten. The old shape closed with "Use aggressively; undertriggering is the failure mode", which named a dozen occasions to fire and not one occasion to stay out, and it grew every time a new phrasing occurred to the author. Descriptions load into every main-thread turn whether or not anything invokes them, so this is the one surface where length is paid for unconditionally.
- The advice the plugin gives about descriptions now matches the ones it ships. `ac:skill-creator` and `ac:prompt-writer` taught the pushy shape ("Modern Claude undertriggers, so lean toward catching the request") while `ac` itself had moved off it, so a skill written with these tools came out in a style their own author had abandoned. Both now teach capability plus boundary, and the worked examples and pre-flight checklists were rewritten to match.
- The three local MCP tool descriptions (`search-history`, `web-fetch`, and the `web-search` fallback directive) drop their worked examples and their `ToolSearch` instructions for the built-in tools. Same routing rule, fewer tokens on every call.

### Added

- `ac run-stats <session>` prints the cost anatomy of one run from its transcript: turns, output tokens, cache-read, average and peak resident context, compactions, the block-level tool mix, agent spawns by type, and the per-agent-type subagent rollup. It exists so a change to the pipeline is measured rather than argued about.
- `ac plan-stats [--dir]` reports the tier, complexity and codebase-state distributions across a corpus of plan files, which is how a change to the tier rules gets checked against what planners actually write.

- `/ac:install` Phase 4 gains Group D, an opt-in context trim covering unused built-ins, the scheduling stack, the task toolset, rarely-used bundled skills and the auto-mode classifier. Everything is unchecked by default and each option says which capability it removes, because `permissions.deny` strips a tool's schema rather than only blocking the call. No token figures are quoted: a tool that already defers costs its name rather than its schema, so the saving moves with the build and with whether tool search is on, and the section says how to measure it locally instead.

### Removed

- `ac:plan-reviewer-deep` and `ac:plan-code-deep-review` are merged into `ac:plan-reviewer` and `ac:plan-code-review`. The tier split was a fiction: across 139 review runs the standard variants ran twice and the deep ones ran 137 times, so every plan was already getting the deep body. `references/plan-review-core.md` and `references/code-review-core.md` are inlined into their single surviving consumer, since a shared core with one reader is indirection that costs a Read at every spawn.
- The plan's `Complexity` frontmatter field is gone, along with its classification rule. All three consumers went with the redesign: reviewer-tier routing, code-reviewer routing with the oracle default, and the wave-commit gate. Measured across 106 plans it had stopped classifying anything, with 84% landing on one value.
- The per-step `Verify` field is gone; its Nyquist requirement moved onto `Done when`, where at least one criterion must be provable by a single sub-60-second command that the wave barrier actually runs.
- The `review-counters` CLI subcommand is deleted. It had no callers once the review loops went, and its own defaults encoded what was removed: an `--iter-prefix` pointing at a heading nothing writes, and a cap and `MAX_ITER` gate for a loop that no longer exists.

### Fixed

- The three advisory agents, which are 62% of all subagent runs, carried three defects the pipeline redesign never touched. `ac:librarian` and `ac:oracle` still told themselves not to invoke `CallExternalAgent`, a tool removed from the CLI several releases ago. `omitClaudeMd: true` on `ac:explore` and `ac:librarian` did nothing: verified against the shipped 2.1.258 binary, the flag is only ever set on built-in agent definitions and the markdown frontmatter parser never reads it, so both agents were receiving the full CLAUDE.md hierarchy while their own frontmatter said otherwise. And the built-in-web-tools-first fallback rule, with its five failure conditions spelled out in full, appeared three times in one body and twice in another.
- `ac:librarian` and `ac:oracle` named three ac MCP tools in a form the server does not register (`ResolveLibrary` against `resolve-library`), while spelling two others out in full in the same sentences. There is no alias in either direction.
- `/ac:commit`, the most-invoked component on this machine at 822 runs, justified `--skip-preflight` in two places by pointing at a "Final Verification Wave (F1-F4)" in `/ac:execute`. No such phase exists, and none existed before the redesign either.
- The MCP server advertised version `0.9.1` to every client while both manifests read `0.11.0`. The number was typed into three places and bumped in none; it now reads `package.json`, with a test that walks the source for hardcoded version literals so the drift cannot recur.

- Group B in `/ac:install` presented seven options in a single flat `AskUserQuestion` call. The schema caps a question at four options and expects a `questions` array, so the prompt would have failed at the point where the operator opts into permission and telemetry keys. It now asks two questions, permissions and env keys, in one call.
- Group D set five bundled skills to `skillOverrides: "off"` under an option promising "Every one stays reachable by typing /name". Per the shipped 2.1.258 field documentation, `"off"` hides a skill from `/name` as well; only `"user-invocable-only"` keeps it. All seven entries now use `"user-invocable-only"`, and the section records what each of the four enum values hides so the next edit cannot repeat the swap.

Gives the plugin a memory of its own machine. `search-history` searches every Claude Code transcript this computer has ever written, across all projects, and `call-external-agent` leaves in the same release, so the local surface is now the two tools that read this machine's own state rather than one that drives other CLIs.

Most of what this entry records was found by using the tool rather than by testing it. The suites were green while an ordinary two-token query was an FTS5 syntax error, while a Turkish speaker typing ASCII was losing most of their own history, while the archive was quietly indexing its own searches, and while paging the project rollup announced a total that shrank as you read.

### Added

- `search-history`, an MCP tool that searches every Claude Code transcript on the machine, across all projects. One tool rather than a family: the mode, the project path, the date bounds, the role and kind filters, subagent inclusion and paging are all parameters inside it, and it borrows Grep's parameter vocabulary so there is no second vocabulary to learn. Backed by a permanent sqlite + FTS5 archive at `~/.claude/ac/history-index/`, built through Node's builtin `node:sqlite` behind a lazy import so the rest of the suite still runs under bun. Measured over the author's own 2,003 transcripts: 189,644 rows, 320 MB, a cold build of 25 to 50 s, and a warm no-change freshness pass of 0.45 s, which is what makes the per-call auto-sync affordable instead of needing a daemon. Five output modes: `content` for excerpts, `sessions` and `projects` for rollups (`projects` answers "which projects on this machine did I work on X in", which no other mode could without manual deduping), `count` for totals, and `read` to open one conversation. Secrets are redacted at ingest across 12 credential shapes, and `ac history forget` deletes by session, project or date. Turkish matching is diacritic-insensitive in both directions: `unicode61` folds every Turkish letter except `ı` (U+0131), which is a distinct letter rather than a diacritic-bearing `i`, so every query token is additionally expanded over the dotted/dotless axis. Before that expansion `calisiyor` found 138 of the 1,896 hits `çalışıyor` found; the two spellings now return an identical count. The archive also declines to index the search tool's own calls, so searching does not pollute the corpus being searched.
- `ac history index`, `ac history search` and `ac history forget`, the same engine behind a terminal front end for warming, debugging and deletion.

### Removed

- `call-external-agent`, which dispatched a prompt to a local `codex`, `gemini` or `opencode` CLI. The tool and its child-process supervision are gone rather than deprecated, along with `external-agent.ts`, its test file, its shutdown hook and its sentence in the server instructions. The plugin's local surface is now the two tools that read this machine's own state, `web-fetch` and `search-history`, plus the proxied kodizm surface.

## [0.10.1] - 2026-08-04

Repairs nine citations in shipped files that pointed at paths no installed copy of the plugin can reach.

### Fixed

- Both orchestrator bodies, `slug-derivation.md`, and both hooks cited `docs/skills.md:298-300` and `docs/hooks.md:692` for the compaction budget and the additionalContext phrasing rule. Neither file has ever existed in this repository: the anchors were meant for the pinned CLI clone under `references/`, which is gitignored and local, so the citation was dead for every install and not only after a cleanup. They now point at `https://code.claude.com/docs/en/skills.md` and `https://code.claude.com/docs/en/hooks.md`, matching the convention the creator skills already use, and each site states the fact inline so the URL is provenance rather than a dependency. The 5,000-token claim was re-verified against the live page before the swap.
- `global-claude-md-section-template.md` justified keeping its dev-server bullet by citing a line in a local slot map. The maintainer note now states the reason (the built-in's twin sits in a block that renders conditionally on the output style keeping coding instructions) without an anchor only this machine could resolve.

### Removed

- The repository's local `docs/` directory, 14 files of May-era design notes and mitmproxy captures. It was gitignored and untracked, so nothing about this reaches a clone. Eleven of the files had no inbound reference at all; the four that did were consumed only by the two personal CLAUDE files, whose facts are now inlined: the wire-envelope block ordering, the three `system[]` shapes and which scenario lands on each, and the conditional-block warning that a memory file depends on. The ordering is recorded as durable and the tool inventories as indicative, because the captures were three months and eighty-plus CLI versions old and their deferred-tool list no longer matches a real session.

## [0.10.0] - 2026-08-04

Cuts what a plan run costs without cutting a verification layer, after measuring one 14-step complex plan from `/ac:plan` to its final review: 310 minutes, 371M cache-read tokens across 1,570 model turns, and a main-thread context that climbed from 258k to 991k before auto-compaction caught it.

### Changed

- Layer A ran the project's whole test suite once per step. Measured on a 1,507-test Laravel suite that is 25 full runs and 29.8 minutes, at 71.5 s each, while the same step's own test paths finish in 1.3 to 2.0 s. The workers were already doing the right thing (zero full runs, 80 scoped runs across 14 spawns); only the orchestrator was not. Layer A now runs the step's scope, the full suite runs once per wave at the 2f barrier and once at Phase 3a, and the skill says outright not to re-run a check that already passed.
- Neither orchestrator had an output-length target while all four reviewers had one. Opus 5 runs longer by default and effort is not the lever for it, which `prompt-writer/references/opus-5-tuning.md:23` already said. One run wrote 441k output tokens over 364 turns, and every one of them stays in context to be re-read as cache on each later turn. Both skills now carry a per-turn target in their standing-rules block, where a compaction cannot truncate it away, and the four worker bodies carry a token budget of 200 to 600 words by tier.
- The six read-only agents now deny the `Agent` tool. They had it, and they used it: `ac:oracle` spawned an `ac:explore`, `ac:librarian` spawned another `ac:librarian` for 13 minutes, and `ac:plan-code-deep-review` spawned two `general-purpose` agents that ran 5 and 7 minutes inside a 16-minute review. Nobody budgeted any of it, because the docs said it could not happen.
- The code reviewers were told not to report MINOR findings or anything under confidence 50. That is the exact anti-pattern `opus-5-tuning.md:139` warns about, and the run showed its cost: `ac:plan-reviewer-deep` needed three passes, and its third pass found three CRITICALs on the plan's centre of gravity that the first two had every chance to name. Reviewers now report every defect with a severity and a confidence, and the orchestrator ranks and filters at Phase 3c. No verdict rule changed, so opening the reporting channel cannot make BLOCKED more likely.
- `ac:plan-reviewer` gains a `Non-blocking observations` channel, because its verdict rule rejects on any blocking issue and telling it to report everything through one channel would have meant it never returns OKAY. The channel is uncapped, does not affect the verdict, and deliberately carries no `Fingerprint:` line: the orchestrator compares fingerprint sets across passes to detect a stalled review, and a nit reappearing as a new fingerprint would mask the stall the test exists to catch.
- `ac:plan-reviewer-deep` and `ac:plan-code-deep-review` move from effort `high` to `xhigh`. Both are gates whose miss costs a whole execution, `opus-5-tuning.md:38` names `xhigh` the best setting for agentic work, and `model-tiers.md:32` prices the difference at about 19% more output tokens. `ac:plan-worker-senior` stays at `high`, because it runs many times inside a loop whose output the orchestrator verifies four ways.
- Wave spawns are explicit about running in the background. The old wording paired "in ONE message" with "workers run foreground", and a real run read that as permission to serialize: Wave 1 spawned two independent steps five minutes apart while Waves 2, 3 and 5 ran theirs concurrently and finished faster.
- `plan.md` is revised with `Edit` and never through `Bash`. One run rewrote it 34 times with Python heredocs of 7,000 to 11,000 characters, which spends the old text, the new text, and the script wrapper as output tokens, and skips the one guarantee `Edit` gives you while patching a file you are also reading: it fails loudly when its anchor is not unique.
- The plan template gains a single-file chain rule. Three or more consecutive steps writing the same file, each depending on the previous, is one unit somebody split, and the split pays a spawn, a cold re-read, and a full 4-layer verification per link while the dependency order forbids any parallelism in return. On the measured plan that was 72 minutes, 32% of execution, for three senior steps on one class. `ac:plan-reviewer-deep` Dimension 2.6 now flags it, which the file-exclusive check could not, because the plan declared the chain honestly as an ordered track.
- The plan template also requires a real-seam harness step when the plan's core mechanism crosses a network, IO, subprocess, or multi-row data boundary, and Dimension 2.5 checks for one. Four CRITICAL defects survived 14 steps of per-step verification on the measured plan and surfaced only at the final review, and every one needed a real socket or a multi-row seeded fixture to see. The worst would have published "we reached it normally" for every HTTPS check while sending the target zero bytes.
- `model-tiers.md` carries measured per-step cost for each worker tier. The number worth planning around is that `junior-high` cost more per step than `senior` on both turns and cache read, so effort at `high` on Sonnet 5 bought a longer loop rather than a shorter one. The guidance now says to try `junior` with a tighter briefing before reaching for the tier.
- The wave barrier checks `git status` against the modified-files list before committing. Workers prove a test really fails by patching a source file and restoring it, which is a technique worth keeping; what must not survive is the patch, and the file-scope hook cannot catch it because that hook gates `Edit` and `Write` while a mutation arrives through `Bash`.

### Fixed

- "Subagents cannot spawn other subagents" was wrong, and it was asserted as fact in nine places across the plugin, the project CLAUDE.md, and the rules file. Measured on Claude Code 2.1.221 with `USER_TYPE` unset, three agents spawned children and the session metadata records each with `spawnDepth: 2` and a `parentAgentId`. The pinned reverse-engineered source gates this at `constants/tools.ts:41` and no longer describes the shipped binary, which is exactly the caveat the project CLAUDE.md already gives about that reference. What actually prevents an agent from spawning is its own `tools:` allowlist omitting `Agent`, which is why the four plan-workers and all eight `ac:explore` runs spawned nothing.

## [0.9.3] - 2026-08-04

Teaches the CLAUDE.md template what to do when `Grep` and `Glob` are missing from the tool list.

### Changed

- The research routing ladder named `Grep` and `Glob` as though they were always registered, but Claude Code drops both from the default tool set on every non-Windows host: `searchToolsOptIn` defaults to false, and the opt-in is a CLI flag (`--allowedTools Grep,Glob`), not a settings key. Measured on 2.1.221, a session goes from 35 tools to 37 once the flag is passed. So for anyone who never passed it the instruction pointed at nothing, and the visible failure was an agent stopping to ask for the tools instead of searching. The sentence now covers both cases: when the two are absent, reach for `Bash` with `rg` and `find` rather than asking first.

## [0.9.2] - 2026-08-04

Shrinks the global CLAUDE.md section that `/ac:install` merges, and restores the test gate it had lost.

### Changed

- The shipped section is paid on every main-thread turn, because the merged file reaches the model as a `system-reminder` each turn. `## Web research` and `## Research routing` were 39% of it, so the body went from 10,092 to 8,643 characters (-14%). The GitHub command cookbook moved out to the `github-cli` skill, which costs nothing until it is invoked, and the paragraphs that restated `docs/prompts/system.md` were reduced to what they add on top of it.
- Four clauses were kept or restored after review, each recorded in the template's maintainer notes so a later reduction round does not re-cut them: `dev server plus` in the verification line, `or an unrendered application shell` in the fetch-fallback list, `grep the quote it quoted` in report verification, and the rendered-page carve-out on the `gh` line.
- The `gh` routing reads conditionally now. A flat claim that `gh` is authenticated is an environment fact that goes stale silently and then reads as a false instruction.

### Fixed

- An earlier reduction had left the success check naming no gate beyond `LSP` diagnostics, so a repository whose own CLAUDE.md is silent on tests had no layer asking for them at all. The check names test greenness again, and says to speak up when nothing covers the change.

## [0.9.1] - 2026-08-02

Routes GitHub research through `gh` instead of a fetch tool.

### Changed

- The research guidance had four layers (cached docs, live docs, code search, page fetch) and GitHub fell into the last one, so a repository file, an issue thread, or a release note came back as a small model's answer about the page rather than the page itself. `gh` is a better layer for that source: it returns the bytes, it reaches private repositories, and its core API budget is 5,000 calls an hour against `WebSearch`'s shared session budget. The one scarce call is `gh search code` at 30 an hour, so discovery stays on `web-code-search` and `gh` is spent on reading.
- `ac:librarian` gains the same layer in its own body, since a subagent inherits nothing from the main thread. It probes availability once with `command -v gh && gh auth status` and drops to the fetch layers on a miss, saying so in Notes. Its `TYPE B` fan-out no longer sends `WebFetch` at GitHub permalinks.
- The guidance pins `ref` to a commit SHA rather than a branch, because the librarian is already required to cite permalinks with a SHA and that is the only way the lines it cites stay the lines it read.


## [0.9.0] - 2026-08-02

Rebuilds the planning and execution system around a question the previous release could not answer: the two orchestrator bodies had grown to 776 and 673 lines against the project's own 500-line rule, and only 31% of each was landing inside the 5,000-token window a re-attached skill keeps after a compaction. Measured against the closest comparator, oh-my-opencode v4.19.3, which does the same job in a 99-line planning body and a 195-line execution body.

The survey that drove it also settled what to keep. Across eleven comparable systems (spec-kit, Kiro, BMAD, Task Master, Cline, Roo Code, SuperClaude, ruflo, Codex, Cursor, humanlayer), none has a mandatory pre-implementation reviewer with binding reject authority over a plan. That is this plugin's one genuinely differentiating property, and it is lighter than the comparator's five-reviewer gate, so the weight was never in the verification layer.

### Added

- `ac review-counters`, replacing an awk one-liner that was duplicated verbatim in both skill bodies. Prints `ITER PREV GATE NEW` off an append-only log. The `NEW` field counts fingerprints a review pass introduced that the previous pass did not, which is what lets a stall test ask whether a reviewer is converging rather than comparing bare issue counts.
- `ac plan-scaffold`, which writes the plan skeleton with every section heading in template order, so the order cannot drift and a resumed run cannot clobber a filled-in plan.
- A closed-enum `Fingerprint` line in all four reviewer output contracts, with the matching `Fingerprints:` producer in both skill bodies. Free-form phrasing never enters the key, because wording drift would make every pass read as new.
- `ac:plan-worker-junior-high`: Sonnet at high effort, for junior-shaped work at the borderline of coupling or context depth. It is what makes Anthropic's "tuning effort is often a better lever than switching models" actionable, since the routing table previously hard-coded one effort per tier and left the planner no knob but the tier.
- A research verification rule in the global CLAUDE.md template and in the plan skill: a subagent report is a claim, not a finding, and load-bearing claims get checked against the source before they move a decision. Refuted claims are recorded. This release found three of its own reports wrong by applying it.
- A plan-splitting rule in `plan-template.md`, with an explicit statement that the plan file itself carries no size budget. Above 20 steps or 6 waves a plan becomes a sequence, because the binding constraint is review coverage rather than tokens.

### Changed

- `plan/SKILL.md` 776 to 499 lines, `execute/SKILL.md` 673 to 482. Content moved into six references that load on demand; nothing that gates a decision left either body, and `## Standing rules` stays inside the compaction window.
- Both reviewer pairs read one shared reference each instead of carrying their own copy. The duplication was self-admitted ("Identical to `ac:plan-reviewer`", "Stages 1-4 are identical"); the four bodies shed 246 lines between them and identity still selects depth, with no body branching on it.
- The criticality rule closed its predicate. It escalated on "security-critical or correctness-critical" while enumerating only six security surfaces, so the adjective was unbounded and had been lifting two-file edits and markdown restructures to Opus. The list is now declared closed, with a counter-example excluding prompt and documentation authoring.
- The complexity classifier retired `simple` and narrowed `complex`. `simple` was dead by construction, requiring all of five narrow conditions against any of five broad ones, and was never once produced across 13 historical plans. Criticality is now a `complex` predicate, so a two-step auth change no longer gets a single approval-biased reviewer.
- Blocking-issue caps scale with plan size (`3 + steps/10` standard, `5 + 2*steps/10` deep). A fixed cap meant review coverage per step fell as plans grew.
- Review iteration cap 5 to 3, with the stall test firing on a pass that introduces no new fingerprints. No source justifies five; the literature puts most of the gain in the first two passes.
- Both skills drop `effort: max` to `xhigh`. The published Opus 5 curve puts `max` within noise of `xhigh` at higher token cost.

### Fixed

- An empty `Fingerprints:` line made the next pass report zero new findings, firing the stall gate while that pass's findings sat unaddressed. A pass that logged nothing has not said it introduced nothing.
- Fingerprints rendered inside markdown tables carry an escaped pipe and backticks, so the same finding logged from a table and from a bullet were different keys and the new-finding count could never settle.
- `references/` are independent local clones, not git submodules. `CLAUDE.md` had said otherwise, which mattered because it changes what updating one costs.


## [0.8.0] - 2026-08-01

Hardens the plan and execute pipeline against a real failure: mid-run, after a genuine auto-compaction and three further waves of completed work, the orchestrator declared that its memory had filled up and told the user to resume in a new chat. No context-limit event or warning preceded it, and it retracted the reason and kept working as soon as the user pushed back. Transcript forensics also showed the reviewer stall gate never firing across five passes that returned 5, 5, 5, 5, 4 blocking issues, with the rule's full text in context at the time.

The lesson driving this release: a limit written in prose is not a limit. The caps and the terminal branches now live in a hook and in shell commands whose output the model reads.

### Added

- `Stop` hook (`plugins/ac/hooks/stop-guard.sh`) that refuses a turn end while an `/ac:execute` run this session owns is still in flight, returning the outstanding step count and the next unchecked step. Block counter in `.ac/state/stop-guard.json`, incremented by the hook rather than the model, budget 10 with `AC_STOP_GUARD_MAX_BLOCKS` to override. Latches once spent, so it can never strand a user. Shape follows Anthropic's own `plugins/ralph-wiggum/hooks/stop-hook.sh`.
- A `## Standing rules` block at the top of both workflow skill bodies, inside the first 5,000 tokens that survive a compaction (`docs/skills.md:298-300`): turn termination, the context policy, the marker-deletes-before-halt contract, disk-derived loop bounds, and task-list discipline.
- `.ac/plans/<slug>/review-log.md`, an append-only record of every Phase 3 revision pass. The loop reads its own bounds back out of it.
- A "Staying on the task" section in the generated global CLAUDE.md, covering what to do instead of stopping and that a context announcement does not discharge the task.
- `note` field on the active-execution marker: a one-line resume hint the SessionStart hook reads back after a compaction.

### Changed

- Reviewer loop counters are read off disk, not carried in working memory, and the max-iter and stall verdicts arrive as the output of a shell command rather than as inequalities the model evaluates. Both logs are scoped to the current run by a `## Run` header, so a second run on the same slug can no longer count the previous run's passes and skip review entirely.
- Auto mode is set only by the literal `--auto` flag or the Stage 4 pick. An auto-mode intention stated in the topic prose now only decides which option carries `(Recommended)`, so the one gate where the user sees whether the run is autonomous always fires.
- The SessionStart hook names the plan the marker points at instead of the first plan directory with an unchecked step, and reports step counts, the marker note, recent commits, and, after a compaction, what compaction did to the skill bodies.
- All three marker-reading hooks confirm ownership by `session_id` rather than `pid`, and resolve the project tree by probing the payload `cwd` before the stable root, which is what a worktree session needs.
- Task list is one entry per wave plus the phases, slug-prefixed, created after a `TaskList` call.
- Worked examples moved out of the skill bodies into `plan/references/slug-derivation.md` and `execute/references/cross-file-review.md`.

### Fixed

- The executor was told to run `/compact` as its context lever, which the model cannot do: `commands/compact/index.ts:5` marks it `type: 'local'` and `tools/SkillTool/SkillTool.ts:421-427` rejects any command that is not prompt-based. Under context pressure the only remedy on offer did not exist.
- `TaskList` was required by the new task rule but missing from both `ToolSearch` select strings.
- Every em-dash and en-dash removed from the plugin (182) and from the CLI source comments (19), per the project's prose rules.

## [0.7.0] - 2026-07-31

### Added

- The global CLAUDE.md section template rebuilt as a working-discipline contract in eleven
  sections, replacing the previous procedural list. New material: an intent-routing table that
  maps request surface form to intent to route (read, explore, reproduce, plan, end-to-end) with
  per-turn reclassification; a grounding section that forbids speculating about unopened code and
  requires a source for version-sensitive external claims; an ask-or-resolve section built on the
  factual-versus-intent split, so factual gaps get resolved by reading and only preference or
  intent gaps become an `AskUserQuestion`; research routing with explicit stop conditions and an
  anti-duplication rule; delegation bounds; a plan-versus-direct rule; and three-way web routing.
  Sourced from Anthropic's Opus 5 prompting guidance, its Constitution and trustworthy-agents
  research, the `AskUserQuestion` tool's own guard text, `oh-my-openagent`'s sisyphus orchestrator,
  and the Forrest Chang distillation of Karpathy's agent-coding failure modes.
- A `## Project memory` section covering the auto-memory directory from both ends: consult it
  before starting work, and record learnings as they happen. Scoped to what the built-in system
  prompt leaves implicit rather than restating it, so it covers the two mechanical facts that
  change behavior: only `MEMORY.md` (first 200 lines or 25KB) reaches context at session start
  while the topic files it indexes do not, so a relevant pointer is a file to open; and the index
  truncates at its cap, so a low-value entry evicts a useful one. The format, the four entry types,
  and the index convention are already in the built-in and are not repeated.
- Two carve-outs the Claude Code 2.1.220 build no longer provides in its own system prompt, and
  which the template therefore now carries: user-visible verification before reporting completion
  (start the dev server and walk a UI change, exercise a CLI, call an endpoint) and a security
  re-read for injection, traversal, and authorization mistakes.
- Ask-question robustness rule: state the assumption you would proceed on alongside the question,
  so a question that auto-closes leaves a recorded decision rather than a fresh guess.

- The three authoring skills that the model could never reach are now model-invocable:
  `ac:skill-creator`, `ac:command-creator`, and `ac:agent-creator` no longer set
  `disable-model-invocation: true`. That flag is a hard block, not a soft preference
  (`tools/SkillTool/SkillTool.ts:412-415` refuses the call with "cannot be used with Skill tool
  due to disable-model-invocation"), and the flag's own documented purpose is irreversible side
  effects such as deploy or commit. Authoring a markdown file is neither, so it was mis-applied.
  These skills now fire on their own when that kind of work comes up, and they can be preloaded
  into a subagent, which the flag also prevented.

### Fixed

- `/ac:install` was silently broken. Phases 1c and 2c both call
  `Skill({skill: "ac:skill-creator"})` to generate the operator's `my-coding` and `my-language`
  skills, but `ac:skill-creator` carried `disable-model-invocation: true`, so the Skill tool
  refused both calls. Removing the flag repairs the install path.
- All eight skill frontmatter blocks now parse as strict YAML; previously five of eight did not.
  Claude Code parses frontmatter with a real YAML parser (`utils/frontmatterParser.ts` imports
  `parseYaml`), and a colon followed by a space inside an unquoted scalar reads as a mapping
  indicator. `ac:plan` and `ac:execute` additionally had unquoted `argument-hint` values whose
  square and angle brackets read as flow syntax. The values are unchanged, only quoted. The
  parser tolerates the malformed shape today, so this is hardening rather than a live bug fix.
- Trigger-surface bloat trimmed across the five authoring skills. `description` plus
  `when_to_use` went from 8792 to about 6600 characters total. Two skills sat within single
  digits of the 1536-character per-skill truncation cap (`command-creator` at 1530,
  `agent-creator` at 1508), where any edit would have pushed their trigger phrases past the
  cutoff and out of the selection decision. Descriptions are now front-loaded and roughly half
  their previous length, which both improves the trigger decision and reduces what every session
  pays for the always-loaded skill listing.

### Removed

- Verification and double-check instructions are deliberately absent from the template. Opus 5
  self-verifies, and Anthropic documents that explicit verification instructions "cause
  over-verification on Claude Opus 5, and removing them reduces wasted tokens with no loss in
  quality". The grounding section covers the underlying requirement instead.
- Restatements of the built-in system prompt. Verified present in 2.1.220 and therefore omitted:
  dedicated tools over shell, parallel tool calls, `file:line` citations, reversibility and
  blast-radius confirmation, faithful reporting, scope fidelity, and the ambiguity-is-a-judgment
  call. The repo's slot map at `docs/prompts/system.md` documents 2.1.138 and is 82 versions
  behind; the omission list was re-derived against the live build, not that map.

- The `my-workflow` skill scaffold. `/ac:install` no longer generates a separate workflow skill
  and `references/workflow-template.md` is gone. The discipline moved back into the global
  CLAUDE.md section the command merges, because CLAUDE.md reaches every main-thread turn
  unconditionally while a skill body loads only when the model chooses to load it. That is the
  wrong reliability profile for standing procedural rules, and it reverses the 0.6.0 split.
  Phase 2.5 is deleted; its placeholder interview moved into Phase 3a and now fills three
  angle-bracket slots (end-to-end trigger words, real-world-test tools, optional stack line).
  Phase 0b still detects a pre-existing `~/.claude/skills/my-workflow` and reports it as a
  redundant legacy copy rather than deleting it.
- The `opencode/` directory (agents, plugins, append-prompt, README, manifests). Nothing
  referenced it: the live `~/.config/opencode/opencode.json` loads `oh-my-openagent` from npm,
  talks to kodizm directly rather than through the ac CLI, and reads skills from
  `~/.claude/skills`, and the symlinks its README described were never in place.

### Fixed

- Dead cross-references cleaned up. `plugins/ac/commands/work.md` and
  `plugins/ac/commands/plan.md` were removed when the plan/execute pipeline became skills, but
  three files still cited them: `init-project.md` References, `.claude/rules/ac-plugin.md`, and
  the shipped workflow template (which promised users a `/ac:work` command that does not exist).
  All now point at `install.md:20-24` or are gone.
- `@path` import depth corrected in `ac:claude-md-rules-creator`. It said 5 hops; the real limit is
  four. The loader's `MAX_INCLUDE_DEPTH = 5` (`utils/claudemd.ts:537`) is an exclusive bound on a
  zero-indexed depth (`:630`), so levels 0 through 4 process and Anthropic's docs state the same
  limit as "a maximum depth of four hops". Both sources agree once the off-by-one is accounted for.
- `.claude/rules/ac-plugin.md` corrected on two agent-frontmatter claims. It said `tools` and
  `disallowedTools` are mutually exclusive; the loader in fact applies the denylist first and
  then filters by the allowlist (`agentToolUtils.ts:145-160`), and the plan-worker agents use
  both. It also omitted `skills:` and presented `omitClaudeMd` as a supported plugin-agent
  field, which the pinned source does not parse from markdown frontmatter.

### Changed

- Retargeted the whole authoring layer from Opus 4.8 to Opus 5 (`claude-opus-5`, released
  2026-07-24). `prompt-writer` and `skill-creator` each gained a rewritten
  `references/opus-5-tuning.md` replacing `opus-4-8-tuning.md`, and the five creator skills
  (`prompt-writer`, `skill-creator`, `agent-creator`, `command-creator`,
  `claude-md-rules-creator`) now state Opus 5 as the target. Two 4.8 defaults inverted and
  are now documented as inversions rather than silently carried forward: verbosity runs
  longer by default and effort no longer shortens it, and subagent spawning is higher by
  default so 4.8-era fan-out encouragement now overtriggers. Thinking is on by default,
  `{"type": "disabled"}` returns 400 above effort `high`, and Opus 5 can widen task scope
  and over-verify, so the scope guidance now names an upper bound as well as a span.
- Model tier reference rebuilt on primary system-card figures: Opus 5 SWE-bench Verified
  96.0% / Pro 79.2% / FrontierBench v0.1 44.4%, Sonnet 5 85.2% / 63.2% / 17%. Sonnet 5's
  previously unresolvable SWE-bench Verified is now sourced. Terminal-Bench was dropped from
  the table because the harness changed twice in one generation (Terminus-2 to
  mini-SWE-agent, then Terminal-Bench 2.1 to FrontierBench v0.1), making cross-model
  comparison invalid.
- Tier heuristic reversed direction from 0.6.1. The Opus-to-Sonnet gap on the hardest cases
  widened from about 6 points to about 16 on SWE-bench Pro (27 on FrontierBench v0.1), and
  the Terminal-Bench result that justified favoring Sonnet was measured against Opus 4.8 on
  a retired harness. Sonnet 5 stays the default on speed and cost but is no longer described
  as near-Opus, and the criticality-escalation rule is reframed as a cost-asymmetry judgment
  since no published benchmark isolates self-verification on security-critical code.
- Senior tier now routes to `claude-opus-5` in `model-tiers.md`, `plan-template.md`,
  `execute/SKILL.md`, and the `ac:plan-worker-senior` body.

### Fixed

- Documentation URLs migrated off the retired `docs.claude.com` host. API and model pages
  moved to `platform.claude.com/docs/en/`, and Claude Code pages to `code.claude.com/docs/en/`
  which `platform.claude.com` does not serve at all. Three pages were also renamed upstream
  (`adaptive-thinking` to `thinking-steering-and-cost`, `models-overview` and `system-prompts`
  folded into other pages). All 25 distinct URLs across the plugin now return HTTP 200.
- `ac:plan-worker-quick` no longer declares `effort: low`. Haiku 4.5 is absent from the
  effort-supported model list, so the field was inert at best; the routing tables now record
  the parameter as unsupported on that model rather than naming a level.

## [0.6.1] - 2026-07-14

### Changed

- Model-tier reference refreshed with 2026-07 benchmarks and commentary: added a
  Terminal-Bench column (Sonnet 5 leads Opus 4.8, 80.4% vs 74.6%), marked the Haiku 4.5
  SWE-bench Pro cell "not reported", replaced the unverifiable Sonnet 5 SWE-bench Verified
  figure with a sourced confidence note, and tuned the tier decision heuristic to favor
  Sonnet 5 as the default workhorse, reserving Opus 4.8 for genuinely cross-layer,
  long-horizon, or critical work.

## [0.6.0] - 2026-07-10

### Added

- `my-workflow` bundled seed template shipped inside the plugin, so `/ac:install` can
  scaffold a personal workflow-discipline skill (operating mode, code-lookup ladder,
  investigation and reproduction, verification and done criteria, delegation routing,
  and web-tool fallback) alongside `my-coding` and `my-language`.
- Plan-mode `PreToolUse` hook (matcher `EnterPlanMode|ExitPlanMode`) that steers native
  plan mode toward `/ac:plan`, failing open on any parse uncertainty. `permissions.deny`
  stays the load-bearing block; the hook adds the steer.

### Changed

- `/ac:install` reworked to reproduce an operator's full setup on a fresh machine: a
  Phase 2.5 `my-workflow` scaffold, a lean CLAUDE.md delegation pointer merged between
  `ac:delegation` fence markers (procedural discipline now lives in the `my-workflow`
  skill), and a Phase 4 settings merge grouped into safe-silent tuning (Group A, set only
  when absent), core ac parity (Group C), and security-sensitive opt-in keys (Group B,
  default off), plus an interactive MCP-token prompt whose value is masked in every
  rendered surface. Secrets and machine-personal values are excluded from every bundled
  default.
- Global CLAUDE.md delegation section template slimmed to a fence-wrapped pointer; the
  procedural ladders moved into the `my-workflow` skill for token savings.
- Marked the `/ac:install` command non-model-invocable and dropped a superseded Opus 4.6
  reference from the prompt-writer tuning note.

### Fixed

- Remote connection failures in the docs-tool passthrough now normalize to `isError: true`
  instead of throwing a dispatch error, so an unreachable kodizm remote degrades gracefully
  (`ensureConnected()` moved inside the `callTool` try/catch).
- Version drift in the plugin manifest: `plugin.json` was left at 0.4.2 through the 0.5.0
  release. The version is now synced across the marketplace manifest, plugin manifest, CLI
  package, CLI bundle, and the CLI `--version` string.

## [0.5.0] - 2026-07-10

### Added

- MCP proxy alwaysLoad metadata injection for three core research tools: `search-docs`,
  `resolve-library`, and `web-code-search` now load upfront in tool discovery without
  requiring explicit tool search, reducing latency for research-heavy workflows.
- MCP server instructions (2KB budget) providing session-start guidance on the proxy's
  doc/OSS research routing and fallback logic.
- isError normalization on remote tool failures: docs-search tool network errors and
  rate-limit failures now return `isError: true` instead of empty results, signaling
  upstream issues to the model for graceful fallback handling.
- Plugin hooks for session and tool-use gating: `SessionStart` hook displays the active
  plan's next unchecked step; `PreToolUse` hook agent-gates file edits to keep worker
  writes within the active execution wave, with fail-open semantics for safety.
- Layer-3 QA rubric for execute: refined reproducer-validity checks (runnable via one
  command, fails on HEAD, deterministic across runs), evidence-not-assertion reporting,
  and browser-as-human-user walks for UI-touching steps.
- Advisory coverage and Nyquist verification fields in plan templates and reviewers:
  requirements-to-steps coverage percentage (advisory, not auto-blocking), and a
  sub-60-second verify command per step (MISSING steps scaffolded to Wave 0).
- Wave-barrier re-grounding in execute: after each wave completes, re-read the plan
  file and wisdom to sync orchestrator state, enabling clean resume and
  multi-session iteration without context bloat.

### Changed

- Model tier references throughout the codebase updated to Sonnet 5: plan routing,
  tier tables, and prose guidance now reflect Sonnet 5's 85.2% SWE-bench Verified
  and 63.2% Pro benchmarks, with corrected Opus 4.8 numbers (88.6% / 69.2%).
- Execute skill now writes and maintains `.ac/state/active-execution.json` marker
  during plan execution, enabling the PreToolUse hook to scope worker edits to the
  active wave and prevent out-of-scope mutations.

[0.8.0]: https://github.com/anilcancakir/claude-code/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/anilcancakir/claude-code/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/anilcancakir/claude-code/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/anilcancakir/claude-code/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/anilcancakir/claude-code/compare/v0.4.2...v0.5.0
## [0.4.2] - 2026-06-17

### Fixed

- `ac:librarian` direct-page-fetch step no longer frames the ac web-fetch as a guaranteed
  path; aligned with the fallback-only steering applied elsewhere in 0.4.1. librarian is the
  highest-traffic agent and `omitClaudeMd`, so only its body and the tool descriptions reach it.

## [0.4.1] - 2026-06-17

### Fixed

- Built-in-first web routing now actually holds. The 0.4.0 prose steering was
  overridden because Claude Code's own built-in WebFetch description tells the model
  to prefer a registered MCP web-fetch tool, and the ac web tools are directly callable
  while the built-ins are deferred behind ToolSearch. The ac MCP `web-fetch` / `web-search`
  tool descriptions are now marked `FALLBACK ONLY` (prefer the built-in first; use these
  only on error, rate-limit/block, empty or auth-walled content, or an unfollowable
  redirect), which reaches every agent including `omitClaudeMd` subagents at tool-selection
  time. `librarian` and `oracle` bodies no longer frame the ac tools as the friction-free path.
- `resolve-library`, `search-docs`, and `web-code-search` descriptions are unchanged
  (no built-in equivalent; they stay primary).

## [0.4.0] - 2026-06-14

### Changed

- Web tool routing inverted: built-in `WebFetch` and `WebSearch` are now the primary web path
  on the main thread and inside the `ac:librarian` and `ac:oracle` subagents, with the ac MCP
  `web-fetch` / `web-search` as a fallback when the built-in errors, returns empty or
  insufficient content, or hits an unfollowable redirect.
- `/ac:install` no longer denies or hooks the built-in `WebSearch` / `WebFetch`; it
  allow-lists them and strips any web deny or hook a prior install version added.
- `resolve-library`, `search-docs`, and `web-code-search` remain primary ac MCP tools.
- `/ac:install` now applies two web-tool hang mitigations: it sets `skipWebFetchPreflight`
  (removes the per-fetch `api.anthropic.com` preflight, a hang source now that built-in
  `WebFetch` is primary) and sets `API_TIMEOUT_MS` to 120000 when absent. Claude Code has no
  tool-scoped web timeout (anthropics/claude-code#34565), so these are the only available levers.

## [0.3.0] - 2026-06-11

### Added

- `/ac:install` command: interactive setup that writes a personal `my-coding` skill,
  a `my-language` skill, and bootstraps the global CLAUDE.md with operating rules.
- Bundled style and CLAUDE.md templates shipped inside the plugin for `/ac:install` to copy.

### Changed

- Operating-mode overlay migrated from the project-level overlay file into the global CLAUDE.md,
  so the rules apply to every project without a per-repo setup step.
- Agent, skill, and command bodies tuned for Opus 4.8 (clearer identity sections, tighter
  output contracts, updated model routing hints).

### Removed

- `subagent-monitor` plugin removed from the marketplace; functionality superseded by
  the plan-chain agent reviewers.

[0.25.1]: https://github.com/anilcancakir/claude-code/compare/v0.25.0...v0.25.1
[0.25.0]: https://github.com/anilcancakir/claude-code/compare/v0.24.0...v0.25.0
[0.24.0]: https://github.com/anilcancakir/claude-code/compare/v0.23.0...v0.24.0
[0.23.0]: https://github.com/anilcancakir/claude-code/compare/v0.22.0...v0.23.0
[0.22.0]: https://github.com/anilcancakir/claude-code/compare/v0.21.0...v0.22.0
[0.21.0]: https://github.com/anilcancakir/claude-code/compare/v0.20.0...v0.21.0
[0.20.0]: https://github.com/anilcancakir/claude-code/compare/v0.14.2...v0.20.0
[0.14.2]: https://github.com/anilcancakir/claude-code/compare/v0.14.1...v0.14.2
[0.14.1]: https://github.com/anilcancakir/claude-code/compare/v0.14.0...v0.14.1
[0.14.0]: https://github.com/anilcancakir/claude-code/compare/v0.13.1...v0.14.0
[0.13.1]: https://github.com/anilcancakir/claude-code/compare/v0.13.0...v0.13.1
[0.13.0]: https://github.com/anilcancakir/claude-code/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/anilcancakir/claude-code/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/anilcancakir/claude-code/compare/v0.10.1...v0.11.0
[0.10.1]: https://github.com/anilcancakir/claude-code/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/anilcancakir/claude-code/compare/v0.9.3...v0.10.0
[0.9.3]: https://github.com/anilcancakir/claude-code/compare/v0.9.2...v0.9.3
[0.9.2]: https://github.com/anilcancakir/claude-code/compare/v0.9.1...v0.9.2
[0.9.1]: https://github.com/anilcancakir/claude-code/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/anilcancakir/claude-code/compare/v0.8.0...v0.9.0
[0.4.2]: https://github.com/anilcancakir/claude-code/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/anilcancakir/claude-code/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/anilcancakir/claude-code/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/anilcancakir/claude-code/compare/v0.2.0...v0.3.0
