# Model Tier Evidence

The benchmarks, effort curves, prices and cost measurements behind the tier rules. The rules themselves, which is what
`/ac:plan` Stage 5 and `/ac:execute` Phase 1c read, live in `model-tiers.md`; this file is for whoever changes them,
so a run never needs to load it.

## Provenance and comparability

Read this before quoting a number. Not every cell carries the same weight.

- **Opus 5 and Sonnet 5 figures are primary and directly comparable.** SWE-bench Verified and SWE-bench Pro for both models appear as extractable text in their system cards, and Opus 5's card carries a cross-model comparison table, so the deltas below come from one document rather than two vendor posts written months apart.
- **Sonnet 5's FrontierBench v0.1 figure comes from the Opus 5 card, not its own.** The 17% appears in Opus 5's cross-model comparison. Sonnet 5's own card reports a different, Cognition-built benchmark ("FrontierCode v1", 38.8%), which is not the same measurement and must not be substituted for it.
- **Sonnet 5.5 figures come from its own card and share a table with Sonnet 5 and Opus 5.5.** That table (section 8.1) runs every model at `max` effort, averaged over five trials, so its three columns compare directly. It reports no SWE-bench Verified and no FrontierBench; FrontierCode v1.1 is a different, Cognition-built benchmark. Do not mix its Sonnet 5 figures (SWE-Bench Pro 63.2, FrontierCode Main 42.4) with the Opus 5 card's columns.
- **Secondary sources conflict and are not usable.** Third-party posts circulate 72.7% and 82.1% for Sonnet 5's SWE-bench Verified. The system card's 85.2% overrules them. Cite the system cards only.
- **Terminal-Bench is retired from this table.** The harness broke twice in one generation: Sonnet 5 was measured with mini-SWE-agent rather than Terminus-2, and Opus 5 dropped Terminal-Bench 2.1 entirely for FrontierBench v0.1. Pre-Sonnet-5 Terminus-2 scores are not comparable to anything here.
- **Haiku 4.5 has no SWE-bench Pro figure.** Anthropic's launch post confirms it was not run.
- **Haiku 5.5 publishes no SWE-bench figure.** Its announcement reports FrontierCode 1.1 Main 46.4% against Sonnet 5.5's 52.1% (xhigh) and Terminal-Bench 4.0 39.2% against Sonnet 5.5's 70.6% (Haiku 4.5 scores 0.0% there). The first extraction garbled the digits; a second fetch of the table on 2026-10-12 returned the same figures. Terminal-Bench 4.0 is a different harness from the retired Terminal-Bench figures above and is quoted only for this pair.

## Tier table

| Model | ID | SWE-bench Verified | SWE-bench Pro | FrontierBench v0.1 | Capability summary |
|-----------|---------------------------|--------------------|---------------|--------------------|--------------------|
| Opus 5.5 | claude-opus-5-5 | not reported | 89.9% | not reported (FrontierCode v1.1 Main 54.6% at medium; Opus 5 53.4%, each at its best effort) | The senior tier from 2.1.280 to 2.1.353; since 2.1.354 `opus` resolves to Opus 5.6 (see the 5.6 replay below). $4 / $20 per MTok, default effort `medium`, thinking always on. Its best FrontierCode score is at `medium`; scores dip above it because the benchmark penalizes out-of-scope changes. |
| Opus 5 | claude-opus-5 | 96.0% | 79.2% | 44.4% (xhigh) | Frontier agentic coding. Holds a ~16-point SWE-bench Pro lead and a 27-point FrontierBench lead over Sonnet 5, both measured against the same harness. 1M context, 128k output, five effort levels, thinking on by default. $5 / $25 per MTok. Cross-layer work, architecture, migrations. |
| Sonnet 5.5 | claude-sonnet-5-5 | not reported | 81.3% | not reported (FrontierCode v1.1 Main 52.1% at xhigh, 46.2% at max; Sonnet 5 42.4%, Opus 5.5 54.4%, all at max) | Both junior tiers from 2.1.284 to 2.1.353; since 2.1.354 `sonnet` resolves to Sonnet 5.6 (see the 5.6 replay below). $2 / $10 per MTok, the same base price as Sonnet 5; cache read $0.10 since 2026-10-07 (was $0.20). Default effort `medium` in Claude Code (`high` on the API), levels recalibrated against Sonnet 5, thinking cannot be turned off. Closes most of the SWE-Bench Pro gap to Opus 5.5 (8.6 points, against 26.7 for Sonnet 5). Adds unrequested tests, docs and small files at every effort, and checks in early at `low` / `medium` on long agentic work. |
| Sonnet 5 | claude-sonnet-5 | 85.2% | 63.2% | 17% | The speed-and-intelligence balance point, not a near-peer on the hardest cases. Strong on standard implementation and pattern application, reads broad context, avoids duplicating shared logic. 1M context, 128k output. $2 / $10 per MTok; the launch price became standard and the planned rise to $3 / $15 was cancelled. Standard implementation, pattern-following, refactor-with-pattern. |
| Haiku 5.5 | claude-haiku-5-5 | not reported | not reported | not reported (FrontierCode 1.1 Main 46.4% against Sonnet 5.5's 52.1% at xhigh; Terminal-Bench 4.0 39.2% against Sonnet 5.5's 70.6%) | The quick tier since 2.1.293 on the Anthropic API. $0.10 / $0.50 per MTok up to 100k-token prompts ($0.50 / $2.50 above), cache read $0.01, 1M context, 128K output. Effort `low` to `max`, default `medium`, adaptive thinking (a manual `budget_tokens` errors). Anthropic positions it as a subagent for coding work beside Opus 5.5 and Sonnet 5.5. Mechanical work, config, rename, scaffold, single-file fix, parallel fan-out. |
| Haiku 4.5 | claude-haiku-4-5-20251001 | 73.3% | not reported | not reported | The third-party fallback: the `haiku` alias target on Bedrock, Vertex, Foundry and Claude Platform on AWS. $1 / $5 per MTok, 200k context, 64k output. Does NOT support the `effort` parameter; scope its work through the briefing instead. |

Fable 5 (`claude-fable-5`) sits above Opus 5 on price but is not the senior tier here: on FrontierBench v0.1 Opus 5 scores 44.4% against Fable 5's 33.7%, at half the price and lower latency. Fable 5 also always runs thinking and can return `stop_reason: "refusal"` with HTTP 200, which the worker report contract does not handle. Reach for it only on explicit user request.

## Effort

Anthropic's published guidance is that tuning effort is often a better lever than switching models, and that most tasks should run at the model's default effort. Rather than restating their reasoning here, follow their two decision procedures directly:

- Model selection matrix, the efficiency-first and capability-first strategies, and the effort-before-model rule: https://platform.claude.com/docs/en/about-claude/models/choosing-a-model.md
- The Claude Code diagnostic for effort versus model, "did it not try hard enough, or did it not know enough": https://claude.com/blog/claude-model-and-effort-level-in-claude-code

The measured effort curve, from the Opus 5 system card section 8.5 on FrontierBench v0.1: `xhigh` 44.4%, `max` about 43% and within noise of `xhigh`, `high` 39% at 19% fewer output tokens, `low` 25% at 64% fewer. Two consequences: `max` buys nothing over `xhigh`, and effort moves a model about 5 points on this harness while the Opus-to-Sonnet gap on the same harness is 27.

Opus 5.5 moves the curve. Its system card (section 8.4) puts its best FrontierCode v1.1 score at `medium` (54.6% Main, 65.3% Extended), lower between `high` and `xhigh`, and 54.4% / 63.6% at `max`; Anthropic attributes the dip to the benchmark penalizing out-of-scope changes. A plan step with a fixed Files list is judged much the same way (an inference, not a measurement), which is why the senior worker runs 5.5 at `medium` rather than carrying Opus 5's `high`. Re-measure cost per step and review findings once a few dozen 5.5 senior runs exist.

Sonnet 5.5 recalibrates its levels too: "a level doesn't produce the same amount of thinking as the same level on Claude Sonnet 5", and Anthropic asks for a fresh sweep rather than a carried-over setting. Its published starting point is `medium` for well-specified agentic coding and `high` for harder or longer work. The system card's per-effort curve (FrontierCode v1.1 Main, Figure 8.4.A; values below `xhigh` read off the chart) argues for `high`: about 29% at `low`, 36.5% at `medium`, 49.4% at `high`, 52.1% at `xhigh` and 46.2% at `max`, with `high` spending roughly 1.7x the output tokens of `medium` and `xhigh` roughly 3.7x those of `high`. On the benchmark closest to a plan step with a fixed Files list, `medium` gives up about 13 points against `high`, so `junior` moved from `medium` to `high` on 2026-09-28 and now shares its model and effort with `junior-high`. Its per-step cost will rise from the measured $0.68; by the token ratio above, expect roughly $0.80 to $0.95 until real runs say otherwise. Whether `junior-high` should move to `xhigh` or fold into `junior` is open until those runs exist. At `xhigh` and `max` the model starts its own review rounds, with subagents where the harness offers them; neither junior tier goes above `high`, except the one same-tier retry below. Re-measure once a few dozen 5.5 junior runs exist: `ac cost --since <date>` prices each tier per run from the transcripts, and `ac plan-stats --since <date>` counts the `[RETRY]` rungs per tier and the `[REMEDIATION]` lines `/ac:execute` writes to `wisdom.md` (467 remediation lines across 226 executed plans, 2026-10-07 to 10-27, before `[RETRY]` and the `Review:` lines were recorded). Judge a tier or effort change on both, because a downgrade read off dollars alone looks free.

Per-spawn effort is a second lever beside the frontmatter value. The Agent tool only takes `effort` when a skill or command explicitly asks for it, so each place that passes one says so in its own body, and it overrides the agent's frontmatter for that one spawn. Setting `CLAUDE_CODE_EFFORT_LEVEL` to any value removes the parameter. `/ac:execute` step 2e uses it as a retry rung: a first attributed failure re-spawns the worker at the same tier with effort one step up (`quick` to `high`, `junior` and `junior-high` to `xhigh`); a second failure escalates one tier at default effort. `senior` gets no rung because Opus 5.5 scores best at `medium` (above). Research spawns map depth to effort in `${CLAUDE_SKILL_DIR}/references/research-fanout.md`.

This plugin's own contribution, which the vendor docs leave general, is the subagent-role-to-tier mapping in the `## Tiers` table of `model-tiers.md`.

## 5.6 replay: what senior buys

Measured 2026-12-23 and 24. Fourteen slices that had run on `senior` were replayed from their base commit in isolated clones, one run per arm, with the brief kept except for paths, publishing steps and two cuts in round 3 (gradient stops lost its second issue, theme hooks its signed-in state). Graded with the merged pull request's tests (the schema migration with the arms' tests run against each other) and by a blind `ac:oracle` (0 to 10). `senior` is Opus 5.6 at `medium`, `junior-high` is Sonnet 5.6 at `high`.

| Round | Slices | Opus score | Sonnet score | Opus cost | Sonnet cost |
|---|---|---|---|---|---|
| 1, hard work picked by hand | schema migration, auth answers, router and browser history (2), HTTP API, tooltip semantics | 8.33 | 6.25 | $12.42 | $7.42 |
| 2, fix or cause stated in the brief | focus restore, select trigger, team deletion findings, clear history | 8.63 | 7.25 | $6.16 | $2.93 |
| 3, picked from what the new rule sends to `junior-high` | percentage padding, checkbox focus, gradient stops, theme hooks | 8.38 | 7.88 | $10.38 | $5.62 |

- Round 2 refuted the first idea, that Sonnet is equal whenever the brief holds the answer. It tied on the select trigger and came close on focus restore, but scored 6.5 and 6 on team deletion and clear history, where it broke rules the brief stated: state left after a throw, and history cleared before the navigation applied. Rule 6 comes from those two.
- Round 1 was not uniform: browser history after a navigation tied at 7.
- Round 3 tested a draft of the rule on slices that had not shaped it; the shipped wording is tighter and was not replayed. The reviewer would not pay for the difference on three of four. On the fourth, Sonnet always drew a line that hosts without a theme should not see, where the brief contradicted itself.
- On the same slice Opus cost 1.4 to 2.3 times Sonnet. The gap between the tiers' averages in production ($5.22 against $1.05 a run since 2026-12-01) is mostly bigger slices.
- Opus at `low` on the round 1 slices scored 7.67 for $11.03, so a cheaper Opus rung saves about a tenth and was not added.
- Limits: one run per arm, fourteen slices, mostly Flutter packages, and one reviewer per slice. In round 3 a hook showed the reviewer the run's notes, with earlier results but not which letter was which model.

A reader with only the shipped rule and the briefs then sorted the same fourteen slices, and sixty other past senior slices:

| Sorted to | Replayed slices | Opus score | Sonnet score |
|---|---|---|---|
| `senior`, whole or one item | 7 | 8.36 | 6.36 |
| `junior-high` or `junior` | 7 | 8.50 | 7.64 |

- Two of the seven it sends down lost two points on Sonnet: the schema migration (9 against 7) and the tooltip semantics (8 against 6). These are accepted losses; a rule that catches them would catch most cross-file work again.
- Of the sixty, 32 lose `senior` altogether, 15 keep one item on it and 13 stay whole. That is a reader's sorting, not live routing: compare the real share with `ac cost` after a week of runs.

Before the change, `senior` took 165 of 213 plan workers from 2026-12-22 to 23 (77%), and 345 of 614 `ac:flow` workers from 2026-12-01 to 21 (56%).

## Why the criticality escalation costs what it does

Treat the escalation as a cost-asymmetry judgment rather than a measured one: no published benchmark isolates self-verification on security-critical code. What IS measured is the premium, and an earlier version of this rule had it wrong. It cited 1.67x, which is the input-price ratio between the two models, and assumed the rule would fire on the 1-3 critical steps a typical plan carries. Across 367 worker runs the real premium was **5.9x junior per step** at the Sonnet 5 and Opus 5 prices of the time, and is about **4.3x** at today's Sonnet 5.5 and Opus 5.5 prices on the same token counts; and across the 68 most recent plans criticality vocabulary was the largest single family behind senior assignment, with those plans putting half of all steps on senior against 35.7% before. The asymmetry is real but it is several times more expensive than the rule assumed, which is what the "decides, not touches" test above exists to correct.

## Why rule-none routes to junior-high

**`rule-none`: the residual category.** The rules are closed as written and known to be incomplete. Measured before rule 6 existed, across 289 senior justifications in the 68 most recent plans, 55% name no word from any of them, and the two largest families outside the set are irreversibility (21 mentions of "irreversible", "unrecoverable", "does not roll back") and atomicity or idempotency (13 for "idempotent", plus concurrency and races). Independent classification of a 23-step sample left 17% unresolvable by the six criticality surfaces: an entitlement quota that is neither authorization nor currency math, a recurring destructive delete that is not a migration, an untrusted-input merge that may or may not be deserialization.

Routing the residual to `junior-high` is deliberate: it is about 2.3x cheaper than `senior` per step and marks the step as borderline within the Sonnet 5.5 workers (both junior tiers run at `high`, so the tier is a signal, not a stronger worker), so an unmodelled risk parks somewhere proportionate instead of defaulting to the most expensive tier in the ladder. `senior` stays reserved for what the numbered rules actually name. If one family keeps recurring under `rule-none`, that is the signal to add a rule rather than to keep paying for the ambiguity.

## Measured cost per tier

| Tier | Worker subagent | Model | Effort | Runs | Turns | Output | Cache read | Cost per step |
|---|---|---|---|---|---|---|---|---|
| `quick` | `ac:plan-worker-quick` | `haiku` (Haiku 5.5) | medium | 7 (Haiku 4.5) | 14.3 (Haiku 4.5) | 5,858 (Haiku 4.5) | 0.6M (Haiku 4.5) | ~$0.09 (tokens measured on Haiku 4.5) |
| `junior` | `ac:plan-worker-junior` | `sonnet` (Sonnet 5.5) | high | 113 | 27.7 | 16,276 | 2.6M | ~$0.68 (measured at `medium`) |
| `junior-high` | `ac:plan-worker-junior-high` | `sonnet` (Sonnet 5.5) | high | 40 | 36.1 | 27,846 | 4.9M | ~$1.26 |
| `senior` | `ac:plan-worker-senior` | `opus` (Opus 5.5) | medium | 207 | 58.7 | 51,981 | 9.5M | ~$2.94 |

Measured across 367 real worker runs on 2026-09-03, from every `subagents/*.meta.json` on this machine, averaged per run. Cost per step applies published pricing (Haiku 4.5 $1 / $5, Sonnet 5.5 $2 / $10, Opus 5.5 $4 / $20, cache reads $0.10, $0.20 and $0.20) to the measured output and cache read; the quick row prices the Haiku 4.5 tokens it was measured on, not Haiku 5.5's $0.10 / $0.50. Sonnet 5.5's cache read fell to $0.10 on 2026-10-07; the column and the 1.9x, 2.3x and 4.3x ratios below still use the earlier $0.20 and were not recomputed. Haiku 5.5 has 7 `ac:plan-worker-quick` runs on this machine as of 2026-10-12 (7.9 tool calls on average, at inherited effort), too few to re-price the quick row. The tokens were measured on Sonnet 5 and on Opus 5 at `high`, before either 5.5 model ran these tiers, so re-measure once 5.5 runs accumulate; at the prices of the time the column read $0.09, $1.02, $1.89 and $6.05. Read it as an observational average rather than a controlled comparison: tiers draw different work by construction, so the column mixes tier effect with step difficulty.

The ladder is monotonic in cost, and the steps between rungs are large: junior-high is 1.9x junior (the heavier steps routed there, not a different worker), and senior is 2.3x junior-high and **4.3x junior** (5.9x at the prices of the time). That last ratio compares different steps; on the same step an unnecessary escalation costs 1.4 to 2.3 times (the 5.6 replay above).

An earlier version of this table reported the opposite, that junior-high cost more per step than senior, and built guidance on it ("before assigning junior-high, try junior with a tighter briefing"). That came from a single 14-step plan in which junior-high happened to draw the harder steps. The 367-run measurement reverses it: junior-high sits where the ladder says it should, between junior and senior, at well under half of senior's cost. Prefer it over senior for work that is heavier than junior and has no senior rule.

`junior-high` is sourced from rules 1 through 3: borderline coupling, borderline contextual work, and codebase-state escalation. It is where "this is heavier than junior but has no senior rule" goes, and it was what made the effort-before-model guidance actionable. With both junior tiers at `high` on Sonnet 5.5 it no longer adds effort; it stays as the borderline signal until a re-measure decides its level.

The criticality rule (rule 5) and the state rule (rule 6) do not route here; they land on `senior`. Effort moves Opus from 39% to 44.4% on FrontierBench v0.1, about 5 points, while the Opus-to-Sonnet gap on that same harness is 27 points. Effort is a within-model lever and cannot substitute for a cross-model gap on the surfaces rule 5 protects. Sonnet 5.5 narrows that gap (SWE-Bench Pro 81.3% against Opus 5.5's 89.9%, from one table), which lowers the stakes of a junior assignment but not the case for escalating a step that decides one of the six surfaces.

## Sources

- Claude Opus 5.5 system card (SWE-bench Pro 89.9%, FrontierCode v1.1 per-effort scores, section 8): https://www.anthropic.com/claude-opus-5-5-system-card

- Claude Sonnet 5.5 system card (SWE-Bench Pro 81.3% against Sonnet 5's 63.2% and Opus 5.5's 89.9% in one table, FrontierCode v1.1 per-effort scores, section 8): https://www-cdn.anthropic.com/870c8f525702625d2c62fc6dd04c857e3250bec1/Claude%20Sonnet%205.5%20System%20Card.pdf
- Prompting Claude Sonnet 5.5 (recalibrated effort, check-ins at `low` / `medium`, unrequested additions, review rounds at `xhigh` / `max`): https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5.md
- Claude Opus 5 system card (SWE-bench Verified 96.0%, SWE-bench Pro 79.2%, FrontierBench v0.1 44.4% plus the effort curve and the cross-model comparison carrying Sonnet 5's 17%): https://www-cdn.anthropic.com/c5fbac3f0b1280a933ebd26d3cb8bb9f5bdeaf48/Claude%20Opus%205%20System%20Card.pdf
- Claude Sonnet 5 system card (SWE-bench Verified 85.2%, SWE-bench Pro 63.2%): https://www-cdn.anthropic.com/480e0bb54327b9622282e9c39a83a4f490ed377e/Claude%20Sonnet%205%20System%20Card.pdf
- Introducing Claude Haiku 5.5 (FrontierCode 1.1 Main 46.4%, Terminal-Bench 4.0 39.2%, no SWE-bench published, Sonnet 5.5 cache read cut to $0.10 on 2026-10-07): https://www.anthropic.com/claude-haiku-5-5
- Claude Haiku 5.5 models overview (`claude-haiku-5-5`, pricing, 1M context, 128K output): https://platform.claude.com/docs/en/models/haiku-5-5/overview
- Prompting Claude Haiku 5.5 (start at `medium`, including agentic coding): https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-haiku-5-5.md
- Claude Code model configuration (`haiku` alias resolves to Haiku 5.5 on the Anthropic API since 2.1.293, Haiku 4.5 on Bedrock, Vertex, Foundry and Claude Platform on AWS): https://code.claude.com/docs/en/model-config.md
- Introducing Claude Haiku 4.5 (SWE-bench Verified 73.3%, SWE-bench Pro not run): https://www.anthropic.com/news/claude-haiku-4-5
- Choosing the right model (selection matrix, effort-before-model rule): https://platform.claude.com/docs/en/about-claude/models/choosing-a-model.md
- Choosing a Claude model and effort level in Claude Code (the try-harder versus know-more diagnostic): https://claude.com/blog/claude-model-and-effort-level-in-claude-code
- Models overview (context, output, effort support, pricing, latency labels): https://platform.claude.com/docs/en/about-claude/models/overview.md
- Effort (supported-model list, Haiku 5.5 present with default `medium`; Haiku 4.5 absent): https://platform.claude.com/docs/en/build-with-claude/effort.md
