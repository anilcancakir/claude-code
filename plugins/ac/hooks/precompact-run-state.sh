#!/bin/sh
# PreCompact hook: bound the compaction summary, and tell it to keep an ac run's state.
#
# A compaction takes as long as its summary takes to write (about 350 characters a second), and Claude
# Code's own prompt asks for every user message and code section, the earlier summary's included, so each
# summary copied the one before it: one session went from 20,000 to 104,000 characters and from 59 to 308
# seconds. Every main-thread compaction therefore gets six capped sections; the caps add up to the total.
# Rules get the largest one, and limits on security and permission stay word for word, because replays lost
# the exceptions of a merged rule first. AC_COMPACT_SHAPE=0 leaves the sections to Claude Code. When this
# session owns an ac run (an ac:execute marker, ac:flow or ac:auto), its state paths follow either way.
#
# PreCompact stdout becomes extra summary instructions, for the summary Claude Code prepares in the
# background too (https://code.claude.com/docs/en/hooks.md, "PreCompact output"; capped at 10,000 characters).
#
# Never blocks: exit 0 on every path, silent inside a subagent, on a malformed payload and without jq.

set -u

command -v jq >/dev/null 2>&1 || exit 0

input="$(cat 2>/dev/null)" || exit 0
[ -n "$input" ] || exit 0
printf '%s' "$input" | jq -e . >/dev/null 2>&1 || exit 0
field() {
    printf '%s' "$input" | jq -r --arg key "$1" '.[$key] // empty' 2>/dev/null
}

[ -z "$(field agent_id)" ] || exit 0

# The shape comes first: whatever stops the search for runs below, the summary stays bounded.
[ "${AC_COMPACT_SHAPE:-}" = "0" ] || cat <<'EOF_SHAPE'
Write this summary fresh, as a handoff to the model that resumes. Do not copy the earlier summary forward whole: earlier ones did, and grew until writing one took minutes. The six sections below replace the sections and the thoroughness asked for above. Their limits are ceilings: skip a section with nothing in it, and keep the whole summary under 30,000 characters. Instructions typed for this compaction and a Compact Instructions section in CLAUDE.md win over everything below: what they ask for is kept, and whole where they say verbatim.

1. Now (up to 4,000 characters): the user's newest request in their words, what is half done, which checks ran on the current state and what each showed, the changed files not committed yet, and the next action.
2. Running (up to 3,000): each agent and background task by id, what it was asked, what to do with its report.
3. Rules from the user (up to 9,000): every standing rule, preference and limit, one line each. Carry over each entry of the earlier summary with its conditions, exceptions and exact values, because a rule that lost its condition is a different rule. Limits on security, privacy, permission and deleting (what must not be run, shown, sent, touched or passed to another agent or session, and what was approved) stay word for word and are never merged. Merge other duplicates and leave out the story behind a rule. Drop one only when the user withdrew it.
4. Open work (up to 5,000): each request or task not finished, with what was promised about it and the record still to be written.
5. Decisions and dead ends (up to 6,000): what is still in force and why in a few words, then what failed or misled and must not be tried again, tool traps included.
6. References (up to 3,000): the paths, ids, values and full commands the next steps use.

When it does not all fit, shorten References first, then Decisions, then Open work; Rules may use the room the others leave. Finished work gets one line only when something still depends on its result; when a plan, a note or git holds the rest, name it. The same goes for code, file contents, measurements and user messages already answered. A fact that is still needed and that no file holds stays in the summary. Where the earlier summary and newer messages disagree, the newer wins.
EOF_SHAPE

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

[ -n "$runs" ] || exit 0

text="
An ac run is in progress in this session. Keep every state file path, slug, agent id and step or slice \
number verbatim.

Active ac runs (paths relative to the project root):$runs"

# The list is meant to stay short; the cap keeps a checkout with many execute markers inside it.
printf '%s\n' "$text" | jq -Rrs '.[:1500]' 2>/dev/null
exit 0
