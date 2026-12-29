import { describe, expect, test } from "bun:test";
import { resolveHiddenProjects } from "./history-private.ts";

const HOME = "/Users/me";
const LISTED = "~/Code/secret.app:/srv/other/";

function hiddenFrom(origin: string, listed: string = LISTED): readonly string[] {
    return resolveHiddenProjects({
        env: { AC_HISTORY_PRIVATE_PROJECTS: listed, CLAUDE_PROJECT_DIR: origin },
        home: HOME,
        cwd: "/nowhere",
    });
}

describe("resolveHiddenProjects", () => {
    test("hides nothing when no project is private", () => {
        expect(hiddenFrom("/Users/me/Code/app", "")).toEqual([]);
        expect(hiddenFrom("/Users/me/Code/app", " : ")).toEqual([]);
    });

    test("hides every private project from a session started outside them", () => {
        expect(hiddenFrom("/Users/me/Code/app")).toEqual(["/Users/me/Code/secret.app", "/srv/other"]);
        expect(hiddenFrom("/Users/me/Code/secret.app-old")).toEqual(["/Users/me/Code/secret.app", "/srv/other"]);
    });

    test("hides nothing from a session started inside one of them", () => {
        expect(hiddenFrom("/Users/me/Code/secret.app")).toEqual([]);
        expect(hiddenFrom("/Users/me/Code/secret.app/.claude/worktrees/fix")).toEqual([]);
        expect(hiddenFrom("/users/me/code/Secret.app")).toEqual([]);
    });

    test("falls back to the working directory outside Claude Code", () => {
        const at = (cwd: string): readonly string[] => resolveHiddenProjects({
            env: { AC_HISTORY_PRIVATE_PROJECTS: "/srv/other" },
            home: HOME,
            cwd,
        });

        expect(at("/srv/other/src")).toEqual([]);
        expect(at("/srv")).toEqual(["/srv/other"]);
    });

    test("refuses a path it cannot place rather than leaving the project open", () => {
        const search = (): readonly string[] => hiddenFrom("/Users/me/Code/app", "/srv/other:Code/secret.app");

        expect(search).toThrow("entry 2 is neither");
        expect(search).not.toThrow("secret.app");
    });
});
