#!/bin/sh
# PreCompact hook: tell the compaction summary to keep an ac run's state.
#
# A summary of a long run drops the file paths, slugs and step numbers the resuming model needs, and
# the user compacts by hand often. When this session owns an ac run (an ac:execute marker, ac:flow,
# ac:auto or ac:coordinate), print summary instructions: the four-part handoff shape and the run's
# state paths to keep verbatim. PreCompact stdout becomes extra summary instructions
# (https://code.claude.com/docs/en/hooks.md, "PreCompact output"; capped at 10,000 characters).
#
# Never blocks: exit 0 on every path, silent when no run is owned, inside a subagent, on a
# malformed payload and without jq.

set -u

command -v jq >/dev/null 2>&1 || exit 0

input="$(cat 2>/dev/null)" || exit 0
[ -n "$input" ] || exit 0
printf '%s' "$input" | jq -e . >/dev/null 2>&1 || exit 0
field() {
    printf '%s' "$input" | jq -r --arg key "$1" '.[$key] // empty' 2>/dev/null
}

[ -z "$(field agent_id)" ] || exit 0
hook_session="$(field session_id)"
[ -n "$hook_session" ] || exit 0

# The payload cwd follows a worktree, the stable root does not; take the first that holds run state.
project_dir=""
for _cand in "$(field cwd)" "${CLAUDE_PROJECT_DIR:-}"; do
    [ -n "$_cand" ] && [ -d "$_cand/.ac/state" ] || continue
    project_dir="$_cand"
    break
done
[ -n "$project_dir" ] || exit 0

markers_lib="$(dirname "$0")/lib/execute-markers.sh"
[ -r "$markers_lib" ] || exit 0
. "$markers_lib"

# Prints a marker field, or nothing for a marker that is unreadable or not valid JSON.
marker_field() {
    jq -r --arg key "$2" '.[$key] // empty' "$1" 2>/dev/null
}

# A slug lands in paths and in text handed to the model, so only the charset the skills write passes.
safe_slug() {
    case "$1" in '' | *[!A-Za-z0-9._-]*) return 1 ;; esac
    printf '%s' "$1"
}

# Usage: owned_marker <path>. Succeeds for a readable JSON marker whose session_id is this session's.
owned_marker() {
    [ -f "$1" ] && jq -e . "$1" >/dev/null 2>&1 && [ "$(marker_field "$1" session_id)" = "$hook_session" ]
}

runs=""
add_run() {
    runs="$runs
- $1"
}

# 1. ac:execute: one marker per plan, session-matched through the shared lib.
while IFS= read -r marker; do
    [ -n "$marker" ] || continue
    slug="$(exec_marker_slug "$marker")" || continue
    add_run "ac:execute $slug: marker .ac/state/execute/$slug.json, plan .ac/plans/$slug/plan.md"
done <<EOF
$(exec_owned_markers "$project_dir" "$hook_session")
EOF

# 2. ac:flow: owned, started under 24 hours ago (a crashed run leaves its marker behind), plan readable.
#    lib/flow-marker.sh decides, the same way for the SessionStart hook; an unreadable lib means no flow run.
flow_lib="$(dirname "$0")/lib/flow-marker.sh"
if [ -r "$flow_lib" ]; then
    . "$flow_lib"
    flow_marker_run "$project_dir" "$hook_session" \
        && add_run "ac:flow $FLOW_RUN_SLUG: marker .ac/state/flow.json, plan $FLOW_RUN_PLAN"
fi

# 3. ac:auto: owned marker; the decisions file defaults to the away directory the skill writes.
auto_marker="$project_dir/.ac/state/active-auto.json"
if owned_marker "$auto_marker"; then
    if slug="$(safe_slug "$(marker_field "$auto_marker" slug)")"; then
        decisions="$(marker_field "$auto_marker" decisions)"
        case "$decisions" in '' | /* | *..* | *[!A-Za-z0-9._/-]*) decisions=".ac/away/$slug/decisions.md" ;; esac
        add_run "ac:auto $slug: marker .ac/state/active-auto.json, decisions $decisions, \
criteria .ac/auto/$slug/criteria.md"
    fi
fi

# 4. ac:coordinate: owned marker; the run's state lives in its coord directory.
coord_marker="$project_dir/.ac/state/active-coordinate.json"
if owned_marker "$coord_marker"; then
    if slug="$(safe_slug "$(marker_field "$coord_marker" slug)")"; then
        add_run "ac:coordinate $slug: marker .ac/state/active-coordinate.json, state .ac/coord/$slug/"
    fi
fi

[ -n "$runs" ] || exit 0

text="An ac run is in progress in this session. Write the summary as a handoff for the model that resumes, in \
four parts: progress and decisions, constraints and user preferences, next steps, critical references. \
Keep every state file path, slug, agent id and step or slice number verbatim.

Active ac runs (paths relative to the project root):$runs"

# The instructions are meant to stay short; the cap keeps a checkout with many execute markers inside it.
printf '%s\n' "$text" | jq -Rrs '.[:1500]' 2>/dev/null
exit 0
