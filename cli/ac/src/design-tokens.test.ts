import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { designTokenCss, parseYamlSubset, splitFrontMatter } from "./design-tokens.ts";
import type { YamlMap } from "./design-tokens.ts";

const EXAMPLE = join(
    dirname(fileURLToPath(import.meta.url)),
    "..", "..", "..", "plugins", "ac", "skills", "design-md-writer", "references", "example.md",
);

/** The DESIGN.md inside the example's ````markdown fence. */
function exampleDesignMd(): string {
    const text = readFileSync(EXAMPLE, "utf8");
    const start = text.indexOf("````markdown\n") + "````markdown\n".length;
    return text.slice(start, text.indexOf("\n````", start));
}

function css(yaml: string): string {
    return designTokenCss(parseYamlSubset(yaml)).css;
}

function plain(map: YamlMap): unknown {
    return Object.fromEntries([...map].map(([key, value]) => [key, typeof value === "string" ? value : plain(value)]));
}

describe("parseYamlSubset", () => {
    test("reads nested mappings, quoted and bare scalars and comments in source order", () => {
        const doc = parseYamlSubset([
            "# palette",
            "name: Tidewater   # trailing comment",
            "colors:",
            "  primary: \"#C8321E\" # hex in quotes is not a comment",
            "",
            "  quote: 'it''s'",
            "  escaped: \"a\\\"b\\\\c\"",
            "spacing:",
            "  2: 16px",
            "  1: 8px",
            "url: a#b",
        ].join("\n"));

        expect(plain(doc)).toEqual({
            name: "Tidewater",
            colors: { primary: "#C8321E", quote: "it's", escaped: "a\"b\\c" },
            spacing: { 2: "16px", 1: "8px" },
            url: "a#b",
        });
        const spacing = doc.get("spacing");
        expect(typeof spacing === "string" ? [] : [...(spacing?.keys() ?? [])]).toEqual(["2", "1"]);
    });

    test("reads a flow mapping as the same nested map a block mapping gives", () => {
        const doc = parseYamlSubset([
            "colors:",
            "  surface: { light: \"#F2EFE9\", dark: \"#17110D\" }",
            "typography:",
            "  display: { fontFamily: Familjen Grotesk, fontSize: 34px, fontWeight: 700, letterSpacing: -0.02em }",
            "a: {b: 1}",
            "empty: {}",
            "trailing: { x: 1, y: 2, } # comment",
            "quoted: { q: \"a, b} # c: d\", s: 'it''s', r: \"{colors.primary}\", p: a#b }",
        ].join("\n"));

        expect(plain(doc)).toEqual({
            colors: { surface: { light: "#F2EFE9", dark: "#17110D" } },
            typography: {
                display: { fontFamily: "Familjen Grotesk", fontSize: "34px", fontWeight: "700", letterSpacing: "-0.02em" },
            },
            a: { b: "1" },
            empty: {},
            trailing: { x: "1", y: "2" },
            quoted: { q: "a, b} # c: d", s: "it's", r: "{colors.primary}", p: "a#b" },
        });
    });

    test.each<[string, string]>([
        ["a: { b: 1", "DESIGN.md:10: a flow mapping must close on its line"],
        ["a: { b: 1 # c }", "DESIGN.md:10: a flow mapping must close on its line"],
        ["a: { b: \"x }", "DESIGN.md:10: unterminated string (multi-line scalars are not supported)"],
        ["a: { b: { c: 1 } }", "DESIGN.md:10: nested flow mappings are not supported; quote a `{token.path}` reference"],
        ["a: { b: #FFF }", "DESIGN.md:10: a value starting with `#` is a YAML comment; quote it"],
        ["a: { \"b,c\": 1 }", "DESIGN.md:10: quoted keys are not supported"],
        ["a: { b: [1, 2] }", "DESIGN.md:10: flow sequences are not supported"],
        ["a: { b: 1, b: 2 }", "DESIGN.md:10: duplicate key \"b\""],
        ["a: { b: 1 } x", "DESIGN.md:10: unexpected text after the closing }: x"],
        ["a: { b }", "DESIGN.md:10: expected `key: value` in a flow mapping"],
        ["a: { b: }", "DESIGN.md:10: \"b\" has no value"],
        ["a: { b: 1 c: 2 }", "DESIGN.md:10: an unquoted value cannot contain `: `; quote it"],
        ["a: { \"b\": 1 }", "DESIGN.md:10: quoted keys are not supported"],
        ["a: { b: \"x\" y }", "DESIGN.md:10: expected `,` or `}` after the value"],
    ])("rejects the flow mapping %j with its line number", (yaml, message) => {
        expect(() => parseYamlSubset(yaml, 10)).toThrow(message);
    });

    test.each<[string, string]>([
        ["a:\n\tb: 1", "DESIGN.md:11: tabs are not allowed in indentation"],
        ["list:\n  - one", "DESIGN.md:11: sequences are not supported"],
        ["{a: 1}", "DESIGN.md:10: flow collections are not supported"],
        ["a: [1, 2]", "DESIGN.md:10: flow collections are not supported"],
        ["a: &x 1", "DESIGN.md:10: anchors and aliases are not supported"],
        ["a: *x", "DESIGN.md:10: anchors and aliases are not supported"],
        ["a: |\n  text", "DESIGN.md:10: multi-line scalars are not supported"],
        ["a: \"open", "DESIGN.md:10: unterminated string (multi-line scalars are not supported)"],
        ["a: \"x\" y", "DESIGN.md:10: unexpected text after the closing quote: y"],
        ["a:\n    b: 1\n  c: 2", "DESIGN.md:12: indentation does not match any open mapping"],
        ["  a: 1", "DESIGN.md:10: indentation does not match any open mapping"],
        ["a: 1\na: 2", "DESIGN.md:11: duplicate key \"a\""],
        ["a:\nb: 1", "DESIGN.md:10: \"a\" has no value"],
        ["a: 1\nb:", "DESIGN.md:11: \"b\" has no value"],
        ["just text", "DESIGN.md:10: expected `key: value`"],
        ["\"a\": 1", "DESIGN.md:10: quoted keys are not supported"],
        ["a: b: c", "DESIGN.md:10: an unquoted value cannot contain `: `; quote it"],
    ])("rejects %j with its line number", (yaml, message) => {
        expect(() => parseYamlSubset(yaml, 10)).toThrow(message);
    });
});

describe("splitFrontMatter", () => {
    test("returns the YAML between a fence on line 1 and the next one, after an optional BOM", () => {
        expect(splitFrontMatter("---\na: 1\n---\nbody\n---\n")).toEqual({ yaml: "a: 1", firstLine: 2 });
        expect(splitFrontMatter("﻿---\r\na: 1\r\n---\r\n")).toEqual({ yaml: "a: 1", firstLine: 2 });
    });

    test.each<[string, string]>([
        ["no fence at all", "# no fences\n"],
        ["fences below line 1", "# Title\n---\na: 1\n---\n"],
        ["an opening fence that never closes", "---\na: 1\n"],
    ])("reports no front matter for %s", (_name, text) => {
        expect(() => splitFrontMatter(text)).toThrow("DESIGN.md: no front matter");
    });

    test("parses the design-md-writer example with errors pointing at file lines", () => {
        const { yaml, firstLine } = splitFrontMatter(exampleDesignMd());

        expect(firstLine).toBe(2);
        expect(() => parseYamlSubset(`${yaml}\n- broken`, firstLine)).toThrow("DESIGN.md:86: sequences");
    });
});

describe("designTokenCss", () => {
    test("turns the example DESIGN.md into vars and classes in front matter order", () => {
        const { yaml, firstLine } = splitFrontMatter(exampleDesignMd());
        const doc = parseYamlSubset(yaml, firstLine);
        const { css: output, warnings } = designTokenCss(doc);

        expect(warnings).toEqual([]);
        expect(designTokenCss(doc).css).toBe(output);
        for (const line of [
            "    --color-primary: #C8321E;",
            "    --type-display-family: \"Barlow Condensed\";",
            "    --type-display-weight: 700;",
            "    --type-body-md-feature: \"tnum\";",
            "    --rounded-full: 9999px;",
            "    --spacing-xl: 48px;",
        ]) {
            expect(output).toContain(`${line}\n`);
        }
        expect(output).toContain([
            ".type-body-md {",
            "    font-family: var(--type-body-md-family);",
            "    font-size: var(--type-body-md-size);",
            "    font-weight: var(--type-body-md-weight);",
            "    line-height: var(--type-body-md-line-height);",
            "    font-feature-settings: var(--type-body-md-feature);",
            "}",
        ].join("\n"));
        expect(output).toContain([
            ".ds-button-primary {",
            "    background-color: var(--color-primary);",
            "    color: var(--color-on-primary);",
            "    font-family: var(--type-label-md-family);",
            "    font-size: var(--type-label-md-size);",
            "    font-weight: var(--type-label-md-weight);",
            "    line-height: var(--type-label-md-line-height);",
            "    letter-spacing: var(--type-label-md-letter-spacing);",
            "    border-radius: var(--rounded-md);",
            "    padding: var(--spacing-md);",
            "    height: 48px;",
            "}",
        ].join("\n"));
        const order = [
            "--color-primary:",
            "--type-display-family:",
            "--rounded-sm:",
            "--spacing-base:",
            ".type-display {",
            ".ds-button-primary {",
            ".ds-status-free {",
        ].map((needle) => output.indexOf(needle));
        expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    test("puts light colours in :root and dark ones under the media query and data-theme=dark", () => {
        expect(css([
            "colors:",
            "  surface:",
            "    light: \"#FFFFFF\"",
            "    dark: \"#101010\"",
            "  accent: \"{colors.surface}\"",
        ].join("\n"))).toBe([
            ":root {",
            "    --color-surface: #FFFFFF;",
            "    --color-accent: var(--color-surface);",
            "}",
            "@media (prefers-color-scheme: dark) {",
            "    :root:not([data-theme=light]) {",
            "        --color-surface: #101010;",
            "    }",
            "}",
            ":root[data-theme=dark] {",
            "    --color-surface: #101010;",
            "}",
            "",
        ].join("\n"));
    });

    test("takes a flow mapping colour like the block form", () => {
        expect(css("colors:\n  surface: { light: \"#FFFFFF\", dark: \"#101010\" }\n"))
            .toBe(css("colors:\n  surface:\n    light: \"#FFFFFF\"\n    dark: \"#101010\"\n"));
    });

    test("rejects a colour map that is not exactly light and dark", () => {
        expect(() => css("colors:\n  a:\n    light: \"#fff\"")).toThrow("colors.a must be a colour or a mapping");
    });

    test("resolves token references and names a missing one", () => {
        expect(css("spacing:\n  sm: 8px\ncomponents:\n  box:\n    padding: \"{spacing.sm} 2px\"\n"))
            .toContain("    padding: var(--spacing-sm) 2px;\n");
        expect(() => css("components:\n  box:\n    textColor: \"{colors.ghost}\""))
            .toThrow("DESIGN.md: components.box.textColor: unknown token reference {colors.ghost}");
        expect(() => css("components:\n  box:\n    typography: \"{typography.ghost}\""))
            .toThrow("components.box.typography: unknown token reference {typography.ghost}");
        expect(() => css("typography:\n  a:\n    fontSize: 1px\ncomponents:\n  box:\n    padding: \"{typography.a}\""))
            .toThrow("names a whole typography");
    });

    test("resolves a typography property reference and quotes families and features", () => {
        const output = css([
            "typography:",
            "  body:",
            "    fontFamily: Source Sans 3, system-ui",
            "    fontSize: 16px",
            "    fontFeature: tnum, ss01 1",
            "components:",
            "  note:",
            "    height: \"{typography.body.fontSize}\"",
        ].join("\n"));

        expect(output).toContain("    --type-body-family: \"Source Sans 3\", system-ui;\n");
        expect(output).toContain("    --type-body-feature: \"tnum\", \"ss01\" 1;\n");
        expect(output).toContain(".ds-note {\n    height: var(--type-body-size);\n}");
    });

    test("skips unmapped component properties with a warning", () => {
        const result = designTokenCss(parseYamlSubset("components:\n  avatar:\n    size: 48px\n    width: 48px\n"));

        expect(result.css).toBe(".ds-avatar {\n    width: 48px;\n}\n");
        expect(result.warnings).toEqual(["components.avatar.size: unmapped component property, skipped"]);
    });

    test("refuses a value that could break out of the style element", () => {
        expect(() => css("colors:\n  bad: \"red;}</style><script>\""))
            .toThrow("colors.bad: a value cannot contain ; { } < > or a line break");
    });
});
