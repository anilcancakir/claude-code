"""Kiro PreToolUse hook on execute_bash: a shell read that would skip a project rule goes back to read_file once.

`ac kiro-sync` turns each path-scoped `.claude/rules` file into a `fileMatch` steering file, and Kiro attaches one
only when a matching file passes through its file tools. The auto model reads mostly with `sed -n`, `cat`, `head`
and `tail` (kodizm, 12-21: 1850 execute_bash calls against 68 read_file), so those rules never loaded. This hook
denies a shell read of an existing file when a rule covering it has not been named in this session yet, so the
next read goes through read_file and the rule attaches; each rule is named once per session, so a broad rule
costs one denial, not one per file. Edits (`sed -i`), searches, reads no new rule covers and a repeated read pass
untouched; the user ruled out a general Bash read guard (12-19). Prints nothing (no opinion) unless it denies.
"""

from __future__ import annotations

import json
import os
import re
import shlex
import sys
import tempfile
from pathlib import PurePosixPath

READERS = {
    "cat",
    "head",
    "tail",
    "sed",
    "nl",
    "less",
    "more",
    "bat",
}
SEPARATORS = {
    ";",
    "&&",
    "||",
    "|",
    "|&",
    "&",
    "(",
    ")",
}
REDIRECTS = {
    ">",
    ">>",
    "<",
    "<<",
    "<<<",
    ">&",
    "&>",
    "&>>",
    "<&",
    ">|",
}
# Options that take the next token as their value; `-n` is one for head and tail but a flag for sed.
OPTIONS_WITH_VALUE = {
    "head": {"-n", "-c", "--lines", "--bytes"},
    "tail": {"-n", "-c", "--lines", "--bytes"},
    "sed": {"-e", "-f", "-l", "--expression", "--file"},
}
SED_SCRIPT_OPTIONS = {"-e", "-f", "--expression", "--file"}
HEREDOC = re.compile(r"(?<!<)<<(?!<)-?\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1")
BRACES = re.compile(r"\{([^{}]*)\}")
STEERING = os.path.join(".kiro", "steering")


def strip_heredocs(command: str) -> str:
    """Drop heredoc bodies: they are data, and an apostrophe in them would make shlex fail."""
    kept: list[str] = []
    pending: list[str] = []
    for line in command.split("\n"):
        if pending:
            if line.strip() == pending[0]:
                pending.pop(0)
            continue
        kept.append(line)
        pending.extend(match.group(2) for match in HEREDOC.finditer(line))

    return "\n".join(kept)


def segments(command: str) -> list[list[str]]:
    """Split a shell command into simple commands with redirections removed; ValueError when shlex cannot."""
    lexer = shlex.shlex(strip_heredocs(command).replace("\n", " ; "), posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    result: list[list[str]] = [[]]
    skip_next = False
    for token in lexer:
        if skip_next:
            skip_next = False
            continue
        if token in SEPARATORS:
            result.append([])
        elif token in REDIRECTS:
            skip_next = True
            if result[-1] and result[-1][-1].isdigit():
                result[-1].pop()
        else:
            result[-1].append(token)

    return [segment for segment in result if segment]


def read_files(tokens: list[str]) -> list[str]:
    """The file operands of a reader invocation, or [] when it is not a plain read (`sed -i` edits in place)."""
    name = os.path.basename(tokens[0])
    if name not in READERS:
        return []
    args = tokens[1:]
    if name == "sed" and any(arg.startswith("--in-place") or re.fullmatch(r"-[a-zA-Z]*i.*", arg) for arg in args):
        return []

    # 1. Drop options and their values; sed's first operand is its script unless -e or -f supplied one.
    operands: list[str] = []
    script_given = False
    with_value = OPTIONS_WITH_VALUE.get(name, set())
    rest = iter(args)
    for arg in rest:
        if arg in with_value:
            script_given = script_given or arg in SED_SCRIPT_OPTIONS
            next(rest, None)
        elif arg.startswith("-") and len(arg) > 1:
            continue
        else:
            operands.append(arg)
    if name == "sed" and not script_given:
        operands = operands[1:]

    return operands


def expand_braces(pattern: str) -> list[str]:
    match = BRACES.search(pattern)
    if match is None:
        return [pattern]
    head, tail = pattern[:match.start()], pattern[match.end():]

    return [expanded for option in match.group(1).split(",") for expanded in expand_braces(head + option + tail)]


def load_rules(root: str) -> list[tuple[str, list[str]]]:
    """(steering file, patterns) for every fileMatch steering file kiro-sync generated under root."""
    directory = os.path.join(root, STEERING)
    rules: list[tuple[str, list[str]]] = []
    for entry in sorted(os.listdir(directory)):
        if not (entry.startswith("claude-") and entry.endswith(".md")):
            continue
        with open(os.path.join(directory, entry), encoding="utf-8") as handle:
            head = handle.read(8192)
        if "\ninclusion: fileMatch\n" not in head.split("\n---", 1)[0] + "\n":
            continue
        line = next((l for l in head.split("\n") if l.startswith("fileMatchPattern:")), "")
        value = line.partition(":")[2].strip()
        try:
            parsed = json.loads(value)
        except json.JSONDecodeError:
            parsed = value.strip("'\"")
        patterns = parsed if isinstance(parsed, list) else [parsed]
        expanded = [p for pattern in patterns if isinstance(pattern, str) and pattern for p in expand_braces(pattern)]
        if expanded:
            rules.append((entry, expanded))

    return rules


def project_root(cwd: str) -> str | None:
    """The nearest directory at or above cwd that holds `.kiro/steering`."""
    current = os.path.abspath(cwd)
    while True:
        if os.path.isdir(os.path.join(current, STEERING)):
            return current
        parent = os.path.dirname(current)
        if parent == current:
            return None
        current = parent


def covering_rules(path: str, rules: list[tuple[str, list[str]]]) -> list[str]:
    candidate = PurePosixPath(path)

    return [entry for entry, patterns in rules if any(candidate.full_match(pattern) for pattern in patterns)]


def candidates(command: str, cwd: str) -> list[str]:
    """Absolute paths of the files the command reads with a reader, following `cd` the way the shell would."""
    found: list[str] = []
    for tokens in segments(command):
        if tokens[0] == "cd" and len(tokens) > 1:
            cwd = os.path.join(cwd, os.path.expanduser(tokens[1]))
            continue
        for operand in read_files(tokens):
            if "$" not in operand and "`" not in operand and "*" not in operand:
                found.append(os.path.normpath(os.path.join(cwd, os.path.expanduser(operand))))

    return found


def main() -> None:
    payload = json.load(sys.stdin)
    command = (payload.get("tool_input") or {}).get("command") or ""
    if not re.search(r"\b(?:cat|head|tail|sed|nl|less|more|bat)\b", command):
        return
    cwd = payload.get("cwd") or os.getcwd()
    root = project_root(cwd)
    if root is None:
        return
    try:
        paths = candidates(command, cwd)
    except ValueError:
        return

    # 1. Map each read file inside the project to the rules that cover it.
    rules = load_rules(root)
    covered: dict[str, list[str]] = {}
    for path in paths:
        relative = os.path.relpath(path, root)
        if relative.startswith("..") or not os.path.isfile(path):
            continue
        names = covering_rules(relative, rules)
        if names:
            covered[relative] = names
    if not covered:
        return

    # 2. Deny only for rules not named yet in this session; repeating the same read passes.
    session = re.sub(r"[^A-Za-z0-9_-]", "", str(payload.get("session_id") or "")) or "unknown"
    state_file = os.path.join(tempfile.gettempdir(), f"kiro-rule-read-gate-{session}.json")
    try:
        with open(state_file, encoding="utf-8") as handle:
            seen = set(json.load(handle))
    except (FileNotFoundError, json.JSONDecodeError):
        seen = set()
    # One file per denial: a rule is marked named only for the file the model is told to reopen, so a rule
    # covering another file in the same command still gets its own turn.
    fresh = next(
        (
            (path, unseen)
            for path, names in covered.items()
            if (unseen := [name for name in names if f"{root}:{name}" not in seen])
        ),
        None,
    )
    if fresh is None:
        return
    path, names = fresh
    with open(state_file, "w", encoding="utf-8") as handle:
        json.dump(sorted(seen | {f"{root}:{name}" for name in names}), handle)

    reason = (
        f"Project rules cover {path} ({', '.join(names)}). Kiro attaches them only when the file goes through "
        "read_file, so open "
        "it with read_file (a line range is fine) and follow the rule. Each rule is named once per session; a "
        "repeated shell read passes."
    )
    print(json.dumps({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason,
        },
    }))


if __name__ == "__main__":
    # A failure here must not block the tool call: report it and give no opinion.
    try:
        main()
    except Exception as error:
        print(f"ac-rule-read-gate: no opinion, the gate failed: {error!r}", file=sys.stderr)
