import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildScreens, COMPONENTS_DIR, SCREENS_DIR } from "./design-build.ts";

const DESIGN_MD = [
    "---",
    "colors:",
    "  primary: \"#C8321E\"",
    "components:",
    "  button:",
    "    backgroundColor: \"{colors.primary}\"",
    "    size: 48px",
    "---",
    "",
].join("\n");

let root: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ac-design-build-"));
    mkdirSync(join(root, COMPONENTS_DIR), { recursive: true });
    mkdirSync(join(root, SCREENS_DIR), { recursive: true });
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

function component(name: string, body: string): void {
    writeFileSync(join(root, COMPONENTS_DIR, `${name}.html`), body);
}

function screen(stem: string, body: string): void {
    writeFileSync(join(root, SCREENS_DIR, `${stem}.html`), body);
}

function read(stem: string): string {
    return readFileSync(join(root, SCREENS_DIR, `${stem}.html`), "utf8");
}

describe("slots and defaults", () => {
    test("escapes {{key}}, keeps {{{key}}} raw, applies defaults and ignores unknown params", () => {
        component("card", [
            "<!-- ac:defaults {\"tone\":\"calm\",\"count\":\"0\"} -->",
            "<div class=\"{{tone}}\" data-n=\"{{count}}\" data-on=\"{{on}}\"><h2>{{title}}</h2>{{{body}}}</div>",
        ].join("\n"));
        const open = `<!-- ac:card ${JSON.stringify({
            title: "Tom & <Jerry>",
            body: "<p>hi</p>",
            count: 3,
            on: true,
            extra: "x",
        })} -->`;
        screen("home", [
            "<body>",
            open,
            "old content",
            "<!-- /ac:card -->",
            "</body>",
        ].join("\n"));

        const report = buildScreens(root);

        expect(report).toEqual({ screens: 1, changed: [`${SCREENS_DIR}/home.html`], warnings: [] });
        expect(read("home")).toBe([
            "<body>",
            open
            + "<div class=\"calm\" data-n=\"3\" data-on=\"true\"><h2>Tom &amp; &lt;Jerry&gt;</h2><p>hi</p></div>"
            + "<!-- /ac:card -->",
            "</body>",
        ].join("\n"));
    });

    test("names the component, the key and the screen line of a missing param", () => {
        component("card", "<h2>{{title}}</h2>");
        screen("home", "<body>\n\n<!-- ac:card --><!-- /ac:card -->\n</body>");

        expect(() => buildScreens(root))
            .toThrow(`${SCREENS_DIR}/home.html:3: component "card" needs param "title", which has no default`);
    });

    test("names a component that has no partial", () => {
        screen("home", "<!-- ac:ghost --><!-- /ac:ghost -->");

        expect(() => buildScreens(root))
            .toThrow(`${SCREENS_DIR}/home.html:1: unknown component "ghost" (no ${COMPONENTS_DIR}/ghost.html)`);
    });
});

describe("composition", () => {
    test("expands nested markers, keeps them paired, and a second build changes nothing", () => {
        component("button", "<button>{{label}}</button>");
        component("card", "<div>\n<!-- ac:button {\"label\":\"{{cta}}\"} --><!-- /ac:button -->\n</div>");
        screen("home", "<main><!-- ac:card {\"cta\":\"Book & pay\"} --><!-- /ac:card --></main>\n");

        const first = buildScreens(root);
        const built = read("home");
        const second = buildScreens(root);

        expect(first.changed).toEqual([`${SCREENS_DIR}/home.html`]);
        expect(built).toBe([
            "<main><!-- ac:card {\"cta\":\"Book & pay\"} --><div>",
            "<!-- ac:button {\"label\":\"Book & pay\"} --><button>Book &amp; pay</button><!-- /ac:button -->",
            "</div><!-- /ac:card --></main>",
            "",
        ].join("\n"));
        expect(second.changed).toEqual([]);
        expect(read("home")).toBe(built);
    });

    test("passes a param into a nested marker JSON-escaped, so quotes and --> cannot break the marker", () => {
        component("button", "<button>{{label}}</button>");
        component("card", "<!-- ac:button {\"label\":\"{{{cta}}}\"} --><!-- /ac:button -->");
        screen("home", "<!-- ac:card {\"cta\":\"say \\\"hi\\\" --\\u003e\"} --><!-- /ac:card -->");

        buildScreens(root);

        expect(read("home")).toContain(
            "<!-- ac:button {\"label\":\"say \\\"hi\\\" --\\u003e\"} --><button>say &quot;hi&quot; --&gt;</button>",
        );
    });

    test("reports a cycle with its chain", () => {
        component("a", "<!-- ac:b --><!-- /ac:b -->");
        component("b", "x\n<!-- ac:a --><!-- /ac:a -->");
        screen("home", "<!-- ac:a --><!-- /ac:a -->");

        expect(() => buildScreens(root))
            .toThrow(`${COMPONENTS_DIR}/b.html:2 via ${COMPONENTS_DIR}/a.html:1 via ${SCREENS_DIR}/home.html:1: `
                + "component cycle a -> b -> a");
    });

    test("stops nesting deeper than eight components", () => {
        for (let level = 1; level <= 9; level += 1) {
            component(`c${level}`, level === 9 ? "leaf" : `<!-- ac:c${level + 1} --><!-- /ac:c${level + 1} -->`);
        }
        screen("home", "<!-- ac:c1 --><!-- /ac:c1 -->");

        expect(() => buildScreens(root)).toThrow("components nest deeper than 8");
    });
});

describe("component params", () => {
    beforeEach(() => {
        component("icon-plus", "<svg>+</svg>");
        component("plant-row", "<li>{{name}}<!-- ac:icon-plus --><!-- /ac:icon-plus --></li>");
    });

    test("an object param renders its component, raw under either slot form", () => {
        component("button", "<button>{{icon}}{{{icon}}}{{label}}</button>");
        screen("home", "<!-- ac:button {\"icon\":{\"ac\":\"icon-plus\"},\"label\":\"Add\"} --><!-- /ac:button -->");

        buildScreens(root);

        expect(read("home")).toBe(
            "<!-- ac:button {\"icon\":{\"ac\":\"icon-plus\"},\"label\":\"Add\"} --><button>"
            + "<!-- ac:icon-plus --><svg>+</svg><!-- /ac:icon-plus -->"
            + "<!-- ac:icon-plus --><svg>+</svg><!-- /ac:icon-plus -->"
            + "Add</button><!-- /ac:button -->",
        );
    });

    test("an array param renders each component in order, and a rebuild changes nothing", () => {
        component("list", "<ul>{{{rows}}}</ul>");
        const rows = JSON.stringify({
            rows: [
                { ac: "plant-row", name: "Monstera" },
                { ac: "plant-row", name: "Fesleğen <ok>" },
            ],
        });
        screen("home", `<!-- ac:list ${rows} --><!-- /ac:list -->`);

        const first = buildScreens(root);
        const built = read("home");
        const second = buildScreens(root);

        expect(first.changed).toEqual([`${SCREENS_DIR}/home.html`]);
        expect(built).toBe(
            `<!-- ac:list ${rows} --><ul>`
            + "<!-- ac:plant-row {\"name\":\"Monstera\"} --><li>Monstera"
            + "<!-- ac:icon-plus --><svg>+</svg><!-- /ac:icon-plus --></li><!-- /ac:plant-row -->"
            + "<!-- ac:plant-row {\"name\":\"Fesleğen \\u003cok\\u003e\"} --><li>Fesleğen &lt;ok&gt;"
            + "<!-- ac:icon-plus --><svg>+</svg><!-- /ac:icon-plus --></li><!-- /ac:plant-row -->"
            + "</ul><!-- /ac:list -->",
        );
        expect(second.changed).toEqual([]);
        expect(read("home")).toBe(built);
    });

    test("an object nested inside a nested component's params, and one passed through a partial's marker", () => {
        component("button", "<button>{{{icon}}}{{label}}</button>");
        component(
            "toolbar",
            "<nav>{{{action}}}<!-- ac:button {\"icon\":\"{{lead}}\",\"label\":\"x\"} --><!-- /ac:button --></nav>",
        );
        const params = JSON.stringify({
            action: { ac: "button", label: "Add <new>", icon: { ac: "icon-plus" } },
            lead: { ac: "icon-plus" },
        });
        screen("home", `<!-- ac:toolbar ${params} --><!-- /ac:toolbar -->`);

        buildScreens(root);
        const built = read("home");

        expect(built).toContain(
            "<!-- ac:button {\"label\":\"Add \\u003cnew\\u003e\",\"icon\":{\"ac\":\"icon-plus\"}} --><button>"
            + "<!-- ac:icon-plus --><svg>+</svg><!-- /ac:icon-plus -->Add &lt;new&gt;</button><!-- /ac:button -->",
        );
        expect(built).toContain(
            "<!-- ac:button {\"icon\":[{\"ac\":\"icon-plus\"}],\"label\":\"x\"} --><button>"
            + "<!-- ac:icon-plus --><svg>+</svg><!-- /ac:icon-plus -->x</button>",
        );
        const generated = built.slice(built.indexOf("--><nav>"));
        for (const comment of generated.match(/<!--[\s\S]*?-->/g) ?? []) {
            expect(comment.slice(4)).not.toContain("<!--");
            expect(comment.slice(4, -3)).not.toMatch(/[<>]/);
        }
    });

    test("defaults may be components too", () => {
        const defaults = JSON.stringify({ icon: { ac: "icon-plus" }, rows: [] });
        component("button", `<!-- ac:defaults ${defaults} -->\n<b>{{icon}}{{rows}}</b>`);
        screen("home", "<!-- ac:button --><!-- /ac:button -->");

        buildScreens(root);

        expect(read("home")).toBe(
            "<!-- ac:button --><b><!-- ac:icon-plus --><svg>+</svg><!-- /ac:icon-plus --></b><!-- /ac:button -->",
        );
    });

    test.each<[string, string, string]>([
        [
            "an object without ac",
            "{\"icon\":{\"name\":\"plus\"}}",
            "home.html:1: param \"icon\" needs an \"ac\" key",
        ],
        [
            "an array item that is no component",
            "{\"rows\":[{\"ac\":\"plant-row\"},\"x\"]}",
            "home.html:1: param \"rows\"[1] must be a {\"ac\": \"<component>\"} object",
        ],
        [
            "a deeper object without ac",
            "{\"icon\":{\"ac\":\"icon-plus\",\"x\":{}}}",
            "home.html:1: param \"icon\".x needs an \"ac\" key",
        ],
        [
            "an ac naming no component",
            "{\"icon\":{\"ac\":\"ghost\"}}",
            "via .ac/design/screens/home.html:1: unknown component \"ghost\"",
        ],
    ])("rejects %s with file:line", (_name, json, message) => {
        component("button", "<!-- ac:defaults {\"icon\":\"\",\"rows\":\"\"} -->\n<p>{{{icon}}}{{{rows}}}</p>");
        screen("home", `<!-- ac:button ${json} --><!-- /ac:button -->`);

        expect(() => buildScreens(root)).toThrow(message);
    });

    test("the unknown component error names the partial line and the screen marker", () => {
        component("button", "<button>\n{{{icon}}}</button>");
        screen("home", "\n<!-- ac:button {\"icon\":{\"ac\":\"ghost\"}} --><!-- /ac:button -->");

        expect(() => buildScreens(root)).toThrow(
            `${COMPONENTS_DIR}/button.html:2 via ${SCREENS_DIR}/home.html:2: unknown component "ghost"`,
        );
    });

    test("a component param in a slot within a marker's JSON string is an error", () => {
        component("button", "<!-- ac:icon-plus {\"title\":\"see {{icon}}\"} --><!-- /ac:icon-plus -->");
        screen("home", "<!-- ac:button {\"icon\":{\"ac\":\"icon-plus\"}} --><!-- /ac:button -->");

        expect(() => buildScreens(root)).toThrow("param \"icon\" holds a component");
    });
});

describe("markers", () => {
    test.each<[string, string]>([
        ["<!-- ac:card -->\n<p>", "home.html:1: ac:card is never closed"],
        ["<p>\n<!-- /ac:card -->", "home.html:2: /ac:card closes nothing"],
        [
            "<!-- ac:a -->\n<!-- ac:b -->\n<!-- /ac:a -->",
            "home.html:3: /ac:a does not close ac:b (opened at line 2)",
        ],
        ["\n<!-- ac:card {nope} --><!-- /ac:card -->", "home.html:2: invalid params JSON"],
        ["<!-- ac:card [1] --><!-- /ac:card -->", "home.html:1: params must be a JSON object"],
        ["<!-- ac:card {\"a\":null} --><!-- /ac:card -->", "home.html:1: param \"a\" must be a string, number, bool"],
        ["<!-- ac:Card --><!-- /ac:Card -->", "home.html:1: invalid component name \"Card\""],
        ["<!-- ac:card --><!-- /ac:card {} -->", "home.html:1: the closing marker of ac:card takes no params"],
    ])("rejects %j with file:line", (body, message) => {
        screen("home", body);

        expect(() => buildScreens(root)).toThrow(`${SCREENS_DIR}/${message}`);
    });

    test("leaves a screen without markers byte-identical and unwritten", () => {
        const body = "<!doctype html>\r\n<!-- a plain comment -->\r\n<p>{{not a slot}}</p>";
        screen("plain", body);

        expect(buildScreens(root).changed).toEqual([]);
        expect(read("plain")).toBe(body);
    });
});

describe("tokens region", () => {
    test("inlines the DESIGN.md token CSS and reports the token warnings", () => {
        writeFileSync(join(root, "DESIGN.md"), DESIGN_MD);
        screen("home", "<head><!-- ac:tokens --><!-- /ac:tokens --></head>");

        const report = buildScreens(root);

        expect(read("home")).toBe([
            "<head><!-- ac:tokens --><style data-ac-tokens>",
            ":root {",
            "    --color-primary: #C8321E;",
            "}",
            ".ds-button {",
            "    background-color: var(--color-primary);",
            "}",
            "</style><!-- /ac:tokens --></head>",
        ].join("\n"));
        expect(report.warnings).toEqual(["components.button.size: unmapped component property, skipped"]);
        expect(buildScreens(root).changed).toEqual([]);
    });

    test("needs DESIGN.md only when a screen uses the region", () => {
        screen("plain", "<p>no tokens</p>");
        expect(buildScreens(root).changed).toEqual([]);

        screen("home", "<!-- ac:tokens --><!-- /ac:tokens -->");
        expect(() => buildScreens(root))
            .toThrow(`${SCREENS_DIR}/home.html:1: the tokens region needs DESIGN.md at the project root`);
    });

    test("refuses a component named tokens", () => {
        component("tokens", "x");
        screen("plain", "<p></p>");

        expect(() => buildScreens(root)).toThrow(`${COMPONENTS_DIR}/tokens.html: "tokens" is a reserved name`);
    });
});

describe("selection and writing", () => {
    test("builds only the named stems and rejects an unknown one", () => {
        component("tag", "<b>tag</b>");
        screen("a", "<!-- ac:tag --><!-- /ac:tag -->");
        screen("b", "<!-- ac:tag --><!-- /ac:tag -->");

        expect(buildScreens(root, { stems: ["b"] }).changed).toEqual([`${SCREENS_DIR}/b.html`]);
        expect(read("a")).toBe("<!-- ac:tag --><!-- /ac:tag -->");
        expect(() => buildScreens(root, { stems: ["../a"] })).toThrow("unknown screen \"../a\"");
    });

    test("check reports the change and writes nothing", () => {
        component("tag", "<b>tag</b>");
        screen("a", "<!-- ac:tag --><!-- /ac:tag -->");

        expect(buildScreens(root, { check: true }).changed).toEqual([`${SCREENS_DIR}/a.html`]);
        expect(read("a")).toBe("<!-- ac:tag --><!-- /ac:tag -->");
    });

    test("an error in one screen leaves every screen unwritten and no temp file behind", () => {
        component("tag", "<b>tag</b>");
        screen("a", "<!-- ac:tag --><!-- /ac:tag -->");
        screen("b", "<!-- ac:ghost --><!-- /ac:ghost -->");

        expect(() => buildScreens(root)).toThrow("unknown component \"ghost\"");
        expect(read("a")).toBe("<!-- ac:tag --><!-- /ac:tag -->");

        buildScreens(root, { stems: ["a"] });
        expect(readdirSync(join(root, SCREENS_DIR)).sort()).toEqual(["a.html", "b.html"]);
    });
});
