#!/bin/sh
# Usage: sh agent-browser-setup.sh <absolute run dir> <run id>
#
# Writes <run dir>/agent-browser.json and the wrapper <run dir>/qa-browser, then prints the wrapper's path and
# the browser it will start. The wrapper pins the session and the config, so a QA run never depends on a
# shell variable that the next Bash call has lost, nor on a user's or project's own agent-browser.json.
# `S=<name> <run dir>/qa-browser ...` drives a second, separate browser of the same run.
# Exit 1 on a bad argument, 2 when agent-browser is not installed.
set -eu

run=${1:-}
id=${2:-}
case "$run" in
    /*) ;;
    *) echo "agent-browser-setup: the run dir must be an absolute path" >&2; exit 1 ;;
esac
# The run dir is written into double-quoted shell and JSON strings, the run id becomes a session name.
case "$run" in
    *[\"\\\$\`]*) echo "agent-browser-setup: unsupported character in the run dir" >&2; exit 1 ;;
esac
case "$id" in
    *[!A-Za-z0-9_-]*) echo "agent-browser-setup: a run id holds letters, digits, - and _ only" >&2; exit 1 ;;
esac
[ -d "$run" ] && [ -n "$id" ] || { echo "agent-browser-setup: need an existing run dir and a run id" >&2; exit 1; }
command -v agent-browser > /dev/null 2>&1 || { echo "agent-browser-setup: agent-browser is not installed" >&2; exit 2; }

# The newest headless shell Playwright downloaded; it needs about a quarter of full Chrome's memory.
shell_bin=$(find "$HOME/Library/Caches/ms-playwright" "$HOME/.cache/ms-playwright" -maxdepth 3 -type f \
    \( -name chrome-headless-shell -o -name headless_shell \) 2> /dev/null | sort -V | tail -n 1) || shell_bin=""

if [ -n "$shell_bin" ]; then
    printf '{"executablePath": "%s", "headed": false, "idleTimeout": "10m"}\n' "$shell_bin" > "$run/agent-browser.json"
else
    printf '{"headed": false, "idleTimeout": "10m"}\n' > "$run/agent-browser.json"
fi

{
    printf '#!/bin/sh\n'
    # The user's own variables override the config file: one could open a window, attach to their browser
    # (AGENT_BROWSER_CDP) or carry a profile into a case that must start fresh, so none of them gets through.
    printf '%s\n' 'for v in $(env | sed -n "s/^\(AGENT_BROWSER_[A-Z0-9_]*\)=.*/\1/p"); do unset "$v"; done'
    printf 'export AGENT_BROWSER_DEFAULT_TIMEOUT=8000\n'
    printf 'export AGENT_BROWSER_CONFIG="%s/agent-browser.json" AGENT_BROWSER_NO_VERSION_CHECK=1\n' "$run"
    printf 'exec agent-browser --session "%s${S:+-$S}" "$@"\n' "$id"
} > "$run/qa-browser"
chmod +x "$run/qa-browser"

printf '%s/qa-browser\nbrowser: %s\n' "$run" "${shell_bin:-the installed Chrome, headless}"
