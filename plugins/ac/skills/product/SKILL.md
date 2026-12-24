---
name: product
description: "Write a spec or PRD a coding agent can build from, out of this conversation or a new idea."
when_to_use: "Use when the user asks for a spec, PRD or roadmap in any language, above all after talking a feature through (\"write this up as a spec\"), or runs /ac:product with an idea; not for documenting code that already exists."
argument-hint: "[idea, or what to write up]"
effort: high
---

# /ac:product

Turns a discussion or an idea into one spec file that a coding agent with no other context can build from. The reader is a model in a fresh session: it was not in this conversation, it takes every line literally, and it fills each gap with a guess. So the spec carries what was decided and why, what to leave alone, and how to check each requirement.

Request: $ARGUMENTS

## Standing rules

These hold for the whole run and sit before the procedure so a compaction keeps them.

- Writes only the spec, `docs/ROADMAP.md` when the project has one or the user asked for one, and `.ac/product/<slug>/` (interview log and research). No application code, no commit, no push.
- What the user settled stays settled. Never ask it again, never soften it, and never add a requirement they did not raise as if it were theirs: a proposal of yours is marked as one.
- Read before asking. Never ask what the conversation, the repository, `PROJECT.md` or the research answers. Ask only a preference, a priority, a tradeoff or an outward action.
- Interview with `AskUserQuestion`: rounds of up to three questions on related decisions, each option carrying the concrete artifact and your recommendation first, in the user's language. In a session without that tool, end on the open decision as the named blocker.
- Agents are `ac:librarian` (anything external) and `ac:explore` (this repository), never `general-purpose`. Each brief names one angle, and all briefs of a phase go out in one message. Interactive sessions run them in the background: end the turn with a one-line status and continue on the notification.
- A research report is a claim. Open what it cites before it changes a decision, and mark what you could not verify as unverified in the spec.
- Write the spec in the language the project's docs already use, English by default. Talk to the user in their language.
- Start building only when the user's request also asked for the build; then hand the finished spec to `ac:flow`.

## 1. Pick the mode

- **From the conversation**, when this session has already talked the subject through. This is the usual case. Run phases 2, 4, 5, 6 and 7.
- **From an idea**, when there is little more than the request: run every phase. A repository with source files is a feature in an existing project; an empty directory is a new product.

Derive a kebab-case slug of at most six words and start `.ac/product/<slug>/interview.md`, the running log of every decision with who made it: `user`, `proposed, accepted`, or `open`.

## 2. Collect

**From the conversation.** Go through the whole discussion and log, in the user's own words: what they want and why, every decision, every number, name and example they gave, and everything they rejected with the reason, because a builder proposes the rejected idea again unless the spec says no. When the conversation was compacted, read the lost part back with the `search-history` tool instead of trusting the summary.

**From an idea.** State the request back in two sentences and name the one open question whose answer changes most what gets built.

**Both, in an existing repository.** Read the code the subject touches, directly or through one or two `ac:explore` briefs: the current behaviour, the data model, the patterns to follow, the tests. Where the discussion assumed something the code contradicts, that is an open decision for phase 4.

## 3. Feasibility (from an idea)

Run the checklist in `${CLAUDE_SKILL_DIR}/references/feasibility-and-interview.md` at the depth its "Pass depth by mode" section gives. Brief shape, one block per angle:

```
CONTEXT: why this research, one or two sentences
GOAL: the specific question to answer
DEPTH: quick | medium | thorough
BUDGET: explore: a pass count. librarian: a number of web searches, five is the working ceiling
DOWNSTREAM: how you will use the result
REQUEST: what to return, the format, what to skip
```

`DEPTH` and `BUDGET` are required; a blank field returns the thin default pass. `ac:librarian` does not read CLAUDE.md, so put anything the user told you to leave out of research into its brief. Market research follows the "Market checklist" in the same reference and is for a new product; a Low-confidence or no-go market goes to the user as a decision, and no number is invented.

Write the findings to `.ac/product/<slug>/feasibility.md`, one row per dimension with the evidence, its source and a go, no-go or unknown signal. A no-go on a core dimension stops the run: ask whether to change the scope, continue with the risk named, or drop the idea.

In the conversation mode run one brief only when a decision rests on an outside fact nobody checked.

## 4. Close the gaps

Sweep the coverage categories in the same reference (problem and users, outcome, scope and non-goals, journeys, data, integrations, edge cases and failure, look, rollout) against `interview.md`. A gap is worth a question when two answers would build different things. Ask those, following the interview protocol and its question lint; from an idea, start with its frame and stories. Every other gap takes your recommendation and goes into the spec as an assumption. Log each answer.

## 5. Write

Write the spec from `${CLAUDE_SKILL_DIR}/references/templates.md`, then read it once as the builder: a fresh session holding this file and the repository. Fix every place where it would have to guess, ask, or look for something said only in this conversation, and check the rules at the end of the templates file.

## 6. Review

With more than five requirements, or for a new product, send one `ac:oracle` the spec, `interview.md`, and `feasibility.md` when it exists. Ask for: a decision in the log the spec lost or changed, a requirement a builder could read two ways, one that cannot be checked, bundles said to be independent that touch the same paths, a claim about the code that is wrong. Fix what it confirms and say which findings you left and why.

## 7. Playback and hand off

Show the requirements in one line each, the build order, and apart from them what you proposed or assumed. Ask with `AskUserQuestion` whether to accept or which part to change; revise and ask again, at most twice. On acceptance set the spec's status to `accepted`.

Then print the path, the first line to type from the "Handoff" section of the templates file, and what stayed unverified. Say that nothing was committed. When the project has no `PROJECT.md`, name `ac:project-md-writer`; when the idea has a visual side, name `ac:designer`. Do not run them.

## References

| File | Read when |
|---|---|
| `${CLAUDE_SKILL_DIR}/references/feasibility-and-interview.md` | Phases 3 and 4 |
| `${CLAUDE_SKILL_DIR}/references/templates.md` | Phases 5 and 7 |
