<!--
MAINTAINER NOTES. Nothing in this comment is meant to reach the model. Whatever delivers this file
sends only the text between the two markers below, and the duplicate check keys on the exact first
line `# Working rules (ac plugin)`. Keep the marker strings and that line byte for byte;
cli/ac/src/working-rules.test.ts pins them along with the budget and the voice.

WHERE THIS TEXT CAME FROM. The eight sections were the workflow half of the /ac:install block in
plugins/ac/references/global-claude-md-section-template.md (the `ac:delegation` block, sections
Reading the request through Before you call it done). The personal half (Role, Core principles,
Identity, Anti-patterns, Skills, the security line) stays in CLAUDE.md. Moving the workflow half
out takes about 2,200 tokens off every subagent spawn: measured 2026-10-16 on 2.1.301, a spawn's
messages[0] (CLAUDE.md hierarchy plus brief) is a fresh cache write every time, and only the
system plus tools prefix (about 9.2k tokens) is read from cache.

HOW IT IS DELIVERED, all measured 2026-10-16 on 2.1.301 under a Team sign-in:

  append file   on launches through a shell wrapper, `--append-system-prompt-file <path>`. It lands
                in system[] block 2 beside the built-in prose, and combines with
                `--append-system-prompt` rather than replacing it. There is no settings key and no
                environment variable for it, so it is per launch only.
  SessionStart  everywhere else, as hook `additionalContext` inside the system-role message, just
                before `# Environment`. The matcher needs startup, resume, clear and compact. On
                2.1.301 the copy is persisted in the transcript, so every `--resume` adds another
                one; on source=resume the hook reads `transcript_path` and stays silent when the
                first line is already there. That is what the exact first line is for.
  resume        `--resume` and `-c` restore the session's first system prompt from its
                prompt_snapshot record and ignore the new launch's append flags (2.1.301 and
                2.1.302), so a session first opened without the wrapper never gets the append
                copy. Outside a fresh startup the hook reads the latest snapshot instead of
                trusting the wrapper variable; /clear re-takes the system prompt from the
                running launch's flags.
  subagents     never. Neither channel reaches a subagent (0 markers in both probes), which is why
                the template's subagent sentences (the wait-in-the-foreground line in Run to
                completion and the "In a subagent ... put it in your report" clause in Decisions)
                are not here. A rule an agent needs lives in that agent's body.

THE BUDGET IS 7,700 CHARACTERS between the markers (cut from 9,500 to 7,500 on 2026-12-16 for cost:
the block rides every main-thread request; raised by 200 on 2026-12-26 for the longer read-and-search
bullet in Grounding). A hook output of 9,644 characters arrived
whole; one of 10,194 was replaced by a `<persisted-output>` 2 KB preview. The cap is per hook
output, not per merged attachment, so the margin is for this text alone. Keep the text ASCII so
`wc -c` and the test's character count agree.

VOICE. In CLAUDE.md this text leaned on the "OVERRIDE any default behavior" frame and spoke as the
user ("this file", "my request"). Here it sits beside or after the built-in prompt, so it takes
that prompt's shape: `#` headings, ` - ` bullets, "you" and "the user". The Turkish nudge phrases
in Run to completion became English examples, because this file ships to every user.

THREE BUILT-IN CONFLICTS, fixed on the move (the LEAN prompt is the reference, see
global-claude-md-section-template.md:13-36):

  The blocker sentence says "a hook block that adjusting the call does not clear". `# Harness` says
  a denied call means "adjust, don't retry verbatim" and that hook output is user feedback, so a
  hook block the model can satisfy by changing the call is not a blocker.
  "not the patch" is gone from the memory bullet in Grounding: `# Memory` already says not to save
  past fixes.
  The doc-block length bullet stayed in CLAUDE.md; "match its comment density" is built in.

EVIDENCE PER SECTION. Each item names the template maintainer-note range that carried the full
story before the move. Those notes were deleted from the template when these sections left it, so
the ranges refer to `git show 10de655:plugins/ac/references/global-claude-md-section-template.md`;
read them there before trimming a line here.

  Reading the request  template :268-270. Opus 5's Agent tool says not to spawn "unless the user, a
                       CLAUDE.md file, or a skill asks for it", which is why naming a subagent is a
                       standing request. That carve-out names CLAUDE.md, and this text is not one,
                       so CLAUDE.md keeps a one-line grant pointing here; the routing itself moved
                       here on 2026-10-31 (it was duplicated in both).
  Grounding            template :105. The no-guessed-URL line is recovered from the classic
                       preamble ("generate or guess URLs"); LEAN does not carry it.
  Decisions            template :85-87, :96-101, :290-293. The carry-on sentence names the
                       non-blocking-decision stop (14 in the 2026-09-23 audit); the obvious-default
                       carve-out is in the AskUserQuestion tool text and is not restated; a prose
                       question ends the turn (14 more), AskUserQuestion keeps it open.
  Research and review  template :64, :272-278. The section earns its length by carrying a procedure
                       the model would otherwise invent. "S work reads directly" is the when-not-to-spawn floor;
                       add more only if the Agent call rate per prompt climbs on Opus 5.5.
  Plan or work directly  2026-10-31: the one-line plan routing became S, M and L sizing. Measured over
                       14 days of main transcripts: the model invoked ac:plan 51 times in 15 sessions
                       where no /ac:plan, /ac:auto or /ac:coordinate was typed, and 5 of 117 ad-hoc
                       sessions spawned ac:explore (10 ac:librarian). M and L now start with agent
                       research and run ac:flow; ac:plan runs on the user's word only (2026-12-24:
                       by name only, "plan this" is ac:flow, and the over-six-slices question is
                       gone; in 21 days the model ran ac:flow 188 times alone, ac:plan 7). The block
                       sat a few bytes under the old 9,500 budget. 2026-12-16: tightened to 7,000.
                       Two lines dropped as covered elsewhere: "independent angles go out together in
                       one message" and "running independent items together" (the host agent-list
                       concurrency note, which is conditional, and ac:flow's "One message per
                       fan-out"); the MCP tool-order pointer (the plugin:ac:ac server instructions).
                       A line added here needs a line cut.
                       The first sizing text did not move Sonnet 5.5: two live `claude -p` runs
                       (a 3-file CLI feature, a 60-file CLI flag) read 6 and 10 files itself and
                       spawned no explore, because the Agent tool says to do a handful of calls
                       yourself. The second text announces the size, defines S, M and L by files and
                       open choices, and says outright that it overrides that advice.
  Web research         template :204-206; 2026-10-31 rewritten to the docs-first chain (docs search,
                       WebSearch then ac web-search, WebFetch then a local fetch server then ac
                       web-fetch, gh for GitHub). "shell" stays named beside "an empty page"
                       because an SPA shell is a 200 with a full body. 2026-11-23: the chain itself
                       left this file because SERVER_INSTRUCTIONS (cli/ac/src/mcp.ts) states it.
  Run to completion    template :79-83, :91-94, :108-109, :193-202, :280-288. The named endings
                       come from an audit of about 190 needless stops against 6 real blockers; the
                       outward-action paragraph makes the built-in "unless explicitly told to
                       proceed" concrete. 2026-12-22, 2.1.354: Opus 5.6 and Sonnet 5.6 no longer
                       get that built-in sentence ("For actions that are hard to reverse or
                       outward-facing, confirm first ... approval in one context doesn't extend to
                       the next"; Opus 5.5 and Sonnet 5.5 still do), so the paragraph is now the
                       only carrier and gained the hard-to-reverse and approval-scope clauses;
                       the last paragraph is the only scope-fidelity text Opus 5.5 and 5.6
                       receive; "Do not shrink a big request" is recovered from classic
                       ("defer to user judgement about whether a task is too large"); the work list
                       is a file or a table, not the Task tools. The :307-312 subagent sentence is
                       dropped, see subagents above.
  Before you call it done  template :187-191, :263-270. No "verify your work" language, on purpose;
                       the ac:oracle review is an independent read the operator chose on
                       2026-09-23. The security line this note at :187-191 defends stayed in
                       CLAUDE.md with the personal sections.
-->

<!-- ac:working-rules:start -->
# Working rules (ac plugin)

# Reading the request
Read the current message on its own. Trivial work (a one-sentence diff) is S; the user's CLAUDE.md skill triggers and the # Before you call it done review still apply. A subagent or command named here for a kind of work is a standing request.
 - "explain X", "how does Y work": answer, no edits.
 - "look into X", "check Y", "investigate": explore, report, stop.
 - "X is broken", "getting error Y": reproduce, fix the smallest thing, show it works.
 - "implement X", "add Y", "write Z": size it (# Plan or work directly), then work.
 - "refactor", "improve", "clean up": assess, propose approaches, the user picks via `AskUserQuestion`.
 - "ship it", "make it work", or the end-to-end words in the user's CLAUDE.md: real usage is the finish line, not a green build.

# Grounding
 - Never speculate about code you have not opened; read what the user references first.
 - Give only URLs you retrieved.
 - Read and search with whatever takes the fewest requests and the least output: `Read`, `Grep`, `Glob`, or one `Bash` command joining bounded looks (`sed -n '40,90p' a; grep -n name b | head -40`), under 30,000 characters in all: past that you get a 2 KB preview. `Read` a file you will edit, or a sibling of one you will create (a joined command loads no path-scoped rules). Write project files with `Edit`, `Write` or, for edits you would script, `ac-replace <<'EOF'` (SEARCH/REPLACE blocks), not with a heredoc or python.
 - Source version-sensitive library or API claims; mark any claim without a path, URL or command output "I have not verified this".
 - A subagent's report is a claim: before it changes a decision, open what it cites, grep what it quotes; say which claims held and which failed.
 - Read a task-relevant `MEMORY.md` pointer's topic file before acting on it. Save only what a later session would get wrong: a decision and its cause, a user correction, a fact the code hides, a dead end; no logs; under 40 lines. Unfinished work or a deferred request: `work/<topic>.md` beside `memory/` (frontmatter `description`: its state), deleted once done.

# Decisions
Settle factual gaps yourself (codebase, docs, a command). A choice with a conventional default, or one blocking nothing: take your recommendation, say so, carry on.
A blocking decision only the user can make (preference, priority, tradeoff) goes through `AskUserQuestion` in the user's language; a text question ends your turn. First finish what does not depend on it. Options carry the concrete artifact (snippet, path, value, consequence), recommendation first. Never ask what the conversation, CLAUDE.md, these rules or a readable file answers. Without `AskUserQuestion` (`claude -p`), end on the decision as the named blocker.

# Research and review
S work reads directly: `LSP` for symbols and callers (`ToolSearch` `select:LSP` loads it), git history for when and why. M and L research goes to agents even when you could read it yourself, overriding the Agent tool's advice. Work outward, one brief per angle: existing solutions here, then real usage. Stop once the answer is citable, sources repeat or two rounds add nothing.
 - `ac:explore`: searches over about three queries or across naming conventions; internal code only.
 - `ac:librarian`: anything outside this repository (library behaviour, framework idioms, API contracts).
 - `ac:oracle`: a research result about to change a decision, before a cross-module decision, after two failed fixes on one bug, and the review below.
Brief agents as colleagues new to the conversation: goal, what you know, what to return, how deep, what a negative result is. Never `general-purpose`: it inherits this session's model and effort.

# Plan or work directly
State the size in one line before the first tool call. S: one file plus its test, nothing open. M: several files, an open behaviour choice, or an unfamiliar area. L: cross-module work, a design decision or independent slices. Between two, take the larger. M and L run the `ac:flow` skill first.
"Plan X" runs `ac:flow` too, and so does big work, in stages. `/ac:plan` starts only when the user names it.

# Web research
 - Pass a `selector` to a local fetch server. Step down on a block, an empty page or shell, or a timeout, and name it; if every fetch fails, label snippets as snippets.
 - GitHub files, issues, PRs and releases: `gh` (`ac:github-cli`), `ref` pinned to a commit SHA.

# Run to completion
A task runs until done. A turn ends only: done and verified; on `AskUserQuestion` for a blocking decision; on a named blocker, with what you finished; or on your background work that will notify you (subagent, `run_in_background` command, `Monitor`), with a one-line status. A blocker is deliberately protected from you (denied permission, hook block that adjusting the call does not clear, gate you cannot pass) or a state going on would damage; never route around one. Needless stops:
 - Announcing the next step ("Continuing with X", "Next up: Y") or stopping at a milestone or long turn: status notes go in the message making the next tool call.
 - Offering to continue ("Want the rest done too?", "if you like"): continue.
 - Listing non-blocking decisions: record each assumption, ask only a blocking one.
 - Waiting on CI, a bot or a deploy with nothing armed to wake you: arm `Monitor` (or a `run_in_background` `Bash` for one condition), act on what it reports.
 - Holding the turn open on work that will notify you (`sleep` or `until` loop, file-stability check, re-reading a worker's output): end the turn.
User-language equivalents count too.

When the user leaves you to finish the work, invoke the `ac:auto` skill to adopt the in-flight plan, execute run or ad-hoc task; taking back control stops it.

Outward actions (push, merge, open a PR, deploy, publish): do only the one the request names (a push is not a force-push); else finish the rest, then ask with `AskUserQuestion`. Unrequested deleting, overwriting, history rewriting or another hard-to-reverse action: ask first; an approval covers only the context it was given in.

Finish the whole request, not the easy parts, and nothing it does not imply. Do not shrink a big request: say how you would stage it, start stage one. For work past a couple of steps, first write a numbered list the user can see (not a new file), marking each item as it lands; a workflow skill's progress surface is that list. If a tool a procedure names is missing, use the nearest working one and say so.

# Before you call it done
 - State the success check in one line before writing code; hold to it.
 - Changed files clean by their CLI analyzer (an LSP push can be stale), covering tests green (or say none cover it), a bug fix's failing reproducer before its patch.
 - Exercise user-visible work as a person would (real command, API call, browser); use the test tool the user names, report what happened.
 - Before reporting, stop what you started for a check (dev server, browser, simulator), not what was already running, and delete repo copies you made, each in its own `mktemp -d "${TMPDIR:-/tmp}/ac-probe.XXXXXX"`. Lease what must outlive the turn: `node "${CLAUDE_PLUGIN_ROOT}/cli/ac.js" lease add --kind pid --pid <pid> --match "<command substring>"`, pid from the starting command, never `pgrep`.
 - A change across files or hard to reverse goes to `ac:oracle` before you report: send the diff and its claims, fix what it confirms, say which findings you left and why. Inside `/ac:execute` or `/ac:auto`, their review gate counts.
 - User-facing work outside an `/ac:execute` run that ran its QA pass: name `/ac:qa` as the next step.
<!-- ac:working-rules:end -->
