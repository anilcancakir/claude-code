import {
    closeSync,
    constants,
    openSync,
    readdirSync,
    readFileSync,
    renameSync,
    statSync,
    writeSync,
} from "node:fs";
import { join } from "node:path";
import { DesignError, readDesignTokens } from "./design-tokens.ts";
import type { TokenCss } from "./design-tokens.ts";

export const COMPONENTS_DIR = ".ac/design/components";
export const SCREENS_DIR = ".ac/design/screens";
export const PROMPTS_DIR = ".ac/design/prompts";

/** The built-in region that holds the token CSS; a component may not take its name. */
export const TOKENS_REGION = "tokens";

const MAX_DEPTH = 8;
const COMPONENT_NAME = /^[a-z][a-z0-9-]*$/;
const MARKER = /<!--\s*(\/?)ac:(\S*?)(?:\s+([\s\S]*?))?\s*-->/g;
const DEFAULTS_LINE = /^<!--\s*ac:defaults\s+([\s\S]*?)\s*-->[ \t]*(?:\r?\n|$)/;
const SLOT = /\{\{\{\s*([A-Za-z_][A-Za-z0-9_-]*)\s*\}\}\}|\{\{\s*([A-Za-z_][A-Za-z0-9_-]*)\s*\}\}/g;
const MARKER_OR_SLOT = new RegExp(`<!--\\s*\\/?ac:[\\s\\S]*?-->|${SLOT.source}`, "g");
/** Inside marker JSON: a slot that is a whole JSON string (groups 1, 2), or a slot within a string (3, 4). */
const JSON_SLOT = new RegExp(`"(?:${SLOT.source})"|${SLOT.source}`, "g");

export interface BuildOptions {
    /** Screen file names without `.html`; every screen when empty or absent. */
    readonly stems?: readonly string[];
    /** Compute only: write nothing. */
    readonly check?: boolean;
}

export interface BuildReport {
    readonly screens: number;
    /** Project-relative paths of the screens whose content changed (or would, under `check`). */
    readonly changed: string[];
    readonly warnings: string[];
}

/** A component a param value places: `{"ac": name, ...params}`; `params` is validated JSON without `ac`. */
interface NestedComponent {
    readonly name: string;
    readonly params: Readonly<Record<string, unknown>>;
}

/** A text value (numbers and booleans stringified), or the components an object or array value places. */
type ParamValue = string | readonly NestedComponent[];

type Params = ReadonlyMap<string, ParamValue>;

interface Region {
    readonly name: string;
    readonly params: Params;
    readonly line: number;
    readonly innerStart: number;
    readonly innerEnd: number;
}

interface ComponentPartial {
    readonly name: string;
    readonly source: string;
    readonly body: string;
    readonly firstLine: number;
    readonly defaults: Params;
}

/**
 * Rebuilds the marked regions of `.ac/design/screens/*.html` under `root` from the component partials and
 * DESIGN.md. Every screen is computed before any is written, so an error leaves every file as it was.
 */
export function buildScreens(root: string, options: BuildOptions = {}): BuildReport {
    // 1. `tokens` is the built-in region, so a partial of that name could never be reached.
    if (statSync(join(root, COMPONENTS_DIR, `${TOKENS_REGION}.html`), { throwIfNoEntry: false }) !== undefined) {
        throw new DesignError(`${COMPONENTS_DIR}/${TOKENS_REGION}.html: "${TOKENS_REGION}" is a reserved name`);
    }

    // 2. Pick the screens; a stem is checked against the listing, so it cannot leave the screens folder.
    const screens = selectScreens(root, options.stems ?? []);

    // 3. Compute every output first.
    const builder = new DesignBuilder(root);
    const outputs = screens.map((file) => {
        const path = join(root, SCREENS_DIR, file);
        const source = `${SCREENS_DIR}/${file}`;
        const before = readFileSync(path, "utf8");
        return { path, source, before, after: builder.expand(before, source, 1, []) };
    });

    // 4. Write only what changed.
    const changed = outputs.filter(({ before, after }) => before !== after);
    if (options.check !== true) {
        for (const { path, after } of changed) {
            writeAtomic(path, after);
        }
    }
    return {
        screens: screens.length,
        changed: changed.map(({ source }) => source),
        warnings: builder.warnings,
    };
}

/** The screen file names (`<stem>.html`) under `root`: every screen sorted, or the named ones after a check. */
export function selectScreens(root: string, stems: readonly string[]): string[] {
    const dir = join(root, SCREENS_DIR);
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
        throw new DesignError(`no ${SCREENS_DIR}/ in ${root} (run \`ac design init\`)`);
    }
    const all = readdirSync(dir).filter((file) => file.endsWith(".html")).sort();
    if (stems.length === 0) {
        return all;
    }
    const picked = [...new Set(stems.map((stem) => (stem.endsWith(".html") ? stem : `${stem}.html`)))];
    for (const file of picked) {
        if (!all.includes(file)) {
            throw new DesignError(`unknown screen "${file.slice(0, -".html".length)}": no ${SCREENS_DIR}/${file}`);
        }
    }
    return picked;
}

class DesignBuilder {
    readonly warnings: string[] = [];
    private readonly partials = new Map<string, ComponentPartial>();
    private tokens: TokenCss | undefined;

    constructor(private readonly root: string) {}

    /**
     * Replaces the inner content of every outermost region in `text`, keeping the markers. `chain` holds the
     * components being expanded around `text`; `via` names the marker that led here, for error messages.
     */
    expand(text: string, source: string, firstLine: number, chain: readonly string[], via?: string): string {
        let output = "";
        let cursor = 0;
        for (const region of outermostRegions(text, source, firstLine)) {
            const at = `${source}:${region.line}${via === undefined ? "" : ` via ${via}`}`;
            output += text.slice(cursor, region.innerStart) + this.render(region, at, chain);
            cursor = region.innerEnd;
        }
        return output + text.slice(cursor);
    }

    private render(region: Region, at: string, chain: readonly string[]): string {
        if (region.name === TOKENS_REGION) {
            return this.tokenStyle(at);
        }
        if (chain.includes(region.name)) {
            throw new DesignError(`${at}: component cycle ${[...chain, region.name].join(" -> ")}`);
        }
        if (chain.length >= MAX_DEPTH) {
            throw new DesignError(
                `${at}: components nest deeper than ${MAX_DEPTH} (${[...chain, region.name].join(" -> ")})`,
            );
        }
        const partial = this.partial(region.name, at);
        const filled = fillSlots(partial, region.params, at);
        return this.expand(filled, partial.source, partial.firstLine, [...chain, region.name], at);
    }

    private tokenStyle(at: string): string {
        if (this.tokens === undefined) {
            const tokens = readDesignTokens(this.root);
            if (tokens === undefined) {
                throw new DesignError(`${at}: the ${TOKENS_REGION} region needs DESIGN.md at the project root`);
            }
            this.tokens = tokens;
            this.warnings.push(...tokens.warnings);
        }
        return `<style data-ac-tokens>\n${this.tokens.css}</style>`;
    }

    private partial(name: string, at: string): ComponentPartial {
        const cached = this.partials.get(name);
        if (cached !== undefined) {
            return cached;
        }
        const source = `${COMPONENTS_DIR}/${name}.html`;
        const path = join(this.root, COMPONENTS_DIR, `${name}.html`);
        if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
            throw new DesignError(`${at}: unknown component "${name}" (no ${source})`);
        }
        const text = readFileSync(path, "utf8");
        const defaults = DEFAULTS_LINE.exec(text);
        const partial: ComponentPartial = {
            name,
            source,
            body: defaults === null ? text : text.slice(defaults[0].length),
            firstLine: defaults === null ? 1 : 2,
            defaults: defaults === null ? new Map() : parseParams(defaults[1] ?? "", `${source}:1`),
        };
        this.partials.set(name, partial);
        return partial;
    }
}

/**
 * The outermost regions of `text` in order, after checking that every marker in it pairs up. Inner markers
 * are only checked: the outermost region's content is regenerated as a whole.
 */
function outermostRegions(text: string, source: string, firstLine: number): Region[] {
    const regions: Region[] = [];
    const open: Array<{ name: string; params: Params; line: number; end: number }> = [];
    let line = firstLine;
    let scanned = 0;
    for (const match of text.matchAll(MARKER)) {
        const start = match.index;
        line += countNewlines(text, scanned, start);
        scanned = start;
        const at = `${source}:${line}`;
        const [marker, slash, name = "", rawParams = ""] = match;
        if (!COMPONENT_NAME.test(name)) {
            throw new DesignError(`${at}: invalid component name "${name}" (expected [a-z][a-z0-9-]*)`);
        }
        if (slash === "") {
            const params: Params = rawParams === "" ? new Map() : parseParams(rawParams, at);
            open.push({ name, params, line, end: start + marker.length });
            continue;
        }
        if (rawParams !== "") {
            throw new DesignError(`${at}: the closing marker of ac:${name} takes no params`);
        }
        const innermost = open.pop();
        if (innermost === undefined) {
            throw new DesignError(`${at}: /ac:${name} closes nothing`);
        }
        if (innermost.name !== name) {
            throw new DesignError(
                `${at}: /ac:${name} does not close ac:${innermost.name} (opened at line ${innermost.line})`,
            );
        }
        if (open.length === 0) {
            regions.push({
                name,
                params: innermost.params,
                line: innermost.line,
                innerStart: innermost.end,
                innerEnd: start,
            });
        }
    }
    const unclosed = open.at(-1);
    if (unclosed !== undefined) {
        throw new DesignError(`${source}:${unclosed.line}: ac:${unclosed.name} is never closed`);
    }
    return regions;
}

function countNewlines(text: string, from: number, to: number): number {
    let count = 0;
    for (let index = text.indexOf("\n", from); index !== -1 && index < to; index = text.indexOf("\n", index + 1)) {
        count += 1;
    }
    return count;
}

/**
 * A marker's JSON object. A value is a string, number or boolean (kept as a string), a `{"ac": name, ...}`
 * component, or an array of components.
 */
function parseParams(raw: string, at: string): Params {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        if (error instanceof SyntaxError) {
            throw new DesignError(`${at}: invalid params JSON (${error.message})`);
        }
        throw error;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new DesignError(`${at}: params must be a JSON object`);
    }
    const params = new Map<string, ParamValue>();
    for (const [key, value] of Object.entries(parsed)) {
        params.set(key, paramValue(value, `param "${key}"`, at));
    }
    return params;
}

function paramValue(value: unknown, path: string, at: string): ParamValue {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        return String(value);
    }
    if (Array.isArray(value)) {
        return value.map((item: unknown, index) => nestedComponent(item, `${path}[${index}]`, at));
    }
    if (typeof value === "object" && value !== null) {
        return [nestedComponent(value, path, at)];
    }
    throw new DesignError(
        `${at}: ${path} must be a string, number, boolean, a {"ac": "<component>"} object or an array of them`,
    );
}

/** Validates a `{"ac": name, ...}` value down to its leaves, so serialising it back cannot fail later. */
function nestedComponent(value: unknown, path: string, at: string): NestedComponent {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new DesignError(`${at}: ${path} must be a {"ac": "<component>"} object`);
    }
    const { ac: name, ...params } = value as Record<string, unknown>;
    if (typeof name !== "string" || !COMPONENT_NAME.test(name)) {
        throw new DesignError(`${at}: ${path} needs an "ac" key naming a component ([a-z][a-z0-9-]*)`);
    }
    for (const [key, inner] of Object.entries(params)) {
        paramValue(inner, `${path}.${key}`, at);
    }
    return { name, params };
}

/**
 * `{{key}}` takes the HTML-escaped value, `{{{key}}}` the raw one; a marker param wins over a default. A component
 * value becomes its markers either way, since that is markup the build generates. Inside a nested marker's JSON,
 * a slot that is a whole JSON string takes the value as JSON (so a component passes through), and a slot within a
 * string takes the text JSON-escaped; the inner component's own slot then decides the HTML escaping.
 */
function fillSlots(partial: ComponentPartial, params: Params, at: string): string {
    const lookup = (key: string): ParamValue => {
        const value = params.get(key) ?? partial.defaults.get(key);
        if (value === undefined) {
            throw new DesignError(`${at}: component "${partial.name}" needs param "${key}", which has no default`);
        }
        return value;
    };
    const fillJson = (marker: string): string => marker.replace(
        JSON_SLOT,
        (_slot: string, wholeRaw?: string, wholeEscaped?: string, raw?: string, escaped?: string) => {
            const whole = wholeRaw ?? wholeEscaped;
            if (whole !== undefined) {
                return markerJson(jsonValue(lookup(whole)));
            }
            const key = raw ?? escaped ?? "";
            const value = lookup(key);
            if (typeof value !== "string") {
                throw new DesignError(
                    `${at}: param "${key}" holds a component; pass it as a whole JSON value, "{{${key}}}"`,
                );
            }
            return markerJson(JSON.stringify(value)).slice(1, -1);
        },
    );
    return partial.body.replace(MARKER_OR_SLOT, (match: string, raw?: string, escaped?: string) => {
        if (match.startsWith("<!--")) {
            return fillJson(match);
        }
        const value = lookup(raw ?? escaped ?? "");
        if (typeof value !== "string") {
            return nestedMarkup(value);
        }
        return raw === undefined ? escapeHtml(value) : value;
    });
}

/** Empty marker pairs for the components; the recursive build fills them in. */
function nestedMarkup(components: readonly NestedComponent[]): string {
    return components.map(({ name, params }) => {
        const json = Object.keys(params).length === 0 ? "" : ` ${markerJson(JSON.stringify(params))}`;
        return `<!-- ac:${name}${json} --><!-- /ac:${name} -->`;
    }).join("");
}

function jsonValue(value: ParamValue): string {
    return typeof value === "string"
        ? JSON.stringify(value)
        : JSON.stringify(value.map(({ name, params }) => ({ ac: name, ...params })));
}

/** JSON written into a marker comment, with `<` and `>` escaped so neither `<!--` nor `-->` can appear in it. */
function markerJson(json: string): string {
    return json.replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/** Writes through a sibling temp file and a rename, so the target is either old or new, never partial. */
export function writeAtomic(path: string, content: string | Uint8Array): void {
    const temporary = `${path}.${process.pid}.tmp`;
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW;
    const fd = openSync(temporary, flags, 0o644);
    try {
        writeSync(fd, typeof content === "string" ? Buffer.from(content) : content);
    } finally {
        closeSync(fd);
    }
    renameSync(temporary, path);
}
