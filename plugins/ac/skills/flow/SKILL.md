---
name: flow
description: "Plan and build a medium or large request on the main thread."
when_to_use: "Use before building anything touching several files, an unfamiliar area or an open behaviour choice, and when the user says to plan something, in any language; not for a one-file change or a typed /ac:plan."
---

# ac:flow

The default flow for a request the working rules sized M or L, however large it is, and for a request to plan. You stay on the main thread: you note what the user asked, research runs on cheap subagents, the user settles what only they can, you write a short plan, `ac:plan-reviewer` reads a large one before anything is built, you build (L: through tiered workers), and one `ac:oracle` reviews the result. The plan file under `.ac/flow/` carries the run across a compaction; it is yours, not the workers'. `/ac:plan` starts only when the user names it: "plan this" is this flow.

Arguments `resume <slug>`: the session compacted at a checkpoint. Read `.ac/flow/<slug>/plan.md` and continue in the phase its `Phase:` line names, at the first slice whose Status is not `done`.

## Standing rules

These hold for the whole run and sit before the procedure so a compaction keeps them.

- The user's requests are written down, not remembered. `## Requests` in the plan holds each thing they asked for, numbered, in their own words (cut for length, never reworded into something else). A message that arrives mid-run adds its line before you act on it. An entry leaves the list only as done, or as left out with the reason; phase 8 answers every one.
- Sizes are the working rules' S, M and L. Between two sizes take the larger; when research changes the picture, resize and say so in one line.
- Spend. Research runs on `ac:explore` (this repository) and `ac:librarian` (anything external), the plan's review on `ac:plan-reviewer`, building on `ac:plan-worker-*`, the result's review on `ac:oracle`. Never `general-purpose`: it inherits this session's model and effort, which makes it the costliest way to run a slice. Never fork a slice (`subagent_type: "fork"`) either: a fork re-reads the whole main context on every call, which at the context a build reaches costs about three times a fresh worker; a hook denies it above 150k tokens.
- One message per fan-out. Every independent Agent call of a phase goes out together. Each brief names one angle; two angles are two briefs.
- Interactive sessions run every subagent in the background. After a fan-out, end the turn with a one-line status and continue on the notification. One that says the agent is waiting on its own background work is not its report; the report comes with the next. Do not poll, sleep, or read an output file.
- A subagent report is a claim. Open what it cites before it changes a decision.
- Two reviews, each once: the plan in phase 4 (L) and the result in phase 7. Do not spawn another agent to re-check your own work.
- A run that stops short of phase 8 (the user redirects or takes over, a blocker ends it, it shrinks to S) deletes its `.ac/state/flow.json` before anything else, because while the marker lives every compaction tells the session to resume this plan.
- Big work stays here. Past six slices, group the table into stages of at most six, each ending in something that works, and finish and verify one stage before the next. Say so in one line; do not ask whether to move it to `/ac:plan`.

## 1. Size, success check and notes

State the first two in one line: "M: <what changes>; done when <checkable condition>". The success check is what phases 6 and 7 hold you to.

Then `Write` two files, before the research, so a compaction cannot lose what was asked. The slug is fixed for the run.

- `.ac/flow/<YYYY-MM-DD>-<short-slug>/plan.md`, with the lines you can fill now:

```markdown
# <title> (<M | L>)
Done when: <the success check>
Phase: <research | interview | plan | build | verify | review>
Review: <L only: pending | returned | applied>
Spec: <path, when the work comes from a spec or PRD; else drop the line>

## Requests
1. "<the user's words>" -> <slice or step numbers, or "left out: <reason>">

## Decisions
- <decision>: <value> (<user | default | file:line or URL that settles it>)
```

- `.ac/state/flow.json`: `{"slug": "<slug>", "session_id": "${CLAUDE_SESSION_ID}", "started_at": "<date -u +%Y-%m-%dT%H:%M:%SZ>", "plan": ".ac/flow/<slug>/plan.md"}`. The session-start hook injects the plan after a compaction while this marker lives, up to 24 hours from `started_at`. The file is one slot per checkout: when it already holds another session's `session_id` and a `started_at` under 24 hours old, leave it and run without a marker, and delete it only when the `session_id` in it is yours.

Update `Phase:` as you move on, and set `started_at` to the current time with it and at each new wave. The plan is state, not prose: about 60 lines for M, 120 for L.

When the request names a spec, a PRD or a roadmap bundle, read it first. Its decisions are settled: do not ask them again, and cite its requirement ids (`FR-3`) in the requests and the slices.

## 2. Research (M and L)

M: one to three briefs in total. L: three to five `ac:explore` and one or two `ac:librarian`. Skip an angle one or two reads would settle, and skip the phase when the request names every file and line.

Brief shape, one block per angle:

```
CONTEXT: why this research, one or two sentences; cite the file or symbol you started from
GOAL: the specific question to answer
DEPTH: quick | medium | thorough
BUDGET: explore: a pass count. librarian: a number of web searches, five is the working ceiling
DOWNSTREAM: how you will use the result
REQUEST: what to return, the format, what to skip
```

`DEPTH` and `BUDGET` are required: an agent cannot apply a depth you did not send, and a blank field returns the thin default pass. For `ac:explore` make `medium` the default `DEPTH`, and use `thorough` only for a question that spans modules or several naming conventions; also pass the Agent tool's `effort` from `DEPTH` (`quick` is `"low"`, `medium` is `"medium"`, `thorough` is `"high"`), unless `CLAUDE_CODE_EFFORT_LEVEL` is set. `ac:librarian` takes none. `ac:librarian` does not read CLAUDE.md, so anything the user told you to leave out of research goes into its brief.

## 3. Interview

Answer from the code and the research first; ask only a preference, a priority, a tradeoff or an outward action.

- M: only the decisions that block the build, in one `AskUserQuestion` call of up to three questions.
- L: walk the decisions that shape the result in rounds of up to three questions, until each has an answer or an accepted default. Record the defaults you assumed.
- Each option carries the concrete artifact (the snippet, path, value or consequence), your recommendation first, in the user's language.
- A decision that blocks nothing: take your recommendation, say so, carry on.

## 4. Plan

M: add `## Steps` to the plan, a numbered table of step and Status, in the order that keeps each step verifiable. No review; go to phase 5, unless the user asked only for a plan (the end of this phase).

L: add the slice table, then one note per slice. Keep the notes last: after a compaction only the first 6,000 characters are injected. Show the table in your reply too; it is the user's progress list.

| # | Goal | Files | After | Tier | Done when | Status | Worker |
|---|------|-------|-------|------|-----------|--------|--------|

```markdown
## Slice notes
### <#>
<two to six lines: what changes and how, the `file:line` to follow, the other uses of what it changes, what it must not touch>
```

- Status is `open`, `running`, `done` or `blocked`; Worker is the agent id. Update a row with `Edit` as it changes.
- Files are disjoint across slices that run together. Two slices that touch one file are one slice, or run in order.
- Before a slice renames, removes or changes something other code uses, `Grep` its other uses and put every hit in a slice. That is what flow plans miss most.
- Tier: the lowest that fits the slice, from the table in `${CLAUDE_SKILL_DIR}/references/worker-brief.md`. `junior-high` is the ceiling unless the slice has one of its three senior reasons (`state`, `risk`, `design`); write that reason in the Tier cell. This holds for a worker you spawn outside the table too, a review-fix round included.

**Review the plan (L).** Spawn one `ac:plan-reviewer` whose prompt is the plan's absolute path and nothing else: your account of the plan would replace its own reading. It reads the requests and the slices against the code and returns findings by severity, no verdict. Start no worker and edit no project file until the plan's `Review:` line says `applied`; end the turn with one line and continue on the notification.

- Set `Review: pending` when you spawn it. When the report arrives, write its CRITICAL and IMPORTANT findings under `## Review findings` at the end of the plan and set `returned`; once they are dealt with, delete that section and set `applied`. A session that resumes on `pending` with no reviewer running spawns it again.
- CRITICAL: open what it cites, then fix the plan. IMPORTANT: fix it when the fix is small, otherwise add a line under `## Decisions` saying why it stands.
- A finding only the user can settle goes to them through `AskUserQuestion` before the build.
- One pass. After it, grep the plan for the strings you changed, so no row or note still says the old thing. Only when a later message adds three or more slices, send the path once more with `New rows: <numbers>`.
- Append `Review: ac:plan-reviewer CRITICAL <n> IMPORTANT <n> MINOR <n>` to `review-log.md` in the run directory, its Notes counted as MINOR.

**When the user asked only for a plan**, size it, and give an M the slice table of an L when workers would build it. When it is ready (an L after its review), show the table, the decisions and what the review changed, and ask with `AskUserQuestion`: build it now, or change something. `Phase:` stays `plan` until they say build. When they want neither, delete `.ac/state/flow.json` and leave the plan file. A request that also asks for the work goes on without asking.

## 5. Build

M: implement it yourself, step by step.

L:

- Dispatch each ready wave (slices whose `After` is met, files disjoint) as `ac:plan-worker-<tier>` calls, at most three at once, with the brief from `${CLAUDE_SKILL_DIR}/references/worker-brief.md`. Build it from the slice's row and note and fill every section; a worker never opens anything you did not put in the brief.
- After a wave: compare `git diff --stat` with the slice file lists. A hunk no worker claimed, or a file outside a list, is yours to fix or revert. Then run, once for the wave and in parallel, the per-file checks on the wave's touched files, their related tests and one project-wide static analysis; never the full suite here (`${CLAUDE_PLUGIN_ROOT}/references/verification.md`).
- Continue, do not respawn, when a ready slice depends on a finished worker's slice, touches the same files and fits the same tier: `SendMessage` that worker right after its report, while its prompt cache (five minutes) is warm. The message carries the slice's Goal, Files, Done when and test directive, and names each constraint of the earlier brief that no longer holds. Spawn fresh instead when the report showed confusion or the worker's context passed about 150k tokens. Measured: a continued worker did a dependent slice for half the cost of a fresh spawn.
- Fix remediation yourself. Re-spawn a worker only for a `[BRIEFING GAP]` (repair the brief) or a tier mismatch (`senior`, or `junior` from `quick`).
- Checkpoint at a wave boundary, once the wave is verified, the plan is updated and no agent runs. `ToolSearch` `select:mcp__ac-checkpoint__checkpoint`; when it finds nothing the mod is not installed, so carry on. Otherwise call it with `resume: "/ac:flow resume <slug>"` and `instructions` of a few lines naming only what the plan does not hold: decisions and user constraints not yet written there, open worker ids, the next slice, the plan path. The `PreCompact` hook sets the summary's sections and length. On a result starting `Checkpoint scheduled:` end the turn with one line; the session compacts and resumes itself. Any other result: carry on in this turn.
- Records: after each wave, append to `wisdom.md` in the run directory (create it on the first record): `[REMEDIATION] Step <slice#> <tier>: <what you fixed>` for each fix you made to a worker's output, and `[RETRY] Step <slice#> <tier>: rung <n>, <cause>` for each re-spawn, with the tier of the worker that failed. Write nothing when there was none. `ac plan-stats` reads these lines to compare what each tier costs in fixes.

## 6. Verify

Hold the result to the success check from phase 1: the changed files clean by their CLI analyzer (an LSP diagnostic is a hint that can be stale; confirm it before you fix or dismiss it), the tests covering the change green (if nothing covers it, say so), and anything user-visible exercised the way a person would. Stop what you started.

## 7. Review

In a project whose `CLAUDE.md` has a `## Verification gate: ci` section, on a run with no `.ac/state/active-auto.json`, skip the local suite and lint: commit, push, open the pull request, then start `timeout 1800 node ${CLAUDE_PLUGIN_ROOT}/cli/ac.js pr-watch <number> [--ignore <regex>]` under the `Monitor` tool in the same message as the oracle (the regex, if any, is the one the section names). `${CLAUDE_PLUGIN_ROOT}/references/verification.md` ("Projects that gate on CI") has how to run it, what each line means, the red-check rounds and the fallback; report only on `VERDICT green` for the head you pushed. Otherwise start the full test suite and the repo-wide lint with `run_in_background: true`, whether or not an oracle runs; both must be green before you report, and a failure there is a finding like the oracle's. One `ac:oracle`, in the same message, when the change crosses more than one file or is hard to reverse; a single-file M skips it. Send the diff, the plan's path and the claims it rests on: the user's requests, the success check, the decisions, the research sources. Fix what it confirms and say which findings you left and why. Append one line per reviewer that ran to `review-log.md` in the run directory: `Review: ac:oracle CRITICAL <n> IMPORTANT <n> MINOR <n>`, counting the findings it returned.

## 8. Report

Delete your `.ac/state/flow.json` first, so a later compaction does not inject a finished plan. Go through `## Requests` first: each one is done, with what shows it, or named as left out. When the work came from a bundle in a spec or roadmap, set that bundle's `status` to `done`. Result first: what changed, what the review found and what you did about it, the defaults you assumed, and what stayed unverified. When user-facing work landed, name `/ac:qa` as the next step. When the run settled a convention every later session must follow, or changed the architecture, name the file it belongs in and its writer (`ac:claude-md-rules-creator`, `ac:architecture-md-writer`, `ac:design-md-writer`, `ac:project-md-writer`) instead of writing it unasked.

## References

| File | Read when |
|---|---|
| `${CLAUDE_SKILL_DIR}/references/worker-brief.md` | Phase 4 for the tier table, phase 5 for every worker spawn |
