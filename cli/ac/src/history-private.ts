import { homedir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";

/**
 * Which projects a search leaves out because the user keeps them to themselves.
 *
 * The archive holds every project on the machine, so an agent of one project reads what was said in another and
 * may act on it there. Projects listed as private are searchable only from a session started inside one of them.
 * They form one group, so a project and the tools that belong to it keep seeing each other.
 */

/** Private project folders, separated by `:`, for example `~/Code/app:~/Code/tool`. */
export const HISTORY_PRIVATE_PROJECTS_ENV = "AC_HISTORY_PRIVATE_PROJECTS";

export interface HistoryPrivacyOptions {
    readonly env?: Record<string, string | undefined>;
    readonly home?: string;
    /** Where the session started when `CLAUDE_PROJECT_DIR` is unset, as in Kiro, opencode and a plain shell. */
    readonly cwd?: string;
}

/**
 * Lists the private projects hidden from the session that is searching, as absolute paths.
 *
 * @throws Error on an entry that is neither absolute nor under `~/`, because skipping it would leave a project
 *         the user meant to hide open to every search.
 */
export function resolveHiddenProjects(options: HistoryPrivacyOptions = {}): readonly string[] {
    const env = options.env ?? process.env;
    const home = options.home ?? homedir();

    const listed = (env[HISTORY_PRIVATE_PROJECTS_ENV] ?? "")
        .split(":")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "")
        .map((entry, index) => toProjectRoot(entry, index + 1, home));
    if (listed.length === 0) {
        return [];
    }

    const origin = env["CLAUDE_PROJECT_DIR"] ?? options.cwd ?? process.cwd();

    return listed.some((root) => isInside(origin, root)) ? [] : listed;
}

/** Whether a stored project path is one the hidden projects cover, an unknown project included. */
export function isHiddenProject(projectPath: string | undefined, hiddenProjects: readonly string[]): boolean {
    if (hiddenProjects.length === 0) {
        return false;
    }

    return !projectPath || hiddenProjects.some((root) => isInside(projectPath, root));
}

/** @param position Counted from 1; the error gives it in place of the path, which other projects must not see. */
function toProjectRoot(entry: string, position: number, home: string): string {
    const path = entry.startsWith("~/") ? join(home, entry.slice(2)) : entry;
    if (!isAbsolute(path)) {
        throw new Error(`${HISTORY_PRIVATE_PROJECTS_ENV}: entry ${position} is neither absolute nor under ~/`);
    }

    return withoutTrailingSlash(normalize(path));
}

/** Ignores case, as the default macOS file system does and as SQLite's LIKE does for the same comparison. */
function isInside(path: string, root: string): boolean {
    const candidate = withoutTrailingSlash(normalize(path)).toLowerCase();
    const parent = root.toLowerCase();

    return candidate === parent || candidate.startsWith(`${parent}/`);
}

function withoutTrailingSlash(path: string): string {
    return path.replace(/(?<=.)\/+$/, "");
}
