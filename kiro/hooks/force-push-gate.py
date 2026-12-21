"""Kiro PreToolUse hook on execute_bash: a force push asks first only when it can land on a protected branch.

Kiro's permission globs cannot tell `git push -f origin feat/x` from `git push -f origin main`, and asking for
both stalled a rebase-then-push on a feature branch (cookrange, 2026-12-19), so the agents' permission rules
leave force pushes to this hook. Protected targets: main, master, develop, trunk, production, release/*, the
remote's default branch, --all, --mirror, --tags, wildcard refspecs, and any target the hook cannot work out.
Prints nothing (no opinion) for every other command. Kiro runs an `ask` as a denial in headless mode.
"""

import json
import os
import re
import shlex
import subprocess
import sys

PROTECTED = {
    "main",
    "master",
    "develop",
    "trunk",
    "production",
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
GIT_OPTIONS_WITH_VALUE = {
    "-C",
    "-c",
    "--git-dir",
    "--work-tree",
    "--namespace",
    "--exec-path",
}
PUSH_OPTIONS_WITH_VALUE = {
    "-o",
    "--push-option",
    "--repo",
    "--receive-pack",
    "--exec",
}
SHELLS = {
    "sh",
    "bash",
    "zsh",
    "dash",
}
HEREDOC = re.compile(r"(?<!<)<<(?!<)-?\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1")
VARIABLE = re.compile(r"\$(?:\{(\w+)\}|(\w+))")
UNKNOWN = "an unresolved branch"


def strip_heredocs(command: str) -> str:
    """Drop heredoc bodies: they are data, and an apostrophe in a commit message would make shlex fail."""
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
    """Split a shell command into simple commands, with heredoc bodies and redirections removed.

    Raises ValueError on input shlex cannot tokenise, such as an unbalanced quote.
    """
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


def expand(word: str, variables: dict[str, str]) -> str:
    """Expand `~` and `$NAME` from assignments earlier in the command, then the environment; `$(...)` stays."""
    def lookup(match: re.Match[str]) -> str:
        name = match.group(1) or match.group(2)
        return variables.get(name, os.environ.get(name, match.group(0)))

    return os.path.expanduser(VARIABLE.sub(lookup, word))


def git(cwd: str, *args: str) -> str:
    """Run a read-only git query in cwd; an empty string when it fails or hangs, which callers read as unknown."""
    try:
        completed = subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True, timeout=5)
    except subprocess.TimeoutExpired:
        return ""

    return completed.stdout.strip() if completed.returncode == 0 else ""


def current_branch(cwd: str) -> str:
    return git(cwd, "symbolic-ref", "--quiet", "--short", "HEAD") or UNKNOWN


def protected_targets(tokens: list[str], cwd: str, variables: dict[str, str]) -> list[str]:
    """The protected branches a `git ... push` invocation force-pushes to, or an empty list."""
    # 1. Find git past env assignments and wrappers, then its global options, which may move the repository.
    index = next((i for i, token in enumerate(tokens) if token == "git" or token.endswith("/git")), None)
    if index is None:
        return []
    index += 1
    while index < len(tokens) and tokens[index].startswith("-"):
        option = tokens[index]
        if option in GIT_OPTIONS_WITH_VALUE and index + 1 < len(tokens):
            if option == "-C":
                cwd = os.path.join(cwd, expand(tokens[index + 1], variables))
            index += 1
        index += 1
    if index >= len(tokens) or tokens[index] != "push":
        return []

    # 2. Split push arguments into flags and positionals (remote, then refspecs).
    force = False
    whole_namespace = False
    positionals: list[str] = []
    rest = iter(tokens[index + 1:])
    for arg in rest:
        if arg in PUSH_OPTIONS_WITH_VALUE:
            next(rest, None)
        elif arg.startswith("--"):
            # Git accepts any unambiguous prefix of a long option, such as --force-with for --force-with-lease.
            name = arg.split("=", 1)[0]
            prefix_of_force = any(full.startswith(name) for full in ("--force", "--force-with-lease"))
            force = force or (len(name) >= 7 and prefix_of_force)
            whole_namespace = whole_namespace or arg in ("--all", "--mirror", "--tags", "--branches")
        elif arg.startswith("-") and len(arg) > 1:
            force = force or "f" in arg[1:]
        else:
            positionals.append(arg)
    refspecs = positionals[1:]
    force = force or any(spec.startswith("+") for spec in refspecs)
    if not force:
        return []
    if whole_namespace:
        return ["every branch"]

    # 3. Resolve each destination branch; no refspec pushes the current branch, and a destination still holding
    #    `$` or a backtick after expansion is computed at run time, so it is unknown.
    remote = positionals[0] if positionals else "origin"
    default = git(cwd, "symbolic-ref", "--quiet", "--short", f"refs/remotes/{remote}/HEAD").split("/", 1)[-1]
    destinations = []
    for spec in refspecs or ["HEAD"]:
        spec = expand(spec.lstrip("+"), variables)
        destination = spec.split(":", 1)[1] if ":" in spec else spec
        if destination in ("", "HEAD", "@"):
            destination = current_branch(cwd) if destination else ""
        if "$" in destination or "`" in destination:
            destination = UNKNOWN
        destinations.append(destination.removeprefix("refs/heads/"))

    return [
        branch
        for branch in destinations
        if branch == UNKNOWN
        or "*" in branch
        or branch in PROTECTED
        or (default and branch == default)
        or branch.startswith("release/")
    ]


def ask(reason: str) -> None:
    print(json.dumps({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "ask",
            "permissionDecisionReason": reason,
        },
    }))


def check(command: str, cwd: str) -> list[str]:
    """Walk the simple commands in order, following `cd` and plain assignments the way the shell would.

    Raises ValueError when the command, or a script passed to `sh -c`, cannot be tokenised.
    """
    variables: dict[str, str] = {}
    targets: list[str] = []
    for tokens in segments(command):
        if all(re.fullmatch(r"\w+=.*", token) for token in tokens):
            for token in tokens:
                name, _, value = token.partition("=")
                variables[name] = value
        elif tokens[0] == "cd" and len(tokens) > 1:
            cwd = os.path.join(cwd, expand(tokens[1], variables))
        elif os.path.basename(tokens[0]) in SHELLS:
            flag = next((i for i, token in enumerate(tokens) if re.fullmatch(r"-[a-z]*c[a-z]*", token)), None)
            if flag is not None and flag + 1 < len(tokens):
                targets += check(tokens[flag + 1], cwd)
        else:
            targets += protected_targets(tokens, cwd, variables)

    return targets


def main() -> None:
    payload = json.load(sys.stdin)
    command = (payload.get("tool_input") or {}).get("command") or ""
    if not re.search(r"\bpush\b", command):
        return

    # An unparsable command that looks like a force push cannot be judged, so it asks.
    try:
        targets = check(command, payload.get("cwd") or os.getcwd())
    except ValueError as error:
        if re.search(r"push\b.*(\s-[a-zA-Z]*f|--force|\s\+)", command):
            ask(f"Force push in a command the gate could not parse ({error}); confirm the target branch.")
        return
    if targets:
        names = ", ".join(dict.fromkeys(targets))
        ask(f"Force push to {names}: a protected or unresolved branch. Feature branches need no prompt.")


if __name__ == "__main__":
    main()
