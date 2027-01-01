"""Kiro Stop hook: an ac-main turn that changed several code files without an ac-oracle review works once more.

ac-main's body sends every code change across several files to ac-oracle before the report, yet the auto model
skipped it as "a small change" (live run 2026-12-21, kiro-cli 3.10.1): Kiro's server prompt tells it to stop
once validation passes and not to start reviews on its own, and prose alone did not outweigh that. Kiro
honours exit 1 from a Stop hook once per request, with stderr as the reason, so this cannot loop.

The segment checked runs from the user's last typed message (job notifications do not start one). It passes
when a subagent job is still running, when the segment invoked ac-oracle on something else than a plan, or when fewer than two code files
changed in it: uncommitted files modified since the message, plus files of commits made since. Docs (`*.md`,
`*.txt`, `*.rst`), `.ac/` and `.kiro/` do not count. Only ac-main sessions are gated; work done in another
checkout (a git worktree outside cwd) is not seen.

Fails open: a hook that crashed with exit 1 would send its traceback to the model as a reason to keep working,
so any unexpected error is printed to stderr and the turn ends normally.
"""

import datetime
import glob
import json
import os
import subprocess
import sys

DOC_SUFFIXES = (
    ".md",
    ".txt",
    ".rst",
)
IGNORED_DIRS = (
    ".ac/",
    ".kiro/",
)
GATED_AGENTS = {
    "ac-main",
}
# ac-flow opens the prompt of its plan review with these words; that review read no code yet.
PLAN_REVIEW = "plan review"


def session_dir(session: str) -> str | None:
    """The session's directory under the Kiro home, or None when Kiro has not written it."""
    home = os.environ.get("KIRO_HOME", os.path.expanduser("~/.kiro"))
    name = session if session.startswith("sess_") else f"sess_{session}"
    matches = glob.glob(os.path.join(home, "sessions", "*", name))

    return matches[0] if matches else None


def typed_by_user(record: dict) -> bool:
    payload = record.get("payload", {})
    if payload.get("type") != "user":
        return False
    kiro = payload.get("_meta", {}).get("kiro", {})
    content = payload.get("content")

    return (
        "notification" not in kiro
        and "syntheticUserMessageReason" not in kiro
        and not (isinstance(content, str) and content.startswith("[JOB NOTIFICATION]"))
    )


def work_reviewed(records: list[dict]) -> bool:
    """True when ac-oracle ran on the work. Kiro logs a subagent run as a `sub_agent_start` record, or as an
    `invoke_sub_agent` tool call when it runs as a background job; 3.10.1 wrote both shapes (live runs
    2026-12-20 and 12-21)."""
    for record in records:
        payload = record.get("payload", {})
        if payload.get("type") == "sub_agent_start":
            agent, prompt = payload.get("subAgentName"), payload.get("prompt")
        elif payload.get("type") == "tool_call" and payload.get("toolName") == "invoke_sub_agent":
            args = payload.get("args")
            if not isinstance(args, dict):
                continue
            agent, prompt = args.get("name"), args.get("prompt")
        else:
            continue
        if agent == "ac-oracle" and not str(prompt or "").lstrip("#* \n").lower().startswith(PLAN_REVIEW):
            return True

    return False


def git(cwd: str, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", cwd, *args],
        capture_output=True,
        text=True,
        timeout=5,
    )

    return result.stdout if result.returncode == 0 else ""


def counts(path: str) -> bool:
    return not path.endswith(DOC_SUFFIXES) and not path.startswith(IGNORED_DIRS)


def changed_code_files(cwd: str, since: float) -> list[str]:
    """Code files changed since `since` (epoch seconds), relative to the repository root."""
    root = git(cwd, "rev-parse", "--show-toplevel").strip()
    if not root:
        return []
    changed = set()

    # 1. Uncommitted files touched after the message; porcelain -z puts a rename's source after its target.
    entries = git(root, "status", "--porcelain", "-z", "--untracked-files=all").split("\0")
    for entry in entries:
        if len(entry) < 4 or entry[2] != " ":
            continue
        path = entry[3:]
        full = os.path.join(root, path)
        if os.path.exists(full) and os.path.getmtime(full) >= since:
            changed.add(path)

    # 2. Files of commits made after the message, which a commit hides from status.
    log = git(root, "log", f"--since=@{int(since)}", "--name-only", "--pretty=format:")
    changed.update(line for line in log.splitlines() if line)

    return sorted(path for path in changed if counts(path))


def main() -> None:
    payload = json.load(sys.stdin)
    if payload.get("running_jobs"):
        return
    cwd, session = payload.get("cwd"), payload.get("session_id")
    if not cwd or not session:
        return
    directory = session_dir(session)
    if directory is None:
        return
    with open(os.path.join(directory, "session.json"), encoding="utf-8") as handle:
        if json.load(handle).get("agentMode") not in GATED_AGENTS:
            return
    with open(os.path.join(directory, "messages.jsonl"), encoding="utf-8") as handle:
        records = [json.loads(line) for line in handle if line.strip()]

    starts = [index for index, record in enumerate(records) if typed_by_user(record)]
    if not starts:
        return
    segment = records[starts[-1]:]
    if work_reviewed(segment):
        return
    since = datetime.datetime.fromisoformat(segment[0]["timestamp"].replace("Z", "+00:00")).timestamp()
    files = changed_code_files(cwd, since)
    if len(files) < 2:
        return

    listed = ", ".join(files[:5]) + (f" and {len(files) - 5} more" if len(files) > 5 else "")
    sys.stderr.write(
        f"This request changed {len(files)} code files ({listed}) and no ac-oracle review of them ran. In this setup a "
        "code change across several files goes to ac-oracle before the report, a small one too. Dispatch "
        "ac-oracle now with the diff and the claims it rests on, end the turn with one line, and report after "
        "its notification, fixing what it confirms. If the user said to skip the review, say so in one line "
        "and end.\n"
    )
    sys.exit(1)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Reported, then exit 0: an exit 1 here would hand the traceback to the model as a reason to keep working.
        print(f"stop-oracle-gate: {error!r}", file=sys.stderr)
        sys.exit(0)
