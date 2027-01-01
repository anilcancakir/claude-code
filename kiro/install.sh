#!/usr/bin/env bash
# Install the light ac port into Kiro CLI: agents, skills, global steering, the ac MCP server and settings.
# Re-runnable: everything it wrote last time and no longer produces is removed (manifest ac-light.json).
#
#   kiro/install.sh            install into ~/.kiro (KIRO_HOME overrides)
#   kiro/install.sh --dry-run  print what would change
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AC_ROOT="$(cd "$SRC/../plugins/ac" && pwd)"
KIRO_HOME="${KIRO_HOME:-$HOME/.kiro}"
CLAUDE_HOME="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
NODE="$(command -v node)"
DRY=""
[ "${1:-}" = "--dry-run" ] && DRY=1

# 1. The ac MCP server must be built, and every model id the agents pin must exist: Kiro falls back silently.
for bundle in ac.js replace.js; do
  [ -f "$AC_ROOT/cli/$bundle" ] || { echo "missing $AC_ROOT/cli/$bundle; run: cd cli/ac && bun run build" >&2; exit 1; }
done
MODELS="$(kiro-cli chat --list-models -f json)"

DRY="$DRY" SRC="$SRC" AC_ROOT="$AC_ROOT" KIRO_HOME="$KIRO_HOME" CLAUDE_HOME="$CLAUDE_HOME" NODE="$NODE" \
  MODELS="$MODELS" python3 -I - <<'PY'
import atexit
import json
import os
import re
import sys

env = os.environ
dry = bool(env["DRY"])
src, ac_root, kiro, claude, node = (env[k] for k in ("SRC", "AC_ROOT", "KIRO_HOME", "CLAUDE_HOME", "NODE"))
models = {m["model_id"] for m in json.loads(env["MODELS"])["models"]}
manifest_path = os.path.join(kiro, "ac-light.json")
previous = json.load(open(manifest_path))["paths"] if os.path.exists(manifest_path) else []
written = []
finished = False


def save_manifest():
    """A run that stops partway keeps the earlier paths too, or the next one would take its own files for foreign."""
    paths = written if finished else [*previous, *written]
    if paths and not dry:
        os.makedirs(kiro, exist_ok=True)
        json.dump({"paths": sorted(set(paths))}, open(manifest_path, "w"), indent=2)


atexit.register(save_manifest)


def tokens(text):
    return text.replace("@@AC_ROOT@@", ac_root).replace("@@KIRO_HOME@@", kiro)


def outside(path):
    """True when a symlink on the way would carry a write out of the Kiro home (a user's shared skill link)."""
    return not os.path.realpath(os.path.dirname(path)).startswith(os.path.realpath(kiro) + os.sep)


def write(rel, text):
    """Returns False when the file at `rel` is not ours and stays as it is."""
    path = os.path.join(kiro, rel)
    if outside(path) or os.path.islink(path):
        print("skip (symlink, left as is)", path)
        return False
    same = os.path.exists(path) and open(path).read() == text
    if os.path.exists(path) and not same and rel not in previous:
        print("skip (not written by this script, left as is)", path)
        return False
    written.append(rel)
    if not same:
        print("write", path)
        if not dry:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            open(path, "w").write(text)
    return True


def link(rel, target):
    """Point a skill's sibling entry (references, scripts, bin) at its Claude source, so relative paths resolve."""
    path = os.path.join(kiro, rel)
    if os.path.islink(path) and os.readlink(path) == target:
        written.append(rel)
        return
    if os.path.lexists(path) or outside(path):
        return
    written.append(rel)
    print("link", path)
    if not dry:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        os.symlink(target, path)


def split_front_matter(text):
    match = re.match(r"---\n(.*?)\n---\n", text, re.S)
    return (match.group(1), text[match.end():]) if match else (None, text)


# 2. Agents from kiro/agents, with their model pins checked.
for name in sorted(os.listdir(os.path.join(src, "agents"))):
    text = tokens(open(os.path.join(src, "agents", name)).read())
    pin = re.search(r'^model:\s*"?([^"\n]+)"?', text, re.M)
    if pin and pin.group(1) not in models:
        sys.exit(f"{name}: model {pin.group(1)} is not offered by kiro-cli")
    write(f"agents/{name}", text)

# 3. The ac skills from kiro/skills.
for name in sorted(os.listdir(os.path.join(src, "skills"))):
    write(f"skills/{name}/SKILL.md", tokens(open(os.path.join(src, "skills", name, "SKILL.md")).read()))

# 4. The user's Claude Code skills: SKILL.md copied fresh, placeholders pointed at the source directory so
# references and scripts load from there, `name` added when missing and `when_to_use` folded into the
# description (Kiro requires name and description and ignores when_to_use).
# The plugin's prompt-writer rides along as ac-prompt-writer: the ac media tools point at it for their Gemini
# prompt guidance. kiro-agents drives Kiro from Claude Code and claude-cloud drives Claude Code cloud sessions,
# so a Kiro agent has no use for them.
CLAUDE_CODE_ONLY = {
    "kiro-agents",
    "claude-cloud",
}
skills_dir = os.path.join(claude, "skills")
copied = [
    (name, os.path.join(skills_dir, name))
    for name in sorted(os.listdir(skills_dir))
    if name not in CLAUDE_CODE_ONLY
]
copied.append(("ac-prompt-writer", os.path.join(ac_root, "skills", "prompt-writer")))
for name, path in copied:
    source = os.path.realpath(path)
    skill_md = os.path.join(source, "SKILL.md")
    if not os.path.isfile(skill_md):
        continue
    front, body = split_front_matter(open(skill_md).read())
    if front is None:
        continue
    # Top-level scalars only; indented lines (a `>-` or `|` block, a wrapped plain scalar) join the last key.
    fields, key = {}, None
    for line in front.splitlines():
        if not line.strip():
            continue
        if line.startswith((" ", "\t")):
            if key is not None:
                fields[key] = (fields[key] + " " + line.strip()).strip()
            continue
        name_, sep, value = line.partition(":")
        key = name_.strip() if sep else None
        if key is not None:
            value = value.strip()
            fields[key] = "" if value in (">", ">-", ">+", "|", "|-", "|+") else value
    fields = {k: json.loads(v) if v[:1] == '"' and v[-1:] == '"' else v.strip("'") for k, v in fields.items()}
    description = " ".join(filter(None, (fields.get("description"), fields.get("when_to_use"))))[:1024]
    body = (
        body.replace("${CLAUDE_SKILL_DIR}", source)
        .replace("${CLAUDE_PLUGIN_ROOT}", ac_root)
        .replace("${CLAUDE_SESSION_ID}", "$KIRO_SESSION_ID")
    )
    body = re.sub(r"\bac:([a-z])", r"ac-\1", body)
    head = f"---\nname: {json.dumps(name)}\ndescription: {json.dumps(description, ensure_ascii=False)}\n---\n"
    if not write(f"skills/{name}/SKILL.md", head + body):
        continue
    for entry in sorted(os.listdir(source)):
        if entry != "SKILL.md" and not entry.startswith(".") and ".bak" not in entry:
            link(f"skills/{name}/{entry}", os.path.join(source, entry))

# 5. The user's global CLAUDE.md as global steering (it reaches subagents too), ac:x names as ac-x.
claude_md = os.path.join(claude, "CLAUDE.md")
if os.path.isfile(claude_md):
    text = re.sub(r"\bac:([a-z])", r"ac-\1", open(claude_md).read())
    write("steering/claude-md.md", "---\ninclusion: always\n---\n" + text)

# 6. The ac-auto hooks: while an away run's marker exists, a turn that ends early goes back to work once, and
# the marker cannot be removed before the plan records the final review and QA. No general Bash guard:
# turning `sed -i` away sent the auto model to Python heredocs instead (12-19).
def hook(name, trigger, script, runner="sh", **extra):
    command = runner + " " + json.dumps(os.path.join(src, "hooks", script))
    return {"name": name, "trigger": trigger, **extra, "timeout": 10, "action": {"type": "command", "command": command}}


write("hooks/ac.json", json.dumps({
    "version": "v1",
    "hooks": [
        hook("ac-auto-stop", "Stop", "stop-auto.sh"),
        # Prose did not hold the oracle review against Kiro's "stop once validation passes" (12-21 live run).
        hook("ac-oracle-gate", "Stop", "stop-oracle-gate.py", runner="python3 -I"),
        hook("ac-auto-close-gate", "PreToolUse", "auto-close-gate.sh", matcher="^execute_bash$"),
        # Permission globs cannot see which branch a force push lands on; this asks only for protected ones.
        hook("ac-force-push-gate", "PreToolUse", "force-push-gate.py", runner="python3 -I", matcher="^execute_bash$"),
        # fileMatch steering attaches only through read_file; auto read rule-covered files with sed and cat.
        hook("ac-rule-read-gate", "PreToolUse", "rule-read-gate.py", runner="python3 -I", matcher="^execute_bash$"),
    ],
}, indent=2) + "\n")

# 6b. ac-replace and ac-text on PATH, so agents call them by name as Claude Code's do. Wrappers, not symlinks:
# the plugin's scripts find their bundle relative to their own path. Rewritten when missing, a symlink, or ours;
# another file stays.
for command, bundle, subcommand, purpose in (
    ("ac-replace", "replace.js", "replace", "exact SEARCH/REPLACE edits from stdin"),
    ("ac-text", "ac.js", "text", "visible text of HTML pages and PDFs"),
):
    bin_path = os.path.expanduser(f"~/.local/bin/{command}")
    wrapper = (
        f"#!/bin/sh\n# Written by kiro/install.sh: {purpose} ({command} --help).\n"
        f"exec {json.dumps(node)} {json.dumps(os.path.join(ac_root, 'cli', bundle))} {subcommand} \"$@\"\n"
    )
    current = None if os.path.islink(bin_path) or not os.path.exists(bin_path) else open(bin_path, errors="replace").read()
    ours = current is None or "Written by kiro/install.sh" in current
    if ours and current != wrapper:
        print("write", bin_path)
        if not dry:
            os.makedirs(os.path.dirname(bin_path), exist_ok=True)
            if os.path.islink(bin_path):
                os.remove(bin_path)
            open(bin_path, "w").write(wrapper)
            os.chmod(bin_path, 0o755)

# 7. Remove what the previous run wrote and this one did not (every write() above has run by now): only those
# files and links, then a skill directory once nothing else is left in it.
for rel in sorted(set(previous) - set(written)):
    path = os.path.join(kiro, rel)
    if os.path.islink(path) or os.path.isfile(path):
        print("remove", path)
        if not dry:
            os.remove(path)
            parent = os.path.dirname(path)
            if rel.startswith("skills/") and not os.listdir(parent):
                os.rmdir(parent)

# 8. The ac MCP server, launched with an absolute node and the kiro client (adds the ask tool). The call
# timeout outlasts ask's own 25 minute wait, so an unanswered question ends on ask's message, not a tool error.
mcp_path = os.path.join(kiro, "settings/mcp.json")
mcp = json.load(open(mcp_path)) if os.path.exists(mcp_path) else {}
servers = mcp.setdefault("mcpServers", {})
server = {
    **servers.get("ac", {}),
    "command": node,
    "args": [os.path.join(ac_root, "cli/ac.js"), "mcp", "--client", "kiro"],
    "timeout": 1800000,
}
if servers.get("ac") != server:
    print("mcp.json: ac server")
    servers["ac"] = server
    if not dry:
        os.makedirs(os.path.dirname(mcp_path), exist_ok=True)
        json.dump(mcp, open(mcp_path, "w"), indent=2)

# 9. Settings: ac-main on auto, the V3 engine, effort per pinned model, compaction at 40%, foreground commands.
cli_path = os.path.join(kiro, "settings/cli.json")
cli = json.load(open(cli_path)) if os.path.exists(cli_path) else {}
wanted = {
    "chat.defaultAgent": "ac-main",
    # auto bills 1.0x against Sonnet's 1.3x and Opus's 2.0x, and takes no effort setting.
    "chat.defaultModel": "auto",
    "chat.agentEngine": "v3",
    # Merged per model, so defaults the user set for other models stay; they apply to Haiku (ac-explore,
    # ac-worker-quick) and to a model picked by hand. Sonnet runs at medium: measured 12-16 on a lookup, high
    # cost 16% more credits for the same answer.
    "chat.modelDefaults": {
        **cli.get("chat.modelDefaults", {}),
        "claude-sonnet-5.6": {"output_config": {"effort": "medium"}},
        "claude-sonnet-5.5": {"output_config": {"effort": "medium"}},
        "claude-opus-5.5": {"output_config": {"effort": "high"}},
        "claude-haiku-5.5": {"output_config": {"effort": "medium"}},
    },
    # Every request bills for its context, so the default 80% (800k tokens) let one call cost over a credit;
    # 40% matches the 400k window the user runs Claude Code with.
    "compaction.autoCompactionThreshold": 40,
    # A shell command still running after 60 s moves to the background on its own, and each job's end starts a
    # new billed turn over the whole context (0.6 to 1.2 credits measured). In the foreground the model waits
    # with the command's `timeout` instead, as Claude Code's Bash does.
    "chat.enableAutoBackground": False,
}
# Show what Ctrl+O reveals without pressing it: every step of a tool run, subagents and expanded thinking. Only
# when unset, so a later `/verbose` choice survives a reinstall.
if "chat.verbosity.tui" not in cli:
    wanted["chat.verbosity.tui"] = {
        "filters": ["all"],
        "display": {
            "showToolReasoning": True,
            "toolArgsMode": "block",
            "showElapsed": True,
            "subagent": {"pipeline": True, "prompts": True, "roles": True, "deps": True, "responses": True},
            "thinkingDisplay": "expanded",
            "showThinkingContent": True,
            "showWriteDiffs": True,
            "showTasks": True,
            "persistOutput": True,
            "argsMaxLines": 20,
            "outputMaxLines": 40,
            "argsMaxChars": None,
            "outputMaxChars": None,
            "foldToolRuns": False,
        },
        "syncedThinking": "expanded",
        "whyDefaults": True,
    }
changed = {k: v for k, v in wanted.items() if cli.get(k) != v}
if changed:
    print("cli.json:", ", ".join(changed))
    cli.update(changed)
    if not dry:
        json.dump(cli, open(cli_path, "w"), indent=2)

finished = True
print(f"{len(written)} files in place under {kiro}")
PY
