import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** A failure the user fixes in DESIGN.md, a component or a screen; the CLI prints its message without a stack. */
export class DesignError extends Error {
    override name = "DesignError";
}

export type YamlValue = string | YamlMap;

/** A block mapping in source order; a Map, because object keys that look like integers would be reordered. */
export type YamlMap = Map<string, YamlValue>;

export interface TokenCss {
    readonly css: string;
    readonly warnings: string[];
}

interface CssProperty {
    readonly suffix: string;
    readonly css: string;
}

export const DESIGN_FILE = "DESIGN.md";

const TOKEN_NAME = /^[A-Za-z0-9_-]+$/;
const UNSAFE_CSS_VALUE = /[;{}<>\r\n]/;
const REFERENCE = /\{([^{}]*)\}/g;

const VAR_PREFIXES: ReadonlyMap<string, string> = new Map([
    ["colors", "color"],
    ["rounded", "rounded"],
    ["spacing", "spacing"],
]);

const TYPOGRAPHY_PROPERTIES: ReadonlyMap<string, CssProperty> = new Map([
    ["fontFamily", { suffix: "family", css: "font-family" }],
    ["fontSize", { suffix: "size", css: "font-size" }],
    ["fontWeight", { suffix: "weight", css: "font-weight" }],
    ["lineHeight", { suffix: "line-height", css: "line-height" }],
    ["letterSpacing", { suffix: "letter-spacing", css: "letter-spacing" }],
    ["fontFeature", { suffix: "feature", css: "font-feature-settings" }],
]);

const COMPONENT_PROPERTIES: ReadonlyMap<string, string> = new Map([
    ["backgroundColor", "background-color"],
    ["textColor", "color"],
    ["rounded", "border-radius"],
    ["padding", "padding"],
    ["height", "height"],
    ["width", "width"],
    ["borderColor", "border-color"],
]);

/** Reads `<root>/DESIGN.md` and turns its front matter into token CSS; undefined when the file does not exist. */
export function readDesignTokens(root: string): TokenCss | undefined {
    const path = join(root, DESIGN_FILE);
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
        return undefined;
    }
    const { yaml, firstLine } = splitFrontMatter(readFileSync(path, "utf8"));
    return designTokenCss(parseYamlSubset(yaml, firstLine, DESIGN_FILE));
}

/**
 * The YAML between a `---` on line 1 (after an optional BOM) and the next `---` line, with the file line number
 * of its first line. A `---` further down is a markdown rule, not front matter.
 */
export function splitFrontMatter(text: string): { yaml: string; firstLine: number } {
    const lines = text.replace(/^﻿/, "").split(/\r?\n/);
    const close = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
    if (lines[0]?.trimEnd() !== "---" || close === -1) {
        throw new DesignError(
            `${DESIGN_FILE}: no front matter (expected YAML between --- on line 1 and a closing ---)`,
        );
    }
    return {
        yaml: lines.slice(1, close).join("\n"),
        firstLine: 2,
    };
}

/**
 * Parses the YAML subset DESIGN.md uses: nested block mappings by space indentation, `key: value` scalars,
 * one-line flow mappings of scalars as values, single- or double-quoted strings, bare scalars (kept as strings),
 * comments and blank lines. Anything else throws a DesignError naming `source:line`.
 */
export function parseYamlSubset(text: string, firstLine: number = 1, source: string = DESIGN_FILE): YamlMap {
    const root: YamlMap = new Map();
    const stack: Array<{ indent: number; map: YamlMap }> = [{ indent: 0, map: root }];
    let pending: { indent: number; key: string; line: number; map: YamlMap } | undefined;
    text.split(/\r?\n/).forEach((raw, index) => {
        const line = firstLine + index;
        const fail = (message: string): DesignError => new DesignError(`${source}:${line}: ${message}`);
        const content = raw.replace(/^ +/, "");
        const indent = raw.length - content.length;
        if (content.startsWith("\t")) {
            throw fail("tabs are not allowed in indentation");
        }
        const trimmed = content.trimEnd();
        if (trimmed === "" || trimmed.startsWith("#")) {
            return;
        }

        // 1. A key with an empty value opens a mapping, which the next line has to indent into.
        if (pending !== undefined) {
            if (indent <= pending.indent) {
                throw new DesignError(`${source}:${pending.line}: "${pending.key}" has no value`);
            }
            stack.push({ indent, map: pending.map });
            pending = undefined;
        }

        // 2. A dedent closes every mapping deeper than this line; it has to land on an open level.
        while (stack.length > 1 && (stack.at(-1)?.indent ?? 0) > indent) {
            stack.pop();
        }
        const top = stack.at(-1);
        if (top === undefined || top.indent !== indent) {
            throw fail("indentation does not match any open mapping");
        }

        // 3. The entry itself.
        const { key, value } = parseEntry(trimmed, fail);
        if (top.map.has(key)) {
            throw fail(`duplicate key "${key}"`);
        }
        if (value !== undefined) {
            top.map.set(key, value);
            return;
        }
        const child: YamlMap = new Map();
        top.map.set(key, child);
        pending = { indent, key, line, map: child };
    });
    if (pending !== undefined) {
        throw new DesignError(`${source}:${pending.line}: "${pending.key}" has no value`);
    }
    return root;
}

/**
 * Generates the token CSS: custom properties in `:root` (dark colour variants under the media query and
 * `[data-theme=dark]`), then a `.type-<name>` class per typography and a `.ds-<name>` class per component.
 * Everything follows front matter order, so the output is deterministic.
 */
export function designTokenCss(doc: YamlMap): TokenCss {
    const rootVars: string[] = [];
    const darkVars: string[] = [];
    const rules: string[] = [];
    const warnings: string[] = [];
    for (const [group, value] of doc) {
        switch (group) {
            case "colors":
                for (const [name, color] of tokenEntries(value, group)) {
                    if (typeof color === "string") {
                        rootVars.push(declaration(`--color-${name}`, cssValue(doc, color, `colors.${name}`)));
                        continue;
                    }
                    const { light, dark } = themedColor(color, `colors.${name}`);
                    rootVars.push(declaration(`--color-${name}`, cssValue(doc, light, `colors.${name}.light`)));
                    darkVars.push(declaration(`--color-${name}`, cssValue(doc, dark, `colors.${name}.dark`)));
                }
                break;
            case "rounded":
            case "spacing":
                for (const [name, size] of tokenEntries(value, group)) {
                    const path = `${group}.${name}`;
                    rootVars.push(declaration(`--${group}-${name}`, cssValue(doc, scalar(size, path), path)));
                }
                break;
            case "typography":
                for (const [name, style] of tokenEntries(value, group)) {
                    const path = `typography.${name}`;
                    for (const [property, raw] of mapping(style, path)) {
                        const known = TYPOGRAPHY_PROPERTIES.get(property);
                        if (known === undefined) {
                            warnings.push(`${path}.${property}: unknown typography property, skipped`);
                            continue;
                        }
                        const where = `${path}.${property}`;
                        const css = typographyValue(property, cssValue(doc, scalar(raw, where), where));
                        rootVars.push(declaration(`--type-${name}-${known.suffix}`, css));
                    }
                    rules.push(rule(`.type-${name}`, typographyDeclarations(name, mapping(style, path))));
                }
                break;
            case "components":
                for (const [name, props] of tokenEntries(value, group)) {
                    rules.push(rule(`.ds-${name}`, componentDeclarations(doc, name, props, warnings)));
                }
                break;
        }
    }
    const blocks = [
        ...(rootVars.length === 0 ? [] : [rule(":root", rootVars)]),
        ...(darkVars.length === 0 ? [] : [
            `@media (prefers-color-scheme: dark) {\n${indentLines(rule(":root:not([data-theme=light])", darkVars))}\n}`,
            rule(":root[data-theme=dark]", darkVars),
        ]),
        ...rules,
    ];
    return {
        css: blocks.map((block) => `${block}\n`).join(""),
        warnings,
    };
}

function parseEntry(
    content: string,
    fail: (message: string) => DesignError,
): { key: string; value: YamlValue | undefined } {
    if (content === "-" || content.startsWith("- ")) {
        throw fail("sequences are not supported");
    }
    if (/^[{[]/.test(content)) {
        throw fail("flow collections are not supported");
    }
    if (/^["']/.test(content)) {
        throw fail("quoted keys are not supported");
    }
    const colon = content.search(/:(\s|$)/);
    if (colon < 1) {
        throw fail("expected `key: value`");
    }
    return {
        key: content.slice(0, colon).trimEnd(),
        value: parseValue(content.slice(colon + 1).trim(), fail),
    };
}

/**
 * The value of a `key: value` line: a scalar, or a map for a flow mapping; undefined for an empty value, which
 * opens a nested block mapping.
 */
function parseValue(raw: string, fail: (message: string) => DesignError): YamlValue | undefined {
    if (raw === "" || raw.startsWith("#")) {
        return undefined;
    }
    if (raw.startsWith('"') || raw.startsWith("'")) {
        return quoted(raw, fail);
    }
    if (raw.startsWith("{")) {
        return flowMapping(raw, fail);
    }
    if (raw.startsWith("[")) {
        throw fail("flow collections are not supported");
    }
    if (/^[&*]/.test(raw)) {
        throw fail("anchors and aliases are not supported");
    }
    if (/^[|>]/.test(raw)) {
        throw fail("multi-line scalars are not supported");
    }
    if (raw.startsWith("!")) {
        throw fail("tags are not supported");
    }
    const comment = raw.search(/\s#/);
    const value = (comment === -1 ? raw : raw.slice(0, comment)).trimEnd();
    if (/:(\s|$)/.test(value)) {
        throw fail("an unquoted value cannot contain `: `; quote it");
    }
    return value;
}

/**
 * A one-line flow mapping of scalars, `{ a: 1, b: "x, y", c: two words }`. Plain values end at `,` or `}`; a
 * trailing comma is tolerated. Nested collections are refused.
 */
function flowMapping(raw: string, fail: (message: string) => DesignError): YamlMap {
    const unclosed = (): DesignError => fail("a flow mapping must close on its line");
    const skipSpace = (from: number): number => {
        let next = from;
        while (/\s/.test(raw.charAt(next))) {
            next += 1;
        }
        return next;
    };
    const map: YamlMap = new Map();
    let index = 1;
    for (;;) {
        index = skipSpace(index);
        if (index >= raw.length) {
            throw unclosed();
        }
        if (raw.charAt(index) === "}") {
            break;
        }

        // 1. The key runs to a `: ` that comes before the next `,` or `}`.
        if (/["']/.test(raw.charAt(index))) {
            throw fail("quoted keys are not supported");
        }
        const keyEnd = raw.slice(index).search(/[,}]|:(\s|$)/);
        if (keyEnd === -1) {
            throw unclosed();
        }
        const key = raw.slice(index, index + keyEnd).trim();
        if (raw.charAt(index + keyEnd) !== ":" || key === "") {
            throw fail("expected `key: value` in a flow mapping");
        }
        if (/^[{[]/.test(key)) {
            throw fail("nested flow collections are not supported");
        }
        if (map.has(key)) {
            throw fail(`duplicate key "${key}"`);
        }

        // 2. The value is a quoted string or a plain scalar.
        index = skipSpace(index + keyEnd + 1);
        const first = raw.charAt(index);
        if (first === "{") {
            throw fail("nested flow mappings are not supported; quote a `{token.path}` reference");
        }
        if (first === "#") {
            throw fail("a value starting with `#` is a YAML comment; quote it");
        }
        if (first === "[") {
            throw fail("flow sequences are not supported");
        }
        if (first === '"' || first === "'") {
            const read = readQuoted(raw, index, fail);
            map.set(key, read.value);
            index = skipSpace(read.end);
        } else {
            const valueEnd = raw.slice(index).search(/[,}]|\s#/);
            if (valueEnd === -1 || /\s/.test(raw.charAt(index + valueEnd))) {
                throw unclosed();
            }
            const value = raw.slice(index, index + valueEnd).trim();
            if (value === "") {
                throw fail(`"${key}" has no value`);
            }
            if (/:(\s|$)/.test(value)) {
                throw fail("an unquoted value cannot contain `: `; quote it");
            }
            map.set(key, value);
            index += valueEnd;
        }

        // 3. A comma continues the mapping; the closing brace ends it.
        const separator = raw.charAt(index);
        if (separator === ",") {
            index += 1;
        } else if (separator === "") {
            throw unclosed();
        } else if (separator !== "}") {
            throw fail("expected `,` or `}` after the value");
        }
    }
    const rest = raw.slice(index + 1);
    if (rest !== "" && !/^\s+#/.test(rest)) {
        throw fail(`unexpected text after the closing }: ${rest.trim()}`);
    }
    return map;
}

function quoted(raw: string, fail: (message: string) => DesignError): string {
    const { value, end } = readQuoted(raw, 0, fail);
    const rest = raw.slice(end);
    if (rest !== "" && !/^\s+#/.test(rest)) {
        throw fail(`unexpected text after the closing quote: ${rest.trim()}`);
    }
    return value;
}

/** The string opened by the quote at `start`, and the index just past its closing quote. */
function readQuoted(
    raw: string,
    start: number,
    fail: (message: string) => DesignError,
): { value: string; end: number } {
    const quote = raw.charAt(start);
    let value = "";
    let index = start + 1;
    for (;;) {
        if (index >= raw.length) {
            throw fail("unterminated string (multi-line scalars are not supported)");
        }
        const char = raw.charAt(index);
        if (quote === "'" && char === "'") {
            if (raw.charAt(index + 1) !== "'") {
                break;
            }
            value += "'";
            index += 2;
            continue;
        }
        if (quote === '"' && char === '"') {
            break;
        }
        if (quote === '"' && char === "\\") {
            value += unescape(raw.charAt(index + 1), fail);
            index += 2;
            continue;
        }
        value += char;
        index += 1;
    }
    return { value, end: index + 1 };
}

function unescape(char: string, fail: (message: string) => DesignError): string {
    switch (char) {
        case '"':
        case "\\":
        case "/":
            return char;
        case "n":
            return "\n";
        case "t":
            return "\t";
        default:
            throw fail(`unsupported escape \\${char}`);
    }
}

function mapping(value: YamlValue, path: string): YamlMap {
    if (typeof value === "string") {
        throw new DesignError(`${DESIGN_FILE}: ${path} must be a mapping`);
    }
    return value;
}

function scalar(value: YamlValue, path: string): string {
    if (typeof value !== "string") {
        throw new DesignError(`${DESIGN_FILE}: ${path} must be a value, not a mapping`);
    }
    return value;
}

/** The entries of a token group, each name checked to be usable inside a CSS identifier. */
function tokenEntries(group: YamlValue, path: string): YamlMap {
    const entries = mapping(group, path);
    for (const name of entries.keys()) {
        if (!TOKEN_NAME.test(name)) {
            throw new DesignError(
                `${DESIGN_FILE}: ${path}.${name}: a token name may hold only letters, digits, - and _`,
            );
        }
    }
    return entries;
}

function themedColor(value: YamlMap, path: string): { light: string; dark: string } {
    const light = value.get("light");
    const dark = value.get("dark");
    if (value.size !== 2 || light === undefined || dark === undefined) {
        throw new DesignError(`${DESIGN_FILE}: ${path} must be a colour or a mapping of exactly light and dark`);
    }
    return {
        light: scalar(light, `${path}.light`),
        dark: scalar(dark, `${path}.dark`),
    };
}

/**
 * Resolves `{group.name}` token references to `var(...)` and refuses characters that would end the declaration,
 * the rule or the surrounding <style> element.
 */
function cssValue(doc: YamlMap, value: string, path: string): string {
    const resolved = value.replace(REFERENCE, (_match: string, reference: string) => {
        return referenceVar(doc, reference, path);
    });
    if (UNSAFE_CSS_VALUE.test(resolved)) {
        throw new DesignError(`${DESIGN_FILE}: ${path}: a value cannot contain ; { } < > or a line break`);
    }
    return resolved;
}

function referenceVar(doc: YamlMap, reference: string, path: string): string {
    const [group = "", name = "", property, ...rest] = reference.split(".");
    const unknown = new DesignError(`${DESIGN_FILE}: ${path}: unknown token reference {${reference}}`);
    const target = doc.get(group);
    const token = typeof target === "string" ? undefined : target?.get(name);
    if (token === undefined || rest.length > 0) {
        throw unknown;
    }
    const prefix = VAR_PREFIXES.get(group);
    if (prefix !== undefined && property === undefined) {
        return `var(--${prefix}-${name})`;
    }
    if (group !== "typography") {
        throw unknown;
    }
    if (property === undefined) {
        throw new DesignError(
            `${DESIGN_FILE}: ${path}: {${reference}} names a whole typography; use it as a component's typography`,
        );
    }
    const known = TYPOGRAPHY_PROPERTIES.get(property);
    if (known === undefined || typeof token === "string" || !token.has(property)) {
        throw unknown;
    }
    return `var(--type-${name}-${known.suffix})`;
}

/** Font families with spaces get quoted; bare feature tags get the quotes `font-feature-settings` requires. */
function typographyValue(property: string, value: string): string {
    if (property !== "fontFamily" && property !== "fontFeature") {
        return value;
    }
    return value
        .split(",")
        .map((part) => part.trim())
        .map((part) => {
            if (/^["']/.test(part) || part.startsWith("var(")) {
                return part;
            }
            if (property === "fontFamily") {
                return /\s/.test(part) ? `"${part}"` : part;
            }
            if (part === "normal") {
                return part;
            }
            const [tag = "", ...setting] = part.split(/\s+/);
            return [`"${tag}"`, ...setting].join(" ");
        })
        .join(", ");
}

function typographyDeclarations(name: string, style: YamlMap): string[] {
    return [...style.keys()].flatMap((property) => {
        const known = TYPOGRAPHY_PROPERTIES.get(property);
        return known === undefined ? [] : [declaration(known.css, `var(--type-${name}-${known.suffix})`)];
    });
}

function componentDeclarations(doc: YamlMap, name: string, props: YamlValue, warnings: string[]): string[] {
    const declarations: string[] = [];
    for (const [property, raw] of mapping(props, `components.${name}`)) {
        const path = `components.${name}.${property}`;
        const value = scalar(raw, path);
        if (property === "typography") {
            declarations.push(...componentTypography(doc, value, path));
            continue;
        }
        const css = COMPONENT_PROPERTIES.get(property);
        if (css === undefined) {
            warnings.push(`${path}: unmapped component property, skipped`);
            continue;
        }
        declarations.push(declaration(css, cssValue(doc, value, path)));
    }
    return declarations;
}

function componentTypography(doc: YamlMap, value: string, path: string): string[] {
    const match = /^\{typography\.([^.{}]+)\}$/.exec(value);
    if (match === null) {
        throw new DesignError(`${DESIGN_FILE}: ${path} must be a reference like {typography.body-md}`);
    }
    const name = match[1] ?? "";
    const typography = doc.get("typography");
    const style = typeof typography === "string" ? undefined : typography?.get(name);
    if (style === undefined || typeof style === "string") {
        throw new DesignError(`${DESIGN_FILE}: ${path}: unknown token reference {typography.${name}}`);
    }
    return typographyDeclarations(name, style);
}

function declaration(property: string, value: string): string {
    return `${property}: ${value};`;
}

function rule(selector: string, declarations: string[]): string {
    return [
        `${selector} {`,
        ...declarations.map((line) => `    ${line}`),
        "}",
    ].join("\n");
}

function indentLines(text: string): string {
    return text.split("\n").map((line) => `    ${line}`).join("\n");
}
