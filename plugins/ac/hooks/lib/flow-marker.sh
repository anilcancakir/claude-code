# Sourced by session-start-plan-state.sh and precompact-run-state.sh: flow_marker_run <project_dir>
# <session_id> decides whether .ac/state/flow.json names an ac:flow run this session still owns, so
# the two hooks cannot disagree about which run is live.
#
# On success it returns 0 and sets FLOW_RUN_SLUG and FLOW_RUN_PLAN (the plan path as the marker wrote
# it, relative to the project dir). It returns non-zero, setting nothing, for a missing or malformed
# marker, a session_id that is not the given one, a slug or plan path outside [A-Za-z0-9._/-] (a plan
# path also may not be absolute or hold `..`), a started_at that is unparseable or 24 hours old or
# more (a crashed run leaves its marker behind), and a plan file that is not readable.
#
# Needs jq. A model-written local time with a trailing Z reads as up to 14h in the future (UTC+14 is
# the widest offset); that skew is accepted, as stop-guard-auto.sh does.

flow_marker_run() {
    FLOW_RUN_SLUG=""
    FLOW_RUN_PLAN=""
    _fm_marker="${1:-}/.ac/state/flow.json"
    [ -n "${1:-}" ] && [ -n "${2:-}" ] && [ -f "$_fm_marker" ] || return 1
    jq -e . "$_fm_marker" >/dev/null 2>&1 || return 1
    [ "$(jq -r '.session_id // empty' "$_fm_marker" 2>/dev/null)" = "$2" ] || return 1

    _fm_slug="$(jq -r '.slug // empty' "$_fm_marker" 2>/dev/null)"
    _fm_plan="$(jq -r '.plan // empty' "$_fm_marker" 2>/dev/null)"
    _fm_started="$(jq -r '.started_at // empty' "$_fm_marker" 2>/dev/null)"
    case "$_fm_slug" in '' | *[!A-Za-z0-9._-]*) return 1 ;; esac
    case "$_fm_plan" in '' | /* | *..* | *[!A-Za-z0-9._/-]*) return 1 ;; esac
    [ -n "$_fm_started" ] || return 1
    [ -f "$1/$_fm_plan" ] && [ -r "$1/$_fm_plan" ] || return 1

    _fm_epoch="$(date -u -d "$_fm_started" +%s 2>/dev/null)" \
        || _fm_epoch="$(date -u -j -f '%Y-%m-%dT%H:%M:%SZ' "$_fm_started" +%s 2>/dev/null)" \
        || return 1
    _fm_now="$(date -u +%s 2>/dev/null)" || return 1
    _fm_age=$((_fm_now - _fm_epoch))
    { [ "$_fm_age" -ge -50400 ] && [ "$_fm_age" -lt 86400 ]; } || return 1

    FLOW_RUN_SLUG="$_fm_slug"
    FLOW_RUN_PLAN="$_fm_plan"
    return 0
}
