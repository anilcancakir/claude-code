<div align=right>Table of Contents ↗</div>

# ac

Describe the change. `ac` researches it, builds it in slices on the cheapest model that can do each, checks the result with tests and an independent review, and keeps going while you are away.

[![Release](https://img.shields.io/github/v/release/anilcancakir/claude-code)](https://github.com/anilcancakir/claude-code/releases)
[![License](https://img.shields.io/github/license/anilcancakir/claude-code)](LICENSE)
[![CI](https://img.shields.io/github/actions/workflow/status/anilcancakir/claude-code/ci.yml?branch=main&label=CI)](https://github.com/anilcancakir/claude-code/actions/workflows/ci.yml)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-plugin-orange)](https://code.claude.com)

Ask a coding agent for a cross-file change and it starts editing. It has already decided the design, and you find out what it decided by reading the diff. The decisions that needed your judgment were made silently, the ones that did not took a turn each, and nothing checked the result beyond a green typecheck.

`ac` is a Claude Code plugin that fixes the order of operations. The research happens first and on cheap models. You are asked only what the code and the docs could not settle. The work is built in slices, each on the model it needs. Something other than the builder reads the result before it is reported.

## Install

Inside Claude Code, in one step:

```
/plugin install ac --marketplace anilcancakir/claude-code
```

Or add the marketplace and install in two steps:

```
/plugin marketplace add anilcancakir/claude-code
/plugin install ac@ac
/ac:install
```

Then describe what you want. `/ac:install` is optional and interactive: it writes your global `CLAUDE.md`, generates two personal style skills from short interviews, and merges plugin parity into `settings.json`. Everything it writes is backed up first and gated behind a diff you approve. After a plugin update, `/ac:install --upgrade` asks only about options added since the last run.

## What a run looks like

```
> add a rate limit to the public API, with a Retry-After header and tests
```

1. The working rules size the request. A one-file fix is done directly; this one crosses several files, so it runs `ac:flow`.
2. `ac:explore` (Haiku) maps your code and `ac:librarian` (Sonnet) reads the framework docs, in parallel.
3. You answer the one thing they could not settle, such as which limiter store to use. Nothing else.
4. The change is built in slices. Mechanical edits go to Haiku workers, most work to Sonnet, and Opus gets the slices that hinge on failure or concurrent state, security, money or an open design. Each worker checks its own files, and the orchestrator checks the wave.
5. The full test suite and lint run in the background while `ac:oracle` reads the diff against what you asked for.
6. You get the result, what the review found, and what stayed unverified.

## What you get

- **A default flow that asks little.** `ac:flow` runs any medium or large request on the main thread, and any "plan this": it notes what you asked in your own words, researches in parallel, interviews you to the size of the work, writes a short plan, has a reviewer check a large one against your requests and the code before anything is built, builds in slices on tiered workers, and has the result reviewed once. The plan file survives a compaction, and it continues a finished worker for a dependent slice instead of spawning a new one.
- **A full plan document when you ask for one by name.** `/ac:plan` researches, interviews you for the decisions only you can make, has an adversarial reviewer read the plan cold, and writes a wave-and-step plan with a model tier on every step. `/ac:execute` runs it wave by wave with a commit per wave.
- **Work that finishes while you are away.** `/ac:auto` carries the run already under way to its end, logs every choice it made for you, and stops at a read-only verifier.
- **A QA pass.** `/ac:qa` derives cases from the requirement and the diff, runs them against the live app, and fixes critical and high findings once.
- **A spec out of a conversation.** Talk a feature through, then say "write this up as a spec". `ac:product` collects what you decided and rejected, asks only what is still open, and writes one file a fresh agent session can build from: decisions, the code it touches, requirements with a check each, and a build order. `/ac:product <idea>` starts from nothing instead, with a feasibility pass and an interview.
- **UI with a direction instead of defaults.** `ac:frontend-design` has a read-only design director commit a look and a token plan before any component is written.
- **Design before code.** `ac:designer` settles the look in `DESIGN.md`, shows three variants wherever a new pattern starts, and draws every other screen from shared HTML components (`ac design build`, which also shoots each screen's PNG with the installed Chrome) for review in the hub; Google Stitch joins through `ac stitch` with an API key, one Stitch project per repository, only where it helps.
- **Approval rounds in the browser.** `ac:review-hub` puts screens, flows, scripts, documents, videos, audio, PDFs and decisions on a local review page; you approve, pin a revision note on the exact spot, or pick an option, and the agent sees each answer as it is given. Status and history live in `.ac/review/`, committed with the project, beside a generated `README.md` that GitHub renders for anyone with access; `ac review export` writes a static read-only copy for everyone else.
- **Image labelling that asks you only the doubtful ones.** `ac:label-hub` has a model label your pictures with a confidence, puts the items under a threshold and a random blind sample in your browser, and `ac label export` writes a training-ready dataset. The blind sample, not the model's own percentage, says how often the model is right.
- **Instruction files that stay small.** `/ac:init-project` audits `CLAUDE.md` and rules line by line, and creates or repairs `PROJECT.md`, `ARCHITECTURE.md` and `DESIGN.md` through their writer skills; hooks hold each memory file to a size budget.
- **Memory that stays true.** `/ac:memory` audits a project's auto-memory: a script finds duplicates, dead paths and cold notes, so the model reads only what was flagged, and you approve each group of merges and deletions. Unfinished work lives in work notes beside the memory, listed at session start and hidden after 14 days without an update. Claude Code treats that directory as protected, so outside `bypassPermissions` it can ask before Claude writes one.

## What makes it different

Plan-then-execute is a crowded category. Three things here are not common:

- **Tier routing.** Each step declares whether it needs Haiku, Sonnet or Opus, and gets that model. Mechanical edits do not pay Opus prices, and a step that decides what survives a failure does not get attempted by Haiku.
- **Layered verification.** Workers check their own files. The wave diff is read hunk by hunk against what each worker claimed. The full suite runs once, in the background, beside the reviewer. Anything user-visible is exercised the way a person would use it.
- **Frozen completion criteria.** `/ac:auto` writes down what "done" means before work starts, hashes it, and hands the finished run to a verifier that holds no `Edit`, `Write` or `Agent` tool and judges against criteria that are hashed, so a change to them shows.

## While you are away

- **Hand off mid-session.** Say you are leaving and run `/ac:auto`: it carries the work already under way (an `ac:flow` run, a plan interview or review, a running execute, a written plan, or an ad-hoc task) to its end instead of starting over, asks you nothing while you are gone, logs every choice in `.ac/away/<slug>/decisions.md`, and ends on a verdict from the read-only verifier. It pushes, merges, opens a PR, releases or deploys only when your words named that action.
- **Questions that time out.** The opt-in AFK timer (`/ac:install`, W.afk) lets an unanswered question time out after three minutes. The plugin answers it with a wait by default; inside an `/ac:auto` run a question that is not a blocker continues on its Recommended option, recorded as not user-approved. Blockers wait for you.
- **Session titles that follow the work.** The opt-in title hook (`AC_SESSION_TITLE=1`) renames a session from its recent context on the first prompt and every tenth after it, and never over a title you set with `/rename`.

## When not to use it

- A one-line fix or a single rename. The working rules do those directly, because the planning overhead is not worth it.
- Exploration where you do not want a plan artifact on disk.
- A request whose definition of done cannot be written down before starting. `/ac:auto` declines to start a new run on these rather than guessing.

## What it installs

| | Count | |
|---|---:|---|
| Skills | 22 | `ac:flow`, `ac:plan`, `ac:execute`, `ac:auto`, `ac:qa`, `ac:product`, `ac:frontend-design`, `ac:designer`, `ac:review-hub`, `ac:label-hub`, `ac:vision-model`, `ac:commit`, `ac:install`, `ac:init-project`, `ac:memory`, plus seven authoring and reference skills |
| Agents | 13 | four advisory, four tiered workers, one screen drafter, two reviewers, one verifier, one QA tester |
| Hooks | 32 | eight `PreToolUse`, seven `Stop`, six `SessionStart`, five `PostToolUse`, two each of `SubagentStop` and `SessionEnd`, one each of `PreCompact` and `UserPromptSubmit`, from 27 scripts |
| Output styles | 1 | `ac:concise`, opt-in and never forced |
| MCP tools | 6 | docs lookup, code search, web fetch and search (five, through the kodizm service) and a local history search |

**On the hooks**, since they run code on your machine. Each one fails open: any condition it cannot evaluate lets the action through unchanged. Some are gated to a run you started or to an `ac` subagent. The others run in every session: they steer native plan mode toward the working rules, list a project's live work notes and remind you when a memory audit is due, deny writes to `CLAUDE.md`, rules, `PROJECT.md`, `ARCHITECTURE.md` and `DESIGN.md` until the matching writer skill is loaded, hold those files to a size budget, confirm a Dart or PHP diagnostic against the command-line analyzer, deliver the working rules, and, when a reply ends on an announced next step, ask a second model through your own Claude login whether to continue the turn. `plugins/ac/docs/hooks.md` lists every hook with when it fires and how to switch it off, and the scripts are in [`plugins/ac/hooks/`](plugins/ac/hooks/).

**On the MCP server**, it runs locally as `node plugins/ac/cli/ac.js mcp`. `search-history` reads your own Claude Code transcripts from disk and never sends them anywhere. Its archive, `~/.claude/ac/history-index/history.db`, keeps tool calls for 14 days, agent replies for 30 and everything else for 90; `AC_HISTORY_RETENTION=tools=30,replies=180,all=365` changes that (days, `0` keeps for good). Every tool that starts the server shares the archive, so set the variable in your shell profile rather than in one tool's settings, and `ac history prune` applies it at once and shrinks the file. `AC_HISTORY_PRIVATE_PROJECTS=~/Code/app:~/Code/app-tools` keeps the conversations of those projects out of every search, unless the session was started inside one of them; set it the same way, and restart running sessions. `ac history search` goes by the folder it runs in when `CLAUDE_PROJECT_DIR` is unset. Sessions whose project could not be determined are left out too. It filters the answers, not the archive file. The other five tools (docs lookup, code search, web search and fetch) proxy to the kodizm service at `mcp.kodizm.com` and need a `KODIZM_MCP_TOKEN`; without one the server offers only a local `web-fetch` and `search-history`.

## Reference

| Skill | What it does |
|-------|--------------|
| `/ac:flow` | The default flow for a medium or large request and for "plan this": your requests noted word for word, parallel research on cheap agents, an interview for what blocks, a short `.ac/flow/<slug>/plan.md` that `ac:plan-reviewer` reads before a large build, slices on the worker tiers in stages, one `ac:oracle` review. The working rules start it; you can also type it. |
| `/ac:plan` | Parallel research, an intent interview, a reuse and efficiency audit, then a tier-assigned plan at `.ac/plans/<slug>/plan.md`. Starts only when you name it. |
| `/ac:execute` | Runs an approved plan wave by wave with layered verification and a checkpoint commit per wave, closing with one code review and, when the plan asks for one, a QA pass. |
| `/ac:auto` | Away mode: carries the run already going (a flow, a plan, an execute run, ad-hoc work) to its end without asking you anything, or starts a new `ac:flow` run from the request, against completion criteria frozen under a hash, then gates the result with a read-only verifier. Pushes, merges or deploys only what you named. |
| `/ac:qa` | QA-engineer pass over a session's or a plan's work, in Tapir for a Flutter app and headless through agent-browser for any other web page (playwright-cli as the fallback), with the project's own browser suite as one regression case: functional, responsive, design and security checks, critical and high findings fixed with one bounded retest, learnings kept in `.ac/qa/learnings.md`. |
| `/ac:product` | Writes a spec or PRD a coding agent can build from. After a discussion, asking for a spec in plain words is enough: it collects the decisions and the rejected options, asks only what is open, and writes `docs/prd/<slug>.md` with a check per requirement and a build order. With only an idea it adds feasibility research and a full interview. Writes documents only. |
| `ac:frontend-design` | Builds web, iOS-feel, Material-feel and Flutter UI from a committed direction and a token plan, with `ac:design-director` deciding the look, an optional Google Stitch branch, and a `DESIGN.md` visual-identity contract. |
| `ac:designer` | The design-first flow: a `DESIGN.md` direction chosen from three, the screen flow as planned hub items, three variants for every new pattern, the rest drawn once by `ac:design-drafter` from component partials and tokens (`ac design build`, with a PNG still per screen), revisions through the review hub, and `ac stitch` for Stitch generations bound to the repository's own Stitch project. |
| `ac:review-hub` | Presents work for your judgement on a local review page served by `ac review serve`: images, live HTML with element pins, video and audio with timecode pins, markdown and plain-text scripts with quoted-passage pins, PDFs with page pins, and decisions with options, plus a Flow tab that draws the links between items. Each answer applies at once and reaches the agent through `ac review watch`; `.ac/review/` keeps every item's status and history and a generated `README.md` (groups, decisions and the flow as Mermaid, images linked in place) that GitHub renders; `ac review export` writes a static read-only copy for a zip or any static host. |
| `ac:label-hub` | Runs an image labelling job: a task with its guide written with you, a blind sample, pilot runs with Claude or Kiro (or your own model's predictions) compared on that sample, `ac label cascade` to pass doubtful items from a cheap model to stronger ones, the rest and the sample answered on a local page served by `ac label serve`, a confidence threshold you choose, and `ac label export` to Hugging Face image folders, classifier folders, YOLO or COCO. Tasks and answers live in `.ac/label/`, committed with the project. |
| `ac:vision-model` | Chooses the kind of model for a camera or picture feature before anything is trained: a table from the question to the first thing to try, rules for an exam that a trivial answer cannot pass, a script that scores several ways on the same pictures with an interval, and the order in which to train when the exam shows that it is needed. |
| `ac:architecture-md-writer` | Writes or audits an ARCHITECTURE.md for agents: codemap, boundaries, invariants with verify commands, data flows and a change guide. |
| `/ac:install` | Writes your global `CLAUDE.md`, generates the `my-coding` and `my-language` skills, merges `settings.json` parity, and offers the opt-in `ac:concise` output style. `--upgrade` re-applies it after a plugin update and asks only what is new. |
| `/ac:init-project` | Investigates a project with parallel agents, or audits an existing setup (every `CLAUDE.md` and rule, line by line), shows one proposal, and on approval writes `CLAUDE.md` (importing an `AGENTS.md`), `CLAUDE.local.md`, path-scoped `.claude/rules/*.md`, secret-file deny and routine-command allow rules, and a lint or format hook and a language server, after one `ac:oracle` review of the drafts. It also writes, audits and fixes in place `PROJECT.md`, `ARCHITECTURE.md` and `DESIGN.md` through `ac:project-md-writer`, `ac:architecture-md-writer` and `ac:design-md-writer`, each only where its bar is met (`--no-docs` skips them). `--propose-only` writes everything under `.ac/init/proposed/` and changes nothing else. |
| `/ac:memory` | Audits one project's auto-memory. `ac memory scan` flags duplicates, dead paths, finished work, cold notes and anything over its size budget without a model call; `ac:explore` checks a long list; you approve merges, rewrites, deletions and moves by group. Takes a backup first, condenses long notes, compacts and repairs the index, and skips settled notes next time. `--dry-run` changes nothing. |
| `/ac:commit` | Atomic commits with style detected from recent history, multi-file splitting and test pairing; also rebase, squash and history tracing on request. |

| Agent | Model | Role |
|-------|-------|------|
| `ac:explore` | haiku | Codebase research with `file:line` citations, at a `quick`, `medium` or `thorough` depth. |
| `ac:librarian` | sonnet | External docs and OSS research with URL and permalink citations. |
| `ac:oracle` | opus | Read-only reviewer: checks a plan, diff, report or config change against its sources, with a short advice mode. Never edits. |
| `ac:design-director` | opus | Read-only design director: three visual directions, a committed token plan, or a screenshot critique. Returns decisions, never code. Called by `ac:frontend-design`. |
| `ac:design-drafter` | sonnet | Draws self-contained HTML screens and component partials from `DESIGN.md` tokens, including variant sets. Called by `ac:designer`. |
| `ac:plan-worker-quick` | haiku | Mechanical single-file steps: config edits, renames, scaffolds. |
| `ac:plan-worker-junior` | sonnet | Standard steps: one to three files, business logic, framework idiom. |
| `ac:plan-worker-junior-high` | sonnet | Junior's model and effort, for heavier steps that give no reason for Opus: many files, review findings, approved screens. |
| `ac:plan-worker-senior` | opus | Steps that hinge on failure or concurrent state, security, money, data loss or an open design, with caller-impact checks. |
| `ac:plan-reviewer` | sonnet | Advisory pass over an `ac:flow` or `/ac:plan` plan at effort `xhigh`, before anything is built. Reports findings, gives no verdict. |
| `ac:plan-code-review` | opus | Post-implementation pass over the diff. Reports findings, gives no verdict. |
| `ac:auto-verifier` | opus | Read-only completion gate for `/ac:auto`. Holds no `Edit`, `Write` or `Agent`. |
| `ac:qa-tester` | sonnet | Runs the QA cases from a brief and writes a report with evidence. Never edits application code; writes only inside its run directory. |

Seven further skills write and audit the files Claude reads: `ac:skill-creator`, `ac:claude-md-rules-creator`, `ac:project-md-writer`, `ac:architecture-md-writer`, `ac:design-md-writer`, `ac:prompt-writer`, plus `ac:github-cli`, which the librarian loads for GitHub research. The plan chain calls them when the work is itself a skill, an agent, a `CLAUDE.md` file, or a PROJECT.md, ARCHITECTURE.md (how it is built) or DESIGN.md (how it looks).

## Also in this marketplace

`ac-lsp` runs language servers for Dart, PHP, TypeScript and JavaScript, Python, Go, Swift and HTML through a small proxy that keeps each server in step with the disk, drops the hints and missing-dependency errors an agent cannot act on, and stops a server that has been idle for ten minutes until it is needed again. Claude Code tells a language server only about its own Edit and Write changes, so without it an edit from Bash, git, a formatter or another session leaves the server analysing old content. Intelephense also skips `build/` and `.claude/worktrees/`, so indexing finishes in Flutter monorepos. Disable the stock plugins for those languages first (the list is in the plugin README), then `/plugin install ac-lsp@ac`; [`plugins/ac-lsp/README.md`](plugins/ac-lsp/README.md) has the details and the per-project override.

`ac-checkpoint` lets a run compact itself at a safe point. Claude cannot run `/compact`, so a long `ac:plan` or `ac:flow` run used to carry its research into the build and pay for it on every turn. With this mod installed, `ac:plan` in auto mode and `ac:flow` between waves call its `checkpoint` tool: when the context is over 500k tokens and no agent is running, the session compacts after the turn and starts the next step by itself. Without it, the skills carry on as before. `/plugin install ac-checkpoint@ac`; [`plugins/ac-checkpoint/README.md`](plugins/ac-checkpoint/README.md) has the tool contract.

## Repository layout

```
plugins/ac/          The plugin: skills, agents, hooks, output styles, references.
plugins/ac/docs/     Human-facing guides, such as the hook list and the iTerm2 terminal setup.
plugins/ac/cli/      Bundled MCP runtime (ac.js) and ac-replace (replace.js), built from cli/ac/.
plugins/ac-lsp/      Eight language servers behind a disk-sync proxy (bin/ built from cli/ac/).
plugins/ac-checkpoint/  A Claude Code mod: the checkpoint tool that compacts and resumes a run.
cli/ac/              CLI source, TypeScript on Bun.
.claude-plugin/      Marketplace manifest.
```

The CLI source at `cli/ac/` builds to `plugins/ac/cli/ac.js` as Node-targeted ESM, which Claude Code loads through `plugins/ac/.mcp.json`. The same build writes `plugins/ac/cli/replace.js`, the small bundle behind `ac-replace`. Never hand-edit either one; `cd cli/ac && bun run build` regenerates both.

## Requirements

- Claude Code with plugin and marketplace support.
- Node.js >= 22.13.0 for the bundled MCP runtime. The floor is 22.13.0 rather than 20 because the history archive uses the `node:sqlite` builtin, which is unflagged only from that version. The import is lazy, so an older Node loses `search-history` rather than the whole server.
- On Windows, Git for Windows (Git Bash). The plugin's hooks are `sh` scripts; without Git Bash Claude Code runs them in PowerShell, where a guard that fails blocks the call.
- [Bun](https://bun.sh) >= 1.1.0, for CLI development and builds only. Not needed to use the plugin.

For iTerm2 with one session per tab (fullscreen renderer, clean copying, no left arrow agent view, swipe between tabs), see [`plugins/ac/docs/terminal-setup.md`](plugins/ac/docs/terminal-setup.md). It is machine setup, independent of the plugin.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the dev setup, the build, typecheck and test pipeline, and the PR checklist.

## License

MIT. See [LICENSE](LICENSE).
