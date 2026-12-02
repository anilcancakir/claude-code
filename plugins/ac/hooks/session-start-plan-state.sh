#!/bin/sh
# SessionStart hook: surface ac plan state as resume context.
#
# Emits an additionalContext block describing each plan named by a marker under
# .ac/state/execute/<slug>.json: which plan it is, whether this session or another one owns the
# run, how many steps remain, the next unchecked step, and recent commits. Without a usable
# marker no plan is reported. On the `compact` source it also states what compaction
# did to the workflow skill bodies, because a re-attached skill keeps only its first 5,000
# tokens and both ac workflow bodies are far larger than that
# (https://code.claude.com/docs/en/skills.md).
#
# Everything here is phrased as factual statements about the repository, never as imperative
# instructions: https://code.claude.com/docs/en/hooks.md warns that out-of-band command phrasing
# in additionalContext can trip prompt-injection defenses and get surfaced to the user instead
# of read as context. Directives live in the skill bodies and in stop-guard.sh's `reason`
# field, which is the documented channel for them.
#
# An /ac:coordinate run whose marker this session owns adds its slug, phase and note after the plan
# block, and stands alone when no plan is in progress. On the compact source those coordinator
# lines also state the 5,000-token retention for the ac:coordinate body.
#
# An ac:flow run whose marker .ac/state/flow.json this session owns (under 24 hours old, plan file
# readable) adds one header line naming the plan, and on the compact source the plan itself, capped
# at 6,000 characters, since after a compaction the plan is the record of which slice comes next.
#
# Advisory only: prints nothing and exits 0 on any error or when no plan is in progress, so
# a broken scan never blocks a session start.

set -u

# jq parses both the payload and the marker; without it we cannot reason, so stay silent.
command -v jq >/dev/null 2>&1 || exit 0

input="$(cat 2>/dev/null)" || exit 0
source_kind="$(printf '%s' "$input" | jq -r '.source // empty' 2>/dev/null)"

# Resolve the tree that holds the .ac/ state. The payload cwd follows a worktree; the stable
# root deliberately does not (utils/hooks.ts:813-816: "getProjectRoot() is never updated when
# entering a worktree"), and every .ac/ path in the execute skill is cwd-relative. So probe
# the payload cwd first, fall back to the stable root, and only then to PWD.
payload_dir="$(printf '%s' "$input" | jq -r '.cwd // empty' 2>/dev/null)"
project_dir=""
for _cand in "$payload_dir" "${CLAUDE_PROJECT_DIR:-}"; do
    [ -n "$_cand" ] || continue
    if [ -e "$_cand/.ac/plans" ] || [ -e "$_cand/.ac/state/active-coordinate.json" ] \
        || [ -e "$_cand/.ac/state/flow.json" ]; then
        project_dir="$_cand"
        break
    fi
done
[ -n "$project_dir" ] || project_dir="${payload_dir:-${CLAUDE_PROJECT_DIR:-$PWD}}"

# 0. A live coordinator run this session owns. The slug names a directory in the note, so its
#    charset is checked before it is used; a marker that cannot be read or is not ours adds nothing.
coord_note=""
coord_marker="$project_dir/.ac/state/active-coordinate.json"
hook_session="$(printf '%s' "$input" | jq -r '.session_id // empty' 2>/dev/null)"
if [ -n "$hook_session" ] && [ -f "$coord_marker" ] && jq -e . "$coord_marker" >/dev/null 2>&1; then
    coord_session="$(jq -r '.session_id // empty' "$coord_marker" 2>/dev/null)"
    coord_slug="$(jq -r '.slug // empty' "$coord_marker" 2>/dev/null)"
    case "$coord_slug" in '' | *[!A-Za-z0-9._-]*) coord_slug="" ;; esac
    if [ "$coord_session" = "$hook_session" ] && [ -n "$coord_slug" ]; then
        coord_phase="$(jq -r '.phase // empty' "$coord_marker" 2>/dev/null)"
        coord_text="$(jq -r '.note // empty' "$coord_marker" 2>/dev/null)"
        coord_note="- Marker .ac/state/active-coordinate.json reports an /ac:coordinate run '$coord_slug' in phase ${coord_phase:-unknown}, owned by this session; its state lives in .ac/coord/$coord_slug/state.json."
        [ -n "$coord_text" ] && coord_note="$coord_note
- Coordinator marker note: $coord_text"
        [ "$source_kind" = "compact" ] && coord_note="$coord_note
- A re-attached skill keeps only its first 5,000 tokens, and the ac:coordinate body runs past that, so its later sections (the later lane-loop steps, gate, push and close, terminal branches) are no longer in context. Its opening Standing rules block is written to fit inside the surviving 5,000 and is the part you can still rely on. Re-invoking ac:coordinate restores its full body."
    fi
fi

# 0b. A live ac:flow run this session owns. The marker is trusted only while its session_id is ours,
#     its started_at is under 24 hours old and its plan file is readable inside the project
#     (lib/flow-marker.sh decides, so the PreCompact hook agrees); the plan content itself follows
#     on the compact source only, because after a compaction the plan is the one record of which
#     slice comes next. An unreadable lib means no flow note.
flow_note=""
flow_lib="$(dirname "$0")/lib/flow-marker.sh"
if [ -r "$flow_lib" ]; then
    . "$flow_lib"
    if flow_marker_run "$project_dir" "$hook_session"; then
        flow_note="Active ac:flow run $FLOW_RUN_SLUG: plan at $FLOW_RUN_PLAN; re-read it before acting, \
continue at the first slice whose Status is not done, unless the user has moved on since (then delete .ac/state/flow.json)."
        if [ "$source_kind" = "compact" ]; then
            flow_text="$(jq -Rrs 'if length > 6000
                then .[:6000] + "\n[plan cut at 6000 characters; read the file for the rest]" else . end' \
                "$project_dir/$FLOW_RUN_PLAN" 2>/dev/null)"
            [ -n "$flow_text" ] && flow_note="$flow_note
Plan content ($FLOW_RUN_PLAN):
$flow_text"
        fi
    fi
fi

emit() {
    jq -cn --arg c "$1" '{
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: $c
      }
    }'
    exit 0
}

# Where there is no plan to report, the coordinator and flow notes are all there is.
exit_without_plan() {
    [ -n "$coord_note" ] && emit "ac coordinator state for this repository:
$coord_note${flow_note:+
$flow_note}"
    [ -n "$flow_note" ] && emit "ac:flow state for this repository:
$flow_note"
    exit 0
}

plans_dir="$project_dir/.ac/plans"
[ -d "$plans_dir" ] || exit_without_plan

markers_lib="$(dirname "$0")/lib/execute-markers.sh"
[ -f "$markers_lib" ] || exit_without_plan
. "$markers_lib"

# 1. Identify the plans. Only a marker names an active run. A repository accumulates plan
#    directories run after run, so any scan for an unchecked step names an abandoned plan in
#    sessions that never ran it; without a usable marker there is no plan to report. Every
#    marker in the checkout is reported, each with whether this session owns it, because
#    several runs can share one checkout and the resuming session has to tell its own apart.
plans=""
while IFS= read -r marker; do
    [ -n "$marker" ] || continue
    jq -e . "$marker" >/dev/null 2>&1 || continue
    slug="$(exec_marker_slug "$marker")" || continue
    plan_file="$plans_dir/$slug/plan.md"
    [ -f "$plan_file" ] || continue

    # 2. Step counts straight from the plan file, which the execute skill treats as the
    #    authoritative record of what remains.
    unchecked="$(grep -c '^- \[ \] ' "$plan_file" 2>/dev/null || true)"
    checked="$(grep -c '^- \[x\] ' "$plan_file" 2>/dev/null || true)"
    case "$unchecked" in '' | *[!0-9]*) unchecked=0 ;; esac
    case "$checked" in '' | *[!0-9]*) checked=0 ;; esac
    total=$((unchecked + checked))
    [ "$total" -gt 0 ] || continue

    wave="$(jq -r '.current_wave // empty' "$marker" 2>/dev/null)"
    marker_note="$(jq -r '.note // empty' "$marker" 2>/dev/null)"
    owner="another session"
    [ -n "$hook_session" ] && [ "$(jq -r '.session_id // empty' "$marker" 2>/dev/null)" = "$hook_session" ] \
        && owner="this session"
    next_step="$(grep -m1 '^- \[ \] ' "$plan_file" 2>/dev/null | sed -E 's/^- \[ \] \*\*[^*]*\*\*: *//')"

    plans="$plans
- Active plan: $slug ($checked of $total steps checked, $unchecked unchecked).
- Authoritative step state lives in .ac/plans/$slug/plan.md, in its \`- [ ]\` checkboxes."
    if [ -n "$wave" ]; then
        plans="$plans
- Marker .ac/state/execute/$slug.json reports wave $wave, so an /ac:execute run was in flight; owned by $owner."
    else
        plans="$plans
- Marker .ac/state/execute/$slug.json is owned by $owner."
    fi
    [ -n "$marker_note" ] && plans="$plans
- Marker note: $marker_note"
    [ -n "$next_step" ] && plans="$plans
- First unchecked step: $next_step"
done <<EOF
$(exec_markers "$project_dir")
EOF
[ -n "$plans" ] || exit_without_plan

context="ac plan state for this repository:$plans"

# 3. Recent commits are a second, independent record of progress. Anthropic's
#    cwc-long-running-agents session ritual pairs its progress file with `git log` for the
#    same reason: a state file can drift, the history cannot.
if git -C "$project_dir" rev-parse --git-dir >/dev/null 2>&1; then
    log="$(git -C "$project_dir" log --oneline -5 2>/dev/null)"
    if [ -n "$log" ]; then
        context="$context
- Last 5 commits:
$(printf '%s\n' "$log" | sed 's/^/    /')"
    fi
fi

# 4. On the compact source, state what compaction did to the workflow skill bodies. Both are
#    well past the 5,000-token retention, so their loop bounds, terminal branches, and error
#    handling have left the context window.
if [ "$source_kind" = "compact" ]; then
    context="$context
- This session resumed from a compaction. Compaction is a routine event in the ac workflow and does not end a run: older turns are summarized and work continues from the plan file.
- A re-attached skill keeps only its first 5,000 tokens, and both the ac:plan and ac:execute bodies run well past that, so each one's later sections (loop bounds, terminal branches, error handling, deliver phase) are no longer in context. Their opening Standing rules block is written to fit inside the surviving 5,000 and is the part you can still rely on. Re-invoking the relevant skill restores its full body."
fi

[ -n "$coord_note" ] && context="$context
$coord_note"
[ -n "$flow_note" ] && context="$context
$flow_note"

emit "$context"
