#!/usr/bin/env bash
# Install the light ac port into opencode v2: agents, skills, global AGENTS.md, the ac MCP server and the config.
# Re-runnable: everything it wrote last time and no longer produces is removed (manifest ac-light.json).
# opencode.jsonc is owned by this script and kept as strict JSON so a re-run can merge into it.
#
#   opencode/install.sh            install into ~/.config/opencode (OPENCODE_HOME overrides)
#   opencode/install.sh --dry-run  print what would change
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AC_ROOT="$(cd "$SRC/../plugins/ac" && pwd)"
OPENCODE_HOME="${OPENCODE_HOME:-$HOME/.config/opencode}"
CLAUDE_HOME="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
# The opencode service does not load the shell profile, so the MCP entry pins this node by absolute path; after a
# Node upgrade that removes it (an nvm version switch), re-run this script.
NODE="$(command -v node)"
DRY=""
[ "${1:-}" = "--dry-run" ] && DRY=1

# 1. The ac MCP server must be built, and every model an agent pins must be offered: the ChatGPT sign-in
# (`opencode auth login openai`) has to come first, or no openai model is listed.
[ -f "$AC_ROOT/cli/ac.js" ] || { echo "missing $AC_ROOT/cli/ac.js; run: cd cli/ac && bun run build" >&2; exit 1; }
MODELS="$(opencode models)"

DRY="$DRY" SRC="$SRC" AC_ROOT="$AC_ROOT" OPENCODE_HOME="$OPENCODE_HOME" CLAUDE_HOME="$CLAUDE_HOME" NODE="$NODE" \
  MODELS="$MODELS" python3 -I - <<'PY'
import json
import os
import re
import sys

env = os.environ
dry = bool(env["DRY"])
src, ac_root, home, claude, node = (env[k] for k in ("SRC", "AC_ROOT", "OPENCODE_HOME", "CLAUDE_HOME", "NODE"))
models = set(env["MODELS"].split())
manifest_path = os.path.join(home, "ac-light.json")
previous = json.load(open(manifest_path))["paths"] if os.path.exists(manifest_path) else []
written = []

MAIN_MODEL = "openai/gpt-6.2-sol#high"
TITLE_MODEL = "openai/gpt-6-luna#low"


def tokens(text):
    return text.replace("@@AC_ROOT@@", ac_root).replace("@@OPENCODE_HOME@@", home)


def check_model(where, model):
    if model.split("#")[0] not in models:
        sys.exit(f"{where}: model {model} is not offered; sign in first with: opencode auth login openai")


def outside(path):
    """True when a symlink on the way would carry a write out of the opencode home (a user's shared skill link)."""
    parent, root = os.path.realpath(os.path.dirname(path)), os.path.realpath(home)
    return parent != root and not parent.startswith(root + os.sep)


def write(rel, text):
    path = os.path.join(home, rel)
    if outside(path) or os.path.islink(path):
        print("skip (symlink, left as is)", path)
        return
    written.append(rel)
    if os.path.exists(path) and open(path).read() == text:
        return
    print("write", path)
    if not dry:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        open(path, "w").write(text)


def link(rel, target):
    """Point a skill's sibling entry (references, scripts, bin) at its Claude source, so relative paths resolve."""
    path = os.path.join(home, rel)
    if os.path.islink(path) and os.readlink(path) == target:
        written.append(rel)
        return
    if outside(path) or (os.path.lexists(path) and not (os.path.islink(path) and rel in previous)):
        return
    written.append(rel)
    print("link", path)
    if not dry:
        if os.path.islink(path):
            os.remove(path)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        os.symlink(target, path)


def split_front_matter(text):
    match = re.match(r"---\n(.*?)\n---\n", text, re.S)
    return (match.group(1), text[match.end():]) if match else (None, text)


# 2. Agents from opencode/agents, with their model pins checked.
for name in sorted(os.listdir(os.path.join(src, "agents"))):
    text = tokens(open(os.path.join(src, "agents", name)).read())
    pin = re.search(r'^model:\s*"?([^"\n]+)"?', text, re.M)
    if pin:
        check_model(name, pin.group(1))
    write(f"agents/{name}", text)
check_model("title", TITLE_MODEL)

# 3. The ac skills from opencode/skills.
for name in sorted(os.listdir(os.path.join(src, "skills"))):
    write(f"skills/{name}/SKILL.md", tokens(open(os.path.join(src, "skills", name, "SKILL.md")).read()))

# 4. The user's Claude Code skills. opencode reads ~/.claude/skills itself but does not expand ${CLAUDE_SKILL_DIR},
# so each SKILL.md is copied here (this directory outranks ~/.claude/skills for the same id) with the placeholders
# pointed at the source, and `when_to_use` folded into the description, which opencode lists alone. The plugin's
# prompt-writer rides along as ac-prompt-writer: the ac media tools point at it for their Gemini prompt guidance.
skills_dir = os.path.join(claude, "skills")
copied = [(name, os.path.join(skills_dir, name)) for name in sorted(os.listdir(skills_dir))]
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
    description = " ".join(filter(None, (fields.get("description"), fields.get("when_to_use"))))
    extra = "\ndisable-model-invocation: true" if fields.get("disable-model-invocation") == "true" else ""
    body = body.replace("${CLAUDE_SKILL_DIR}", source).replace("${CLAUDE_PLUGIN_ROOT}", ac_root)
    body = re.sub(r"\bac:([a-z])", r"ac-\1", body)
    write(
        f"skills/{name}/SKILL.md",
        f"---\nname: {json.dumps(name)}\ndescription: {json.dumps(description, ensure_ascii=False)}{extra}\n---\n{body}",
    )
    for entry in sorted(os.listdir(source)):
        if entry != "SKILL.md" and not entry.startswith(".") and ".bak" not in entry:
            link(f"skills/{name}/{entry}", os.path.join(source, entry))

# 4b. The Claude Code project bridge: a server plugin (built from cli/ac/src/opencode-claude-plugin.ts) that adds
# what opencode does not read itself: path-scoped .claude/rules after a file tool touches a match, unscoped rules,
# CLAUDE.md @imports, and the project's .mcp.json servers. opencode loads every file in plugins/ on start.
plugin = os.path.join(ac_root, "cli", "opencode-claude.js")
if not os.path.isfile(plugin):
    sys.exit(f"missing {plugin}; run: cd cli/ac && bun run build")
link("plugins/ac-claude.js", plugin)

# 5. The user's global CLAUDE.md as the global AGENTS.md, which every agent and subagent receives, ac:x names as
# ac-x. With a global AGENTS.md in place opencode no longer falls back to ~/.claude/CLAUDE.md, so it is not doubled.
claude_md = os.path.join(claude, "CLAUDE.md")
if os.path.isfile(claude_md):
    write("AGENTS.md", re.sub(r"\bac:([a-z])", r"ac-\1", open(claude_md).read()))

# 6. Remove what the previous run wrote and this one did not: only those files and links, then a skill
# directory once nothing else is left in it.
for rel in sorted(set(previous) - set(written)):
    path = os.path.join(home, rel)
    if outside(path):
        continue
    if os.path.islink(path) or os.path.isfile(path):
        print("remove", path)
        if not dry:
            os.remove(path)
            parent = os.path.dirname(path)
            if rel.startswith("skills/") and not os.listdir(parent):
                os.rmdir(parent)

# 7. opencode.jsonc: the keys this port sets are merged into whatever else the file holds.
config_path = os.path.join(home, "opencode.jsonc")
config = json.load(open(config_path)) if os.path.exists(config_path) else {}
critical = ["sudo *", "rm -rf *", "rm -fr *", "rm -r *", "rm -R *", "git push --force*", "git push -f *",
            "git reset --hard*", "git clean -f*", "mkfs*", "dd *", "chmod -R *", "chown -R *",
            "git push * --force*", "git push * -f*", "rm -f -r *", "shutdown*", "reboot*"]
wanted = {
    "$schema": "https://opencode.ai/config.json",
    "model": MAIN_MODEL,
    "default_agent": "ac-main",
    # The stock agents would shadow ac-explore and the ac workers; build stays as opencode's fallback agent.
    "agents": {
        **config.get("agents", {}),
        "plan": {"disabled": True},
        "explore": {"disabled": True},
        "general": {"disabled": True},
        "title": {"model": TITLE_MODEL},
    },
    # Everything runs without a prompt except the destructive shell commands; agents repeat these after their own.
    "permissions": [
        {"action": "*", "resource": "*", "effect": "allow"},
        *({"action": "shell", "resource": c, "effect": "ask"} for c in critical),
        {"action": "edit", "resource": "~/.claude/projects/**", "effect": "deny"},
    ],
    # A session whose model briefly fails to resolve falls back to the first available model, which once put
    # turns on another paid provider; only the ChatGPT subscription may serve a turn.
    "policies": [
        {"action": "provider.use", "resource": "*", "effect": "deny"},
        {"action": "provider.use", "resource": "openai", "effect": "allow"},
    ],
    # opencode reads a project's CLAUDE.md only when it has no AGENTS.md; these load next to it either way.
    "instructions": ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md"],
    "mcp": {
        **config.get("mcp", {}),
        "servers": {
            **config.get("mcp", {}).get("servers", {}),
            "ac": {
                "type": "local",
                "command": [node, os.path.join(ac_root, "cli/ac.js"), "mcp", "--client", "opencode"],
                # The background service does not inherit the shell, so the kodizm credentials are passed on
                # from its own environment (`opencode service set env`).
                "environment": {
                    "KODIZM_MCP_URL": "{env:KODIZM_MCP_URL}",
                    "KODIZM_MCP_TOKEN": "{env:KODIZM_MCP_TOKEN}",
                },
                "codemode": False,
                "protocol": "legacy",
            },
        },
    },
    # The verbosity plugin pins GPT text verbosity to low, which cuts oracle and librarian reports short.
    "plugins": ["*", "-opencode.prompt.verbosity"],
}
changed = [k for k, v in wanted.items() if config.get(k) != v]
if changed:
    print("opencode.jsonc:", ", ".join(changed))
    config.update(wanted)
    if not dry:
        json.dump(config, open(config_path, "w"), indent=2)

if not dry:
    json.dump({"paths": sorted(written)}, open(manifest_path, "w"), indent=2)
print(f"{len(written)} files in place under {home}")
PY
