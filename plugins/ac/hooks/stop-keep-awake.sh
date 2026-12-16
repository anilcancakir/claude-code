#!/bin/sh
# Stop and SessionEnd hook: keep a Mac awake while a session waits on background work.
#
# Claude Code (measured on 2.1.345) runs `caffeinate -i -t 300` only while a turn is in progress
# and lets it go about 30 seconds after the turn ends, even when a background shell or subagent is
# still running. On AC power with `sleep 1` the Mac then idle-sleeps a minute later, and an
# /ac:execute, ac:flow or /ac:auto run that ended its turn to wait on its workers stalls until
# someone wakes the machine. A task-notification starts the next turn, so the gap is exactly the
# time between Stops that this hook can see.
#
# On a Stop whose payload counts in-flight work (lib/wake-count.jq in loose mode: subagents and any
# shell that is not a dev server or similar long-lived command), the hook replaces this session's
# assertion with a fresh detached `caffeinate -i -w <claude pid> -t <cap>`; on a Stop that counts
# nothing, an unreadable count, and SessionEnd, it stops it. `-i` only blocks idle system sleep:
# the display still sleeps and the screen can be locked. `-w` drops the assertion when the
# session's claude process exits. The cap (AC_KEEP_AWAKE_SECONDS, default six hours) restarts on
# every Stop that still counts work, so it bounds the time after the last such Stop: loose mode
# also counts a log follow and a recurring cron, and a session that keeps one alive and keeps
# taking turns keeps the Mac awake. Strict mode would miss `sleep`, `python x.py` and every other
# job off its finite list, and a miss costs the whole run. Closing a laptop lid sleeps the Mac
# regardless.
#
# The marker is ${TMPDIR:-/tmp}/ac-keep-awake/<session_id>.<owner pid>.pid, so two terminals that
# resumed one session id hold separate assertions. Before a signal, the pid it names must still be
# a caffeinate started by this hook (`/usr/bin/caffeinate -i -w <owner>`), so a recycled pid or
# Claude Code's own caffeinate is never killed.
#
# Fail open: no caffeinate (any OS but macOS), no jq, AC_KEEP_AWAKE=0, an unreadable payload or a
# session id that is not a plain token all exit 0 without touching anything.

set -u

[ "${AC_KEEP_AWAKE:-}" = "0" ] && exit 0
caffeinate=/usr/bin/caffeinate
[ -x "$caffeinate" ] || exit 0
command -v jq >/dev/null 2>&1 || exit 0

input="$(cat 2>/dev/null)" || exit 0
[ -n "$input" ] || input='{}'
event="$(printf '%s' "$input" | jq -r '.hook_event_name // empty' 2>/dev/null)" || exit 0
session="$(printf '%s' "$input" | jq -r '.session_id // empty' 2>/dev/null)" || exit 0

# The id becomes a file name, so it must start alphanumeric and stay a plain token.
case "$session" in '' | [!A-Za-z0-9]* | *[!A-Za-z0-9._-]*) exit 0 ;; esac

# The nearest claude ancestor owns the assertion: a binary run as `claude` or by path, a native
# install under .../claude/versions/<version>, or an npm install run through node. A hook started
# some other way (a test) binds it to its parent instead, which ends it no later.
owner_pid() {
    pid=$PPID
    depth=0
    while [ "$depth" -lt 6 ] && [ -n "$pid" ] && [ "$pid" -gt 1 ] 2>/dev/null; do
        args="$(ps -ww -o args= -p "$pid" 2>/dev/null)"
        case "${args%% *}" in
            claude | */claude | */claude/versions/*)
                printf '%s' "$pid"
                return 0
                ;;
        esac
        case "$args" in
            node\ *@anthropic-ai/claude-code/* | */node\ *@anthropic-ai/claude-code/*)
                printf '%s' "$pid"
                return 0
                ;;
        esac
        pid="$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ')"
        depth=$((depth + 1))
    done
    printf '%s' "$PPID"
}

owner="$(owner_pid)"
marker_dir="${TMPDIR:-/tmp}/ac-keep-awake"
marker="$marker_dir/$session.$owner.pid"

release() {
    [ -f "$marker" ] || return 0
    held="$(cat "$marker" 2>/dev/null)"
    rm -f "$marker"
    case "$held" in '' | *[!0-9]*) return 0 ;; esac
    case "$(ps -ww -o args= -p "$held" 2>/dev/null)" in
        "$caffeinate -i -w $owner "*) kill "$held" 2>/dev/null ;;
    esac
    return 0
}

case "$event" in
    SessionEnd)
        release
        exit 0
        ;;
    Stop) ;;
    *) exit 0 ;;
esac

# A count that cannot be read is treated as nothing in flight: Claude Code's own behaviour.
count="$(printf '%s' "$input" | jq -r --arg mode loose -f "$(dirname "$0")/lib/wake-count.jq" 2>/dev/null)"
release
case "$count" in '' | *[!0-9]*) exit 0 ;; esac
[ "$count" -gt 0 ] || exit 0

cap="${AC_KEEP_AWAKE_SECONDS:-21600}"
case "$cap" in '' | *[!0-9]* | 0) cap=21600 ;; esac

mkdir -p "$marker_dir" 2>/dev/null || exit 0
# From / so the assertion does not hold the user's repository open for hours.
(cd / && exec "$caffeinate" -i -w "$owner" -t "$cap" </dev/null >/dev/null 2>&1) &
printf '%s\n' "$!" >"$marker" 2>/dev/null

exit 0
