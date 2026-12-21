// src/opencode-claude-plugin.ts
import { readFileSync as readFileSync2 } from "node:fs";
import { isAbsolute as isAbsolute2, relative as relative2, resolve as resolve2, sep } from "node:path";

// src/claude-project.ts
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
var FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
var FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
var FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/;
var INLINE_CODE = /(`+)[\s\S]*?\1/g;
var IMPORT_TOKEN = /(?<!\S)@([^\s\0]+)/g;
var IMPORT_TRAILING_PUNCTUATION = /[.,;:!?)\]'"]+$/;
var MISSING_PATH_CODES = new Set(["ENOENT", "ENOTDIR", "ENAMETOOLONG", "ELOOP"]);
function errnoCode(error) {
  return error?.code;
}
function isMissingPathError(error) {
  const code = errnoCode(error);
  return code !== undefined && MISSING_PATH_CODES.has(code);
}
function readTextIfPresent(file) {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if (isMissingPathError(error)) {
      return;
    }
    throw error;
  }
}
function realPathIfPresent(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (isMissingPathError(error)) {
      return;
    }
    throw error;
  }
}
function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch (error) {
    if (isMissingPathError(error)) {
      return false;
    }
    throw error;
  }
}
function isInside(base, path) {
  const relativePath = relative(base, path);
  return relativePath !== ".." && !relativePath.startsWith("../") && !isAbsolute(relativePath);
}
function splitOutsideBraces(text) {
  const parts = [];
  let current = "";
  let depth = 0;
  for (const char of text) {
    if (char === "{") {
      depth++;
    }
    if (char === "}") {
      depth--;
    }
    if (char === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts;
}
function unquote(value) {
  const text = value.trim();
  const quote = text[0];
  return (quote === '"' || quote === "'") && text.length > 1 && text.endsWith(quote) ? text.slice(1, -1) : text;
}
function pathsFrom(frontmatter) {
  const lines = frontmatter.split(/\r?\n/);
  const index = lines.findIndex((line) => /^paths:/.test(line));
  if (index === -1) {
    return null;
  }
  const inline = lines[index].slice("paths:".length).trim();
  let raw;
  if (inline === "") {
    raw = [];
    for (const line of lines.slice(index + 1)) {
      const item = /^\s*-\s*(.+)$/.exec(line);
      if (item === null) {
        break;
      }
      raw.push(item[1]);
    }
  } else {
    const list = inline.startsWith("[") && inline.endsWith("]") ? inline.slice(1, -1) : inline;
    raw = splitOutsideBraces(list);
  }
  const patterns = raw.map(unquote).filter((pattern) => pattern !== "");
  return patterns.every((pattern) => pattern === "**") ? null : patterns;
}
function splitFrontmatter(source) {
  const match = FRONTMATTER.exec(source);
  return match === null ? null : { frontmatter: match[1], body: source.slice(match[0].length) };
}
function parseRuleSource(source) {
  const split = splitFrontmatter(source);
  if (split === null) {
    return { body: source.trim(), paths: null };
  }
  return { body: split.body.trim(), paths: pathsFrom(split.frontmatter) };
}
function listMarkdownFiles(directory, prefix) {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (isMissingPathError(error)) {
      return [];
    }
    throw error;
  }
  return entries.flatMap((entry) => {
    const name = `${prefix}${entry.name}`;
    if (entry.isDirectory()) {
      return listMarkdownFiles(join(directory, entry.name), `${name}/`);
    }
    return entry.isFile() && entry.name.endsWith(".md") ? [name] : [];
  });
}
function characterClassEnd(glob, start) {
  const first = glob[start + 1] === "!" || glob[start + 1] === "^" ? start + 2 : start + 1;
  return glob.indexOf("]", first + 1);
}
function characterClassToRegex(body) {
  const negated = body.startsWith("!") || body.startsWith("^");
  const members = (negated ? body.slice(1) : body).replace(/[\\\]^]/g, "\\$&");
  return negated ? `[^${members}/]` : `[${members}]`;
}
function globToRegex(glob) {
  let out = "";
  let braces = 0;
  for (let i = 0;i < glob.length; i++) {
    const char = glob[i];
    if (char === "*" && glob[i + 1] === "*") {
      const slash = glob[i + 2] === "/";
      out += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (char === "*") {
      out += "[^/]*";
    } else if (char === "?") {
      out += "[^/]";
    } else if (char === "[" && characterClassEnd(glob, i) !== -1) {
      const end = characterClassEnd(glob, i);
      out += characterClassToRegex(glob.slice(i + 1, end));
      i = end;
    } else if (char === "{") {
      braces++;
      out += "(?:";
    } else if (char === "}" && braces > 0) {
      braces--;
      out += ")";
    } else if (char === "," && braces > 0) {
      out += "|";
    } else {
      out += char.replace(/[.+^$()|[\]\\{}]/g, "\\$&");
    }
  }
  return out;
}
function normalizeGlob(pattern) {
  let glob = pattern;
  if (glob.endsWith("/**")) {
    glob = glob.slice(0, -3);
    if (glob === "") {
      return "**";
    }
  } else if (glob.endsWith("/")) {
    glob = glob.slice(0, -1);
  }
  if (glob.startsWith("/")) {
    glob = glob.slice(1);
  } else if (!glob.includes("/") && glob !== "**") {
    glob = `**/${glob}`;
  }
  return glob === "" ? null : glob;
}
function findProjectRoot(directory) {
  let current = resolve(directory);
  while (!existsSync(join(current, ".git"))) {
    const parent = dirname(current);
    if (parent === current) {
      return directory;
    }
    current = parent;
  }
  return current;
}
function loadClaudeRules(root) {
  const rulesDirectory = join(root, ".claude", "rules");
  return listMarkdownFiles(rulesDirectory, "").sort().flatMap((name) => {
    const file = join(rulesDirectory, name);
    const source = readTextIfPresent(file);
    if (source === undefined) {
      return [];
    }
    const { body, paths } = parseRuleSource(source);
    return body === "" ? [] : [{ name, file, body, paths }];
  });
}
function ruleMatches(rule, relativePath) {
  if (rule.paths === null) {
    return false;
  }
  return rule.paths.some((pattern) => {
    const glob = normalizeGlob(pattern);
    return glob !== null && new RegExp(`^(?:${globToRegex(glob)})(?:/.*)?$`).test(relativePath);
  });
}
function importCandidates(source) {
  const candidates = [];
  let fence = null;
  for (const line of source.split(/\r?\n/)) {
    if (fence !== null) {
      const close = FENCE_CLOSE.exec(line)?.[1];
      if (close !== undefined && close[0] === fence[0] && close.length >= fence.length) {
        fence = null;
      }
      continue;
    }
    const open = FENCE_OPEN.exec(line)?.[1];
    if (open !== undefined) {
      fence = open;
      continue;
    }
    for (const match of line.replace(INLINE_CODE, " ").matchAll(IMPORT_TOKEN)) {
      const candidate = match[1].replace(/#.*$/, "").replace(IMPORT_TRAILING_PUNCTUATION, "");
      if (candidate !== "") {
        candidates.push(candidate);
      }
    }
  }
  return candidates;
}
function claudeImports(root, home = homedir()) {
  const realRoot = realPathIfPresent(root);
  if (realRoot === undefined) {
    return [];
  }
  const realHome = realPathIfPresent(home);
  const imports = new Set;
  for (const [name, userAuthored] of [["CLAUDE.md", false], ["CLAUDE.local.md", true]]) {
    const source = readTextIfPresent(join(root, name));
    if (source === undefined) {
      continue;
    }
    for (const candidate of importCandidates(source)) {
      const homeRelative = candidate.startsWith("~/");
      if (homeRelative && !userAuthored) {
        continue;
      }
      const target = homeRelative ? resolve(home, candidate.slice(2)) : resolve(root, candidate);
      const real = realPathIfPresent(target);
      if (real === undefined) {
        continue;
      }
      const insideHome = userAuthored && realHome !== undefined && isInside(realHome, real);
      if ((isInside(realRoot, real) || insideHome) && isFile(real)) {
        imports.add(target);
      }
    }
  }
  return [...imports];
}
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function nonEmptyString(value) {
  return typeof value === "string" && value !== "" ? value : undefined;
}
function stringRecord(value) {
  if (!isPlainObject(value)) {
    return;
  }
  return Object.fromEntries(Object.entries(value).filter((entry) => typeof entry[1] === "string"));
}
function parseServer(value) {
  if (!isPlainObject(value)) {
    return null;
  }
  const command = nonEmptyString(value["command"]);
  const url = nonEmptyString(value["url"]);
  if (command === undefined && url === undefined) {
    return null;
  }
  return {
    command,
    args: Array.isArray(value["args"]) ? value["args"].filter((arg) => typeof arg === "string") : undefined,
    env: stringRecord(value["env"]),
    type: nonEmptyString(value["type"]),
    url,
    headers: stringRecord(value["headers"])
  };
}

class InvalidJsonError extends Error {
}
function readJsonIfPresent(file) {
  const source = readTextIfPresent(file);
  if (source === undefined) {
    return;
  }
  try {
    return JSON.parse(source);
  } catch (error) {
    throw new InvalidJsonError(`Invalid JSON in ${file}: ${error.message}`);
  }
}
function parseServers(value) {
  if (!isPlainObject(value)) {
    return {};
  }
  return Object.fromEntries(Object.entries(value).flatMap(([name, entry]) => {
    const server = parseServer(entry);
    return server === null ? [] : [[name, server]];
  }));
}
function readClaudeMcpServers(root) {
  const parsed = readJsonIfPresent(join(root, ".mcp.json"));
  return isPlainObject(parsed) ? parseServers(parsed["mcpServers"]) : {};
}

// src/opencode-claude-plugin.ts
var PLUGIN_ID = "ac.claude-compat";
var WATCHED_TOOLS = new Set(["read", "edit", "write", "patch"]);
var PATCH_HEADER = /^\*\*\* (?:Add File|Update File|Move to|Delete File):\s*(.+?)\s*$/;
var ENV_REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;
var INVALID_JSON_PREFIX = "Invalid JSON in ";
function renderInstructions(label, content) {
  return `Instructions from: ${label}
${content}`;
}
function systemText(root) {
  const sections = [];
  for (const file of claudeImports(root)) {
    const content = readFileSync2(file, "utf8").trim();
    if (content !== "") {
      sections.push(renderInstructions(file, content));
    }
  }
  for (const rule of loadClaudeRules(root)) {
    if (rule.paths === null) {
      sections.push(renderInstructions(rule.file, rule.body));
    }
  }
  return sections.join(`

`);
}
function expandVariables(text, serverName) {
  return text.replace(ENV_REFERENCE, (_match, variable, fallback) => {
    const value = process.env[variable];
    if (value !== undefined) {
      return value;
    }
    if (fallback === undefined) {
      console.error(`${PLUGIN_ID}: MCP server "${serverName}" references unset variable ${variable}, using ""`);
    }
    return fallback ?? "";
  });
}
function expandRecord(record, serverName) {
  if (record === undefined) {
    return;
  }
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, expandVariables(value, serverName)]));
}
function convertServer(name, server) {
  const isStdio = server.command !== undefined && server.type !== "http" && server.type !== "sse";
  if (isStdio) {
    const environment = expandRecord(server.env, name);
    return {
      type: "local",
      command: [server.command, ...server.args ?? []].map((part) => expandVariables(part, name)),
      ...environment === undefined ? {} : { environment },
      codemode: false
    };
  }
  if (server.url === undefined) {
    return null;
  }
  const headers = expandRecord(server.headers, name);
  return {
    type: "remote",
    url: expandVariables(server.url, name),
    ...headers === undefined ? {} : { headers },
    codemode: false
  };
}
function readMcpServers(root) {
  try {
    return readClaudeMcpServers(root);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(INVALID_JSON_PREFIX)) {
      console.error(`${PLUGIN_ID}: skipping the .mcp.json import. ${error.message}`);
      return {};
    }
    throw error;
  }
}
function patchPaths(patchText) {
  return patchText.split(`
`).flatMap((line) => {
    const path = PATCH_HEADER.exec(line)?.[1];
    return path === undefined ? [] : [path];
  });
}
function touchedPaths(tool, input) {
  if (typeof input !== "object" || input === null) {
    return [];
  }
  const fields = input;
  if (tool === "patch") {
    return typeof fields["patchText"] === "string" ? patchPaths(fields["patchText"]) : [];
  }
  return typeof fields["path"] === "string" ? [fields["path"]] : [];
}
function rootRelativePaths(paths, directory, root) {
  const relatives = paths.flatMap((path) => {
    const relativePath = relative2(root, resolve2(directory, path));
    const outside = relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute2(relativePath);
    return relativePath === "" || outside ? [] : [relativePath.split(sep).join("/")];
  });
  return [...new Set(relatives)];
}
function withBlock(result, block) {
  let parts;
  if (typeof result.content === "string") {
    parts = result.content === "" ? [] : [{ type: "text", text: result.content }];
  } else {
    parts = [...result.content ?? []];
  }
  if (parts.length === 0 && result.output !== undefined) {
    const text = typeof result.output === "string" ? result.output : JSON.stringify(result.output);
    parts.push({ type: "text", text: text ?? String(result.output) });
  }
  return { ...result, content: [...parts, { type: "text", text: block }] };
}
function ruleBlock(rules, paths) {
  const sections = rules.map((rule) => renderInstructions(`.claude/rules/${rule.name}`, rule.body));
  return `Project rules that apply to ${paths.join(", ")}:

${sections.join(`

`)}`;
}
function injectionKey(sessionID, ruleName) {
  return `${sessionID}\x00${ruleName}`;
}
var opencode_claude_plugin_default = {
  id: PLUGIN_ID,
  async setup(ctx) {
    const directory = ctx.location.directory;
    const root = findProjectRoot(directory);
    const injected = new Set;
    const servers = Object.entries(readMcpServers(root)).flatMap(([name, server]) => {
      const config = convertServer(name, server);
      return config === null ? [] : [[name, config]];
    });
    if (servers.length > 0) {
      await ctx.mcp.transform((editor) => {
        for (const [name, config] of servers) {
          if (editor.get(name) === undefined) {
            editor.set(name, config);
          }
        }
      });
    }
    await ctx.session.hook("context", (event) => {
      const text = systemText(root);
      if (text !== "") {
        event.system.push({ type: "text", text });
      }
    });
    await ctx.tool.hook("execute.after", (event) => {
      if (event.status !== "completed" || !WATCHED_TOOLS.has(event.tool)) {
        return;
      }
      const paths = rootRelativePaths(touchedPaths(event.tool, event.input), directory, root);
      if (paths.length === 0) {
        return;
      }
      const rules = loadClaudeRules(root).filter((rule) => rule.paths !== null && !injected.has(injectionKey(event.sessionID, rule.name)) && paths.some((path) => ruleMatches(rule, path)));
      if (rules.length === 0) {
        return;
      }
      for (const rule of rules) {
        injected.add(injectionKey(event.sessionID, rule.name));
      }
      event.result = withBlock(event.result, ruleBlock(rules, paths));
    });
    await ctx.session.hook("compaction", (event) => {
      const prefix = `${event.sessionID}\x00`;
      for (const key of injected) {
        if (key.startsWith(prefix)) {
          injected.delete(key);
        }
      }
    });
  }
};
export {
  opencode_claude_plugin_default as default
};
