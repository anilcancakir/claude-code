# Worker briefing for ac:flow

The briefing passed to `ac:plan-worker-quick`, `-junior`, `-junior-high` and `-senior` when `ac:flow` builds a slice. It is the six-section shape the worker bodies expect (the same one `/ac:execute` sends), cut down to what a slice has: the run's `plan.md` is the orchestrator's state, not the worker's, so the worker never reads it. A worker reads only this briefing, so a missing fact is a `[BRIEFING GAP]` and a wasted spawn.

Section names stay as written; the worker bodies refer to them by name. Write the Description once per slice from its goal and the research. Copy Files and Done when from the slice table without paraphrase, because a paraphrase can invert what is in or out of scope.

## Template

```markdown
## 1. TASK

**Your Assignment**: Slice <#>: <title>
**Overall Goal**: <the success check from phase 1, one sentence>

<what to produce and which existing pattern to apply, two or three sentences>

## 2. EXPECTED OUTCOME

**Files to Modify**: <the slice's Files>
**Done when**: <a checkable condition; a command and its expected result where one exists>
**QA**: <a command or scenario, or "None; Done when is the check">
**Capture evidence to**: none; paste the command output into your Verification block

## 3. REQUIRED TOOLS

Standard toolset; no additional tools required.

## 4. MUST DO

- You get no plan file. Everything you need is in this briefing; if something is missing, stop and report `[BRIEFING GAP]` with the missing block.
- Follow the CLAUDE.md conventions already in your context.
- <test directive, one of: "Write the failing test first, confirm it fails for the right reason, then implement" (a bug fix, or when CLAUDE.md asks for TDD) | "Write a test for the behaviour after you implement it" (new behaviour in a surface that has a test suite) | omit when the slice has no testable behaviour>
- Stop on an internal contradiction: if Description, Done when or QA cannot be met without breaking a Must NOT or a guardrail below, stop and report `[CONTRADICTION]` under Issues.
- Report each within-spec deviation under Deviations in the four-field format.
- After implementing, verify only what you touched: format check, lint and the CLI analyzer on your Files, and the tests of those files, in parallel. Never the full suite or a repo-wide lint; the orchestrator runs those. Confirm an LSP diagnostic with the CLI analyzer before you fix or dismiss it (`verification.md`; your agent body carries its path). Report the results in your Output Format.

## 5. MUST NOT DO

- Do not modify files outside the Files list.
- Do not add features beyond the Description.
- Do not skip or modify tests to make them pass.
- Do not add dependencies.
- <slice-specific exclusions, from the interview or the research>

## 6. CONTEXT

### Runtime Commands
<the touched-file format, lint, analyzer and related-test commands from CLAUDE.md, the manifests or `verification.md`>

### Wisdom from earlier waves
<what earlier workers or the research found that this slice should follow; omit the section when there is none>

### Dependencies
<the slices this one builds on and one line on what each produced; omit when none>

### Depth and negative results
Read the Files list and the references in full before changing anything. "I looked at X and Y and the pattern is not there" is a usable result and belongs under Issues; silence on a question this briefing asked is not.

### Pattern references
<each as `file_path:line_number` plus one line on what to follow there; an entry is an instruction to reuse the existing thing, not a hint>

### Codebase conventions
<naming, error handling, comment density, path aliases, test layout, as found in CLAUDE.md, the research and the files; verbatim, not summarised>

### Invariants to preserve
<the success check in one line, plus any behaviour this slice could break>

### Guardrails
- No scope inflation: changes touch only the listed files.
- No premature abstraction: a utility extraction needs three concrete callers.
- No copy-paste with slight variation.
- Comments only where the why is non-obvious; no decorative docstrings.
- No documentation bloat: no unrequested READMEs, no inline narration.
- No validation of trusted internal inputs.
- No backwards-compatibility shims unless the slice says so.
- Framework completeness: when the slice declares a controller, model, resource or component the framework expects in a known shape, the Files and Description cover every part the framework will invoke at runtime.
```

## Tier choice

| Tier | Model and effort | Pick when |
|---|---|---|
| `quick` | Haiku, medium | One file, mechanical, the edit is fully stated |
| `junior` | Sonnet, high | The default: one to three files, an existing pattern to apply |
| `junior-high` | Sonnet, high | Everything else that names no senior reason below, across layers and many files too: a bug whose cause is known, review findings, a specified feature, screens from an approved design, tests, docs, labelling |
| `senior` | Opus, medium | The slice has a senior reason |

Pick the lowest tier whose scope fits the slice. A senior slice carries its reason in the table's Tier cell, as one word plus the concrete thing that goes wrong (`senior, state: a second refresh spends the single-use token`). When you cannot name that thing after reading the work, the slice is `junior-high`. The reasons:

- `state`: the slice decides what is left when a step throws, is refused or half succeeds, or how state that outlives the call or the screen stays right: async order, concurrency, a cache, navigation or session history. Showing an error, or using a cache or navigation pattern the code already has, does not count.
- `risk`: the slice decides one of the six surfaces of rule 5 in `ac:plan`: authentication or authorization, money, cryptography, untrusted input reaching SQL, a shell or a path, file upload or deserialization, a destructive migration. Touching a file in that area does not count.
- `design`: an API or structure that later slices or other packages build on whose shape is still open, or a bug whose cause is unknown. One undecided default does not count.

A brief that spells the hazard out does not remove the reason. One such item in a bundle of any size is its own senior slice, run in order when it shares files with the rest, and the rest stays `junior-high`. File count, layer count, the word migration, the importance of the feature, and the fact that a review found the problem are not reasons.

Measured on 5.6 by replaying past senior slices (`model-tiers-evidence.md` in the `ac:plan` skill): Opus was better on most work with one of these reasons, close to equal on most work without one, and cost 1.4 to 2.3 times as much. A worker that reports a tier mismatch under Issues is a reason to retry on `senior` (from `quick`, on `junior`), not to widen the brief; `junior` to `junior-high` is the same worker.

## Continuation message

When the next slice depends on a finished worker's slice, touches the same files and fits the same tier, `SendMessage` that worker instead of spawning a fresh one. It keeps the files it read and the reasoning behind its edits, so the message is short:

```markdown
Next slice <#>: <title>, in the same files. Keep your earlier change.
Goal: <one or two sentences>
Files to Modify: <the slice's Files, verbatim from the table>
Done when: <verbatim from the table>
<test directive, as in section 4>
No longer holds from the earlier brief: <each Must NOT or guardrail this slice lifts, or "nothing">
Report in the same Output Format as before.
```

Name a lifted constraint explicitly: a continued worker still holds the earlier brief, and without the line it either refuses the change or makes it and reports a deviation.
