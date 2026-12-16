import { createHash } from "node:crypto";
import { closeSync, constants, mkdirSync, openSync, readFileSync, renameSync, statSync, writeSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Command } from "commander";
import { bareId, StitchClient, StitchError, StitchToolError } from "./stitch-client.ts";
import type { FetchLike, Generation, StitchScreen } from "./stitch-client.ts";

const STATE_FILE = ".ac/design/stitch.json";
const SCREEN_DIR = ".ac/design/stitch";
const STEM_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const SCREEN_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const DEVICES = ["MOBILE", "DESKTOP", "TABLET", "AGNOSTIC"] as const;
const CREATIVE_RANGES = ["REFINE", "EXPLORE", "REIMAGINE"] as const;
const ASPECTS = ["LAYOUT", "COLOR_SCHEME", "IMAGES", "TEXT_FONT", "TEXT_CONTENT"] as const;
const MAX_VARIANTS = 5;

interface ScreenRecord {
    screenId: string;
    title: string;
    html: string;
    png: string;
}

interface StitchState {
    projectId?: string;
    title?: string;
    designSystem?: { assetId: string; designMdSha256: string };
    screens: Record<string, ScreenRecord>;
}

/** Test seams: everything the commands reach outside the process through. */
export interface StitchRuntime {
    readonly fetch?: FetchLike;
    readonly env?: Record<string, string | undefined>;
    readonly stdout?: (line: string) => void;
    /** Reports a failure; the default prints it to stderr and sets a non-zero exit code. */
    readonly fail?: (message: string) => void;
}

interface DirOpts {
    readonly dir: string;
}

interface ProjectOpts extends DirOpts {
    readonly title?: string;
    readonly device?: string;
    readonly designMd: boolean;
}

interface GenerationOpts extends DirOpts {
    readonly prompt?: string;
    readonly promptFile?: string;
    readonly device?: string;
    readonly model?: string;
}

interface VariantsOpts extends GenerationOpts {
    readonly count: string;
    readonly range: string;
    readonly aspect: string[];
}

interface UploadOpts extends DirOpts {
    readonly html: string;
    readonly png?: string;
}

interface Session {
    readonly root: string;
    readonly client: StitchClient;
    readonly state: StitchState;
    readonly out: (line: string) => void;
}

/** Registers `ac stitch` and its subcommands on `program`. Failures print one line to stderr and exit 1. */
export function registerStitchCommands(program: Command, runtime: StitchRuntime = {}): void {
    const env = runtime.env ?? process.env;
    const out = runtime.stdout ?? ((line: string): void => void process.stdout.write(`${line}\n`));
    const fail = runtime.fail ?? ((message: string): void => {
        process.stderr.write(`${message}\n`);
        process.exitCode = 1;
    });
    const newClient = (): StitchClient => new StitchClient({
        apiKey: env.STITCH_API_KEY,
        fetch: runtime.fetch,
    });
    const open = (opts: DirOpts): Session => {
        const root = resolve(opts.dir);
        return { root, client: newClient(), state: readState(root), out };
    };
    const guarded = <A extends unknown[]>(action: (...args: A) => Promise<void>) =>
        async (...args: A): Promise<void> => {
            try {
                await action(...args);
            } catch (error) {
                if (!(error instanceof StitchError)) {
                    throw error;
                }
                fail(error.message);
            }
        };

    const stitch = program
        .command("stitch")
        .description("Design with Google Stitch through its API (STITCH_API_KEY): one Stitch project per repo, "
            + "screens saved under <project>/.ac/design/stitch/.");
    const sub = (spec: string, description: string): Command => stitch
        .command(spec)
        .description(description)
        .option("--dir <path>", "Project root holding .ac/design/.", process.cwd());
    const withGeneration = (command: Command): Command => command
        .option("--prompt <text>", "The prompt.")
        .option("--prompt-file <path>", "A file inside the project holding the prompt.")
        .option("--device <type>", `Device type: ${DEVICES.join("|")}.`)
        .option("--model <id>", "Stitch model id.");

    sub("status", "Show whether the API key is set and works, and the project and design system on record.")
        .action(guarded(async (opts: DirOpts): Promise<void> => {
            const root = resolve(opts.dir);
            const state = readState(root);
            const hasKey = (env.STITCH_API_KEY?.trim() ?? "") !== "";
            out(`key: ${hasKey ? "set" : "not set"}`);
            if (hasKey) {
                await newClient().listProjects(1);
                out("api: ok");
            }
            out(`project: ${state.projectId === undefined ? "none" : `${state.projectId} (${state.title ?? ""})`}`);
            out(`design system: ${state.designSystem?.assetId ?? "none"}`);
            out(`screens: ${Object.keys(state.screens).length}`);
        }));

    sub("project", "Find or create this repo's Stitch project and import DESIGN.md as its design system.")
        .option("--title <value>", "Project title to find or create (defaults to the folder name).")
        .option("--device <type>", `Device type of the DESIGN.md screen: ${DEVICES.join("|")}.`)
        .option("--no-design-md", "Skip the DESIGN.md import.")
        .action(guarded(async (opts: ProjectOpts): Promise<void> => {
            const device = parseDevice(opts.device);
            await resolveProject(open(opts), opts.title, opts.designMd, device);
        }));

    withGeneration(sub("generate <stem>", "Generate screens from a prompt and save them as <stem>."))
        .action(guarded(async (stem: string, opts: GenerationOpts): Promise<void> => {
            stemOf(stem);
            const session = open(opts);
            const args = generationArgs(session, opts);
            if (session.state.designSystem !== undefined) {
                // The tool schema names the design system as `assets/<id>`.
                args.designSystem = `assets/${session.state.designSystem.assetId}`;
            }
            const generation = await session.client.generateScreens("generate_screen_from_text", args);
            await saveGeneration(session, generation, (index) => index === 0 ? stem : `${stem}-${index + 1}`);
        }));

    withGeneration(sub("variants <stem>", "Generate variants of <stem> and save them as <stem>-v1, <stem>-v2..."))
        .option("--count <n>", `Number of variants, 1 to ${MAX_VARIANTS}.`, "3")
        .option("--range <value>", `Creative range: ${CREATIVE_RANGES.join("|")}.`, "EXPLORE")
        .option("--aspect <value>", `Aspect to vary, repeatable: ${ASPECTS.join("|")}.`, collect, [])
        .action(guarded(async (stem: string, opts: VariantsOpts): Promise<void> => {
            const session = open(opts);
            const count = Number(opts.count);
            if (!Number.isInteger(count) || count < 1 || count > MAX_VARIANTS) {
                throw new StitchError(`--count must be an integer from 1 to ${MAX_VARIANTS}`);
            }
            const aspects = opts.aspect.map((aspect) => parseOneOf(aspect, ASPECTS, "--aspect"));
            const args = generationArgs(session, opts, stem);
            args.variantOptions = {
                variantCount: count,
                creativeRange: parseOneOf(opts.range, CREATIVE_RANGES, "--range"),
                ...(aspects.length === 0 ? {} : { aspects }),
            };
            const generation = await session.client.generateScreens("generate_variants", args);
            await saveGeneration(session, generation, (index) => `${stem}-v${index + 1}`);
        }));

    withGeneration(sub("edit <stem>", "Edit <stem> with a prompt; the result replaces its files and screen id."))
        .action(guarded(async (stem: string, opts: GenerationOpts): Promise<void> => {
            const session = open(opts);
            const args = generationArgs(session, opts, stem);
            const generation = await session.client.generateScreens("edit_screens", args);
            await saveGeneration(session, generation, (index) => index === 0 ? stem : `${stem}-${index + 1}`);
        }));

    sub("pull <stem>", "Fetch the current HTML and screenshot of <stem> again.")
        .action(guarded(async (stem: string, opts: DirOpts): Promise<void> => {
            const session = open(opts);
            const record = knownScreen(session.state, stem);
            const screen = await session.client.getScreen(screenResource(session.state, record));
            await saveScreens(session, [screen], () => stem);
        }));

    sub("adopt <stem> <screenId>", "Record an existing Stitch screen (one made in the Stitch UI, or lost to a timeout) "
        + "as <stem> and download it.")
        .action(guarded(async (stem: string, screenId: string, opts: DirOpts): Promise<void> => {
            stemOf(stem);
            if (!SCREEN_ID_PATTERN.test(screenId)) {
                throw new StitchError(`A screen id must match ${SCREEN_ID_PATTERN.source}, got "${screenId}"`);
            }
            const session = open(opts);
            const screen = await session.client.getScreen(`projects/${projectIdOf(session.state)}/screens/${screenId}`);
            if (screen.screenType === "DOCUMENT") {
                throw new StitchError(`Screen ${screenId} is a DESIGN.md document, not a drawn screen`);
            }
            await saveScreens(session, [screen], () => stem);
        }));

    sub("upload <stem>", "Replace the HTML (and optionally the screenshot) of <stem> in Stitch.")
        .requiredOption("--html <path>", "HTML file inside the project.")
        .option("--png <path>", "Screenshot PNG inside the project.")
        .action(guarded(async (stem: string, opts: UploadOpts): Promise<void> => {
            const session = open(opts);
            const record = knownScreen(session.state, stem);
            const html = readFileSync(projectFile(session.root, opts.html, "--html"));
            const png = opts.png === undefined ? undefined : readFileSync(projectFile(session.root, opts.png, "--png"));
            await session.client.updateScreen({
                name: screenResource(session.state, record),
                htmlCodeBase64: html.toString("base64"),
                ...(png === undefined ? {} : { screenshotBase64: png.toString("base64") }),
                updateMask: png === undefined ? ["html_code"] : ["html_code", "screenshot"],
            });
            out(`uploaded ${stem} ${record.screenId}`);
        }));
}

/** Stored project, else the project titled `title`, else a new one; then DESIGN.md as the design system. */
async function resolveProject(
    session: Session,
    requestedTitle: string | undefined,
    importDesignMd: boolean,
    device: string | undefined,
): Promise<void> {
    const { client, state, root, out } = session;
    // The title a project is searched or created by: the flag, else the one recorded when it was first made.
    const title = requestedTitle ?? state.title ?? basename(root);
    // 1. The stored id wins while Stitch still answers for it; a tool error means it is gone, so search by title.
    let projectId = state.projectId;
    let source = "reused";
    let projectTitle = state.title ?? title;
    if (projectId !== undefined) {
        try {
            projectTitle = (await client.getProject(projectId)).title ?? projectTitle;
        } catch (error) {
            if (!(error instanceof StitchToolError)) {
                throw error;
            }
            projectId = undefined;
        }
    }
    // 2. Never adopt a project by anything but an exact title match, so repos do not share one.
    if (projectId === undefined) {
        const found = await client.findProjectByTitle(title);
        const project = found ?? await client.createProject(title);
        source = found === undefined ? "created" : "found";
        projectId = bareId(project.name);
        projectTitle = project.title ?? title;
    }
    if (projectId !== state.projectId) {
        // The design system and the screens belonged to the previous project.
        delete state.designSystem;
        state.screens = {};
    }
    state.projectId = projectId;
    state.title = projectTitle;
    writeState(root, state);

    // 3. Import DESIGN.md only when its content changed since the last import.
    let designSystem = "none";
    const designMdPath = join(root, "DESIGN.md");
    if (importDesignMd && statSync(designMdPath, { throwIfNoEntry: false })?.isFile() === true) {
        const designMd = readFileSync(designMdPath);
        const sha = createHash("sha256").update(designMd).digest("hex");
        if (state.designSystem?.designMdSha256 === sha) {
            designSystem = "unchanged";
        } else {
            const instance = await client.uploadDesignMd(projectId, designMd);
            const { assetId } = await client.createDesignSystemFromDesignMd(projectId, instance, device);
            state.designSystem = { assetId, designMdSha256: sha };
            writeState(root, state);
            designSystem = "imported";
        }
    } else if (state.designSystem !== undefined) {
        designSystem = "unchanged";
    }
    out(`project ${projectId} ${projectTitle} (${source})`);
    out(`design system: ${designSystem}${state.designSystem === undefined ? "" : ` ${state.designSystem.assetId}`}`);
}

/** The arguments every generation tool shares, with the prompt read from the flag or a file inside the root. */
function generationArgs(
    session: Session,
    opts: GenerationOpts,
    stem?: string,
): { projectId: string } & Record<string, unknown> {
    const { state } = session;
    const device = parseDevice(opts.device);
    return {
        projectId: projectIdOf(state),
        prompt: readPrompt(session.root, opts),
        ...(stem === undefined ? {} : { selectedScreenIds: [knownScreen(state, stem).screenId] }),
        ...(device === undefined ? {} : { deviceType: device }),
        ...(opts.model === undefined ? {} : { modelId: opts.model }),
    };
}

function readPrompt(root: string, opts: GenerationOpts): string {
    if ((opts.prompt === undefined) === (opts.promptFile === undefined)) {
        throw new StitchError("Pass exactly one of --prompt and --prompt-file");
    }
    const prompt = opts.prompt ?? readFileSync(projectFile(root, opts.promptFile ?? "", "--prompt-file"), "utf8");
    if (prompt.trim() === "") {
        throw new StitchError("The prompt is empty");
    }
    return prompt;
}

/** Saves a generation's screens, then prints what Stitch said about them, which its tools ask to show the user. */
async function saveGeneration(
    session: Session,
    generation: Generation,
    stemFor: (index: number) => string,
): Promise<void> {
    await saveScreens(session, generation.screens, stemFor);
    for (const note of generation.notes) {
        session.out(`stitch: ${note.replace(/\s+/g, " ").trim()}`);
    }
    for (const suggestion of generation.suggestions) {
        session.out(`suggestion: ${suggestion}`);
    }
}

/**
 * Records each screen under the stem `stemFor(index)` in stitch.json, then downloads its HTML and screenshot.
 * The record comes first: a generation spends the user's quota, so a failed download must not lose the screen,
 * and `ac stitch pull <stem>` can fetch the files again.
 */
async function saveScreens(
    session: Session,
    screens: readonly StitchScreen[],
    stemFor: (index: number) => string,
): Promise<void> {
    const { client, root, state, out } = session;
    const saved = screens.map((screen, index) => {
        const stem = stemOf(stemFor(index));
        const html = `${SCREEN_DIR}/${stem}.html`;
        const png = `${SCREEN_DIR}/${stem}.png`;
        state.screens[stem] = { screenId: screen.id, title: screen.title ?? stem, html, png };
        return { screen, stem, html, png };
    });
    writeState(root, state);
    mkdirSync(join(root, SCREEN_DIR), { recursive: true });
    for (const { screen: listed, stem, html, png } of saved) {
        // A generation result may lack the file names get_screen carries.
        const screen = listed.htmlCode !== undefined && listed.screenshot !== undefined
            ? listed
            : await client.getScreen(listed.name);
        if (screen.htmlCode === undefined || screen.screenshot === undefined) {
            throw new StitchError(`Screen ${listed.id} has no HTML or screenshot yet; run \`ac stitch pull ${stem}\``);
        }
        const [text, bytes] = await Promise.all([
            client.downloadHtml(screen.htmlCode),
            client.downloadImage(screen.screenshot),
        ]);
        writeAtomic(join(root, html), text);
        writeAtomic(join(root, png), bytes);
        out(`${stem} ${listed.id} ${html} ${png}`);
    }
}

function knownScreen(state: StitchState, stem: string): ScreenRecord {
    const record = state.screens[stemOf(stem)];
    if (record === undefined) {
        throw new StitchError(`No screen "${stem}" on record in ${STATE_FILE}`);
    }
    return record;
}

function screenResource(state: StitchState, record: ScreenRecord): string {
    return `projects/${projectIdOf(state)}/screens/${record.screenId}`;
}

function projectIdOf(state: StitchState): string {
    if (state.projectId === undefined) {
        throw new StitchError("No Stitch project on record: run `ac stitch project` first");
    }
    return state.projectId;
}

function stemOf(stem: string): string {
    if (!STEM_PATTERN.test(stem)) {
        throw new StitchError(`A stem must match ${STEM_PATTERN.source}, got "${stem}"`);
    }
    return stem;
}

function parseDevice(value: string | undefined): string | undefined {
    return value === undefined ? undefined : parseOneOf(value, DEVICES, "--device");
}

function parseOneOf<T extends string>(value: string, allowed: readonly T[], flag: string): T {
    const match = allowed.find((candidate) => candidate === value);
    if (match === undefined) {
        throw new StitchError(`${flag} must be one of ${allowed.join(", ")}`);
    }
    return match;
}

function collect(value: string, previous: string[]): string[] {
    return [...previous, value];
}

/** Resolves an existing file inside the project root to its absolute path. */
function projectFile(root: string, path: string, flag: string): string {
    const absolute = resolve(root, path);
    const inside = relative(root, absolute);
    if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
        throw new StitchError(`${flag} must name a file inside the project, got "${path}"`);
    }
    if (!statSync(absolute, { throwIfNoEntry: false })?.isFile()) {
        throw new StitchError(`${flag} file not found: ${path} (relative to ${root})`);
    }
    return absolute;
}

function readState(root: string): StitchState {
    const path = join(root, STATE_FILE);
    if (statSync(path, { throwIfNoEntry: false }) === undefined) {
        return { screens: {} };
    }
    let raw: unknown;
    try {
        raw = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
        if (!(error instanceof SyntaxError)) {
            throw error;
        }
        throw new StitchError(`${STATE_FILE} is not valid JSON`);
    }
    return parseState(raw);
}

function parseState(raw: unknown): StitchState {
    const record = asRecord(raw, STATE_FILE);
    const screens: Record<string, ScreenRecord> = {};
    for (const [stem, entry] of Object.entries(asRecord(record.screens ?? {}, "screens"))) {
        const screen = asRecord(entry, `screens.${stem}`);
        screens[stem] = {
            screenId: text(screen, "screenId", `screens.${stem}`),
            title: text(screen, "title", `screens.${stem}`),
            html: text(screen, "html", `screens.${stem}`),
            png: text(screen, "png", `screens.${stem}`),
        };
    }
    const state: StitchState = { screens };
    if (record.projectId !== undefined) {
        state.projectId = text(record, "projectId", STATE_FILE);
        state.title = record.title === undefined ? state.projectId : text(record, "title", STATE_FILE);
    }
    if (record.designSystem !== undefined) {
        const designSystem = asRecord(record.designSystem, "designSystem");
        state.designSystem = {
            assetId: text(designSystem, "assetId", "designSystem"),
            designMdSha256: text(designSystem, "designMdSha256", "designSystem"),
        };
    }
    return state;
}

function asRecord(value: unknown, where: string): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new StitchError(`${where} must be an object in ${STATE_FILE}`);
    }
    return Object.fromEntries(Object.entries(value));
}

function text(record: Record<string, unknown>, key: string, where: string): string {
    const value = record[key];
    if (typeof value !== "string" || value === "") {
        throw new StitchError(`${where}.${key} must be a non-empty string in ${STATE_FILE}`);
    }
    return value;
}

function writeState(root: string, state: StitchState): void {
    const path = join(root, STATE_FILE);
    mkdirSync(dirname(path), { recursive: true });
    const document = {
        projectId: state.projectId,
        title: state.title,
        ...(state.designSystem === undefined ? {} : { designSystem: state.designSystem }),
        screens: state.screens,
    };
    writeAtomic(path, `${JSON.stringify(document, null, 2)}\n`);
}

/** Writes through a sibling temp file and a rename, so the target is either old or new, never partial. */
function writeAtomic(path: string, content: string | Uint8Array): void {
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
