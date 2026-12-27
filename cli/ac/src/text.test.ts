import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runText } from "./text.ts";
import type { TextDeps, TextOptions } from "./text.ts";

let scratch: string;
let out: string[];
let err: string[];

const io = {
    write: (line: string): void => {
        out.push(line);
    },
    writeError: (line: string): void => {
        err.push(line);
    },
};

const DEFAULTS: TextOptions = {
    find: [],
    context: 200,
    max: 5,
    chars: 6000,
};

beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "ac-text-"));
    out = [];
    err = [];
});

afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
});

function put(name: string, content: string | Uint8Array): string {
    writeFileSync(join(scratch, name), content);

    return name;
}

function run(sources: readonly string[], options: Partial<TextOptions> = {}, deps: TextDeps = {}): Promise<number> {
    return runText(sources, { ...DEFAULTS, ...options }, scratch, io, deps);
}

function output(): string {
    return out.join("\n");
}

/** The text one HTML file renders to. */
async function textOf(html: string, options: Partial<TextOptions> = {}): Promise<string> {
    out = [];
    expect(await run([put("page.html", html)], options)).toBe(0);

    return output();
}

interface Web extends TextDeps {
    readonly requested: string[];
}

/** A network of `routes`; a host starting with `private.` resolves to a private address, any other to a public one. */
function web(routes: Record<string, () => Response | Promise<Response>>): Web {
    const requested: string[] = [];

    return {
        requested,
        lookup: async (hostname) => [
            {
                address: hostname.startsWith("private.") ? "10.0.0.5" : "8.8.8.8",
                family: 4,
            },
        ],
        fetch: async (input) => {
            requested.push(String(input));
            const route = routes[String(input)];
            if (route === undefined) {
                return new Response("missing", { status: 404 });
            }

            return route();
        },
    };
}

function page(body: string | Uint8Array, contentType = "text/html; charset=utf-8"): () => Response {
    return () => new Response(body, { status: 200, headers: { "content-type": contentType } });
}

function redirect(location: string, status = 302): () => Response {
    return () => new Response(null, { status, headers: { location } });
}

describe("visible text", () => {
    test("drops what is never shown, keeps the title first and hidden elements in", async () => {
        const html = "<!DOCTYPE html><html><head><title>The  Title</title><style>.a{}</style>"
            + "<meta content=\"m\"></head><body><!-- comment --><script>var a = \"<p>s</p>\";</script>"
            + "<svg><title>icon</title><path d=\"M0\"/></svg><noscript>ns</noscript><template><p>tpl</p></template>"
            + "<p hidden>hid</p><p aria-hidden=\"true\">aria</p></body></html>";

        expect(await textOf(html)).toBe("The Title\nhid\naria");
    });

    test("keeps what follows a head that was never closed", async () => {
        expect(await textOf("<html><head><meta charset=utf-8><div>body</div></html>")).toBe("body");
    });

    test("breaks on blocks, br and list items, not on inline elements", async () => {
        const html = "<div>one <b>two</b><span>,\n   three</span><br>four</div>\n\n<ul><li>five</li><li>six</li></ul>"
            + "<H2>seven</H2>";

        expect(await textOf(html)).toBe("one two, three\nfour\nfive\nsix\nseven");
    });

    test("parts neighbouring spans, links and buttons, which a stylesheet lays out, not words or code", async () => {
        const row = "<div><span>Lat pulldown</span><span>Sırt</span><a>25 kg</a>"
            + "<button>Sil</button></div>";
        const words = "<p>12<sup>th</sup> <b>bo</b><i>th</i></p>";
        const code = "<pre><span>foo</span><span>(1)</span></pre><p><code><span>a</span><span>.b</span></code></p>";

        expect(await textOf(row + words + code)).toBe("Lat pulldown Sırt 25 kg Sil\n12th both\nfoo(1)\na.b");
    });

    test("parts them only between letters or digits", async () => {
        const price = "<p><span>$</span><span>19<span>.</span></span><span>99</span></p>";
        const comma = "<p><a>docs</a><span>,</span> <span>(</span><span>x</span></p>";

        expect(await textOf(price + comma)).toBe("$19.99\ndocs, (x");
        expect(await textOf(price, { find: ["$19.99"], context: 0 })).toBe("$19.99");
    });

    test("parts them past a comment or a skipped element between them", async () => {
        const html = "<p><span>a</span><!-- c --><span>b</span><svg><path/></svg><span>c</span>"
            + "<script>s()</script><!-- d --><span>d</span></p>";

        expect(await textOf(html)).toBe("a b c d");
    });

    test.each([
        ["hello", "<p><span>H</span><span>ello</span></p>", "H ello"],
        ["1999", "<p><span>19</span><span>99</span></p>", "19 99"],
        ["lat pulldown sırt", "<p><span>Lat pulldown</span><span>Sırt</span></p>", "Lat pulldown Sırt"],
    ])("finds %s across a space it added itself", async (words, html, shown) => {
        expect(await textOf(html, { find: [words], context: 0 })).toBe(shown);
    });

    test("keeps the lines and the indentation of a pre", async () => {
        const html = "<p>before</p><pre>\n\n<span>def</span> <span>fib</span>(n):\r\n    a, b = 0, 1\n\n"
            + "    while a &lt; n:\n        print(a)  \n\n</pre><p>after</p>";

        expect(await textOf(html)).toBe(
            "before\ndef fib(n):\n    a, b = 0, 1\n\n    while a < n:\n        print(a)\nafter",
        );
    });

    test("takes br and block lines inside a pre", async () => {
        const html = "<pre><div>  one</div><div>  two<br></div><div>  three</div></pre><pre>four<br><br>five</pre>";

        expect(await textOf(html)).toBe("  one\n  two\n  three\nfour\n\nfive");
    });

    test("keeps the lines of a pre inside a table", async () => {
        const html = "<table><tr><td><pre>if a:\n    b()</pre></td><td>note</td></tr></table>";

        expect(await textOf(html)).toBe("if a:\n    b()\n| note");
    });

    test("shows a pre's lines around a hit, phrases matching across them", async () => {
        const html = "<pre>def fib(n):\n    a, b = 0, 1\n    return a</pre>";

        expect(await textOf(html, { find: ["(n): a, b"], context: 0 })).toBe("(n):\n    a, b");
        // The window starts inside the indentation, which belongs to its first line.
        expect(await textOf(html, { find: ["return"], context: 2 })).toBe("    return a");
        expect(await textOf(html, { find: ["a, b"], context: 3 })).toBe("    a, b =");
    });

    test("keeps a table row on one line with its cells joined", async () => {
        const html = "<table><tr><th>Plan</th><th>Price</th></tr>\n<tr><td><p>Basic</p><p>plan</p></td>"
            + "<td>$5<br>month</td></tr><tr><td></td><td>x</td></tr><tr><td> </td><td></td></tr></table><p>after</p>";

        expect(await textOf(html)).toBe("Plan | Price\nBasic plan | $5 month\n| x\nafter");
    });

    test("decodes entities", async () => {
        const html = "<title>A &amp; B</title><p>&lt;tag&gt; &ccedil;&nbsp;&#305;&#x15F;</p>"
            + "<textarea>x &amp; &lt;y</textarea>";

        expect(await textOf(html)).toBe("A & B\n<tag> ç ış\nx & <y");
    });

    test("says so when a page has no visible text", async () => {
        const html = "<div id=\"root\"></div><script>app()</script>";

        expect(await textOf(html)).toBe("(no visible text)");
        expect(await textOf(html, { find: ["visible"] })).toBe("no match: visible");
    });
});

describe("svg", () => {
    const drawing = "<svg xmlns=\"http://www.w3.org/2000/svg\"><title>icon name</title><desc>about</desc>"
        + "<style>text{fill:red}</style><script>s()</script><rect x=\"1\"/><text x=\"1\">Revenue</text>"
        + "<g><text><tspan>Q4 </tspan><tspan>total</tspan></text></g></svg>";

    test("prints the text elements of a saved drawing, one per line", async () => {
        expect(await run([put("a.svg", `<?xml version="1.0"?>\n<!-- made by hand -->\n${drawing}`)])).toBe(0);
        expect(output()).toBe("Revenue\nQ4 total");
    });

    test("prints the labels of a chart inside a page, whose title stays the page's", async () => {
        const html = `<html><body><p>Sales <svg><path/></svg>rose</p>${drawing}<title>Page</title></body></html>`;

        expect(await textOf(html)).toBe("Page\nSales rose\nRevenue\nQ4 total");
        expect(await textOf(drawing)).toBe("Revenue\nQ4 total");
    });

    test("prints the text of an image/svg+xml response", async () => {
        const net = web({ "https://a.test/a.svg": page(drawing, "image/svg+xml") });

        expect(await run(["https://a.test/a.svg"], {}, net)).toBe(0);
        expect(output()).toBe("Revenue\nQ4 total");
    });
});

describe("XML", () => {
    const rss = "<?xml version=\"1.0\"?>\n<rss><channel><title>Feed</title>"
        + "<item><title>One</title></item></channel></rss>";

    test.each([
        ["an XML file", "a.xml", rss],
        ["an RSS file with no declaration", "a.rss", "<rss><channel><title>A</title><title>B</title></channel></rss>"],
        ["one after a BOM and white space", "b.xml", "\uFEFF\n  <?xml version=\"1.0\"?><a><title>x</title></a>"],
        ["a feed that quotes HTML", "c.xml", "<?xml version=\"1.0\"?><feed><![CDATA[<html><p>x</p>]]></feed>"],
    ])("prints %s as it is", async (_name, file, content) => {
        expect(await run([put(file, content)])).toBe(0);
        expect(output()).toBe(content.replace("\uFEFF", ""));
    });

    test("prints an untyped XML response as it is", async () => {
        const net = web({ "https://a.test/feed": () => new Response(Buffer.from(rss), { status: 200 }) });

        expect(await run(["https://a.test/feed"], {}, net)).toBe(0);
        expect(output()).toBe(rss);
    });

    test("still reads an XHTML page as HTML", async () => {
        const xhtml = "<?xml version=\"1.0\"?>\n<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Strict//EN\" \"x.dtd\">\n"
            + "<html xmlns=\"http://www.w3.org/1999/xhtml\"><body><p>page</p></body></html>";

        expect(await textOf(xhtml)).toBe("page");
    });
});

describe("what is not HTML", () => {
    test.each([
        ["a file without a tag", "a.txt", "a < b\n\n  c &amp; d"],
        ["a JSON file holding markup", "a.json", "{\n  \"html\": \"<p>x</p>\"\n}"],
    ])("prints %s as it is", async (_name, file, content) => {
        expect(await run([put(file, `${content}\n`)])).toBe(0);
        expect(output()).toBe(content);
    });

    test.each([
        "text/plain",
        "text/markdown; charset=utf-8",
        "application/json",
        "application/rss+xml",
    ])("prints a %s response as it is", async (contentType) => {
        const body = "<p>a</p>\n  <p>b</p>";

        expect(await run(["https://a.test/x"], {}, web({ "https://a.test/x": page(body, contentType) }))).toBe(0);
        expect(output()).toBe(body);
    });

    test("refuses a binary content type, naming it", async () => {
        const net = web({ "https://a.test/a.png": page("x", "image/png") });

        expect(await run(["https://a.test/a.png"], {}, net)).toBe(1);
        expect(err).toEqual(["ac text: https://a.test/a.png: binary content type image/png"]);
        expect(out).toEqual([]);
    });

    test("reads a PDF through pdftotext, from a URL and from a file, page breaks as line breaks", async () => {
        const seen: Uint8Array[] = [];
        const deps: TextDeps = {
            ...web({ "https://a.test/spec": page("%PDF-1.7 body", "application/pdf") }),
            pdfToText: async (bytes) => {
                seen.push(bytes);

                return "Bend radius 5 mm\n\fPage two\n\f";
            },
        };

        expect(await run(["https://a.test/spec", put("b.pdf", "%PDF-1.4 other")], {}, deps)).toBe(0);
        expect(output()).toBe("== https://a.test/spec\nBend radius 5 mm\n\nPage two\n"
            + "== b.pdf\nBend radius 5 mm\n\nPage two");
        expect(seen.map((bytes) => Buffer.from(bytes).toString())).toEqual(["%PDF-1.7 body", "%PDF-1.4 other"]);
    });

    test("reports a PDF that cannot be read and still prints the other sources", async () => {
        const deps: TextDeps = {
            pdfToText: async () => {
                throw new Error("a PDF needs pdftotext (poppler), which is not on the PATH");
            },
        };

        expect(await run([put("b.pdf", "%PDF-1.4 x"), put("a.html", "<p>fine</p>")], {}, deps)).toBe(1);
        expect(output()).toBe("== a.html\nfine");
        expect(err).toEqual(["ac text: b.pdf: a PDF needs pdftotext (poppler), which is not on the PATH"]);
    });

    test("fails on a PDF without a text layer instead of finding nothing in it", async () => {
        const deps: TextDeps = { pdfToText: async () => "\n\f\n\f" };

        expect(await run([put("scan.pdf", "%PDF-1.4 x")], { find: ["price"] }, deps)).toBe(1);
        expect(err).toEqual(["ac text: scan.pdf: the PDF has no text layer (scanned pages?)"]);
        expect(out).toEqual([]);
    });

    test("refuses a file of binary data", async () => {
        expect(await run([put("a.bin", new Uint8Array([60, 112, 62, 0, 1]))])).toBe(1);
        expect(err).toEqual(["ac text: a.bin: binary data, not text"]);
    });
});

describe("charset", () => {
    // "Ğış" in ISO 8859-9 and windows-1254.
    const turkish = new Uint8Array([60, 112, 62, 0xd0, 0xfd, 0xfe, 60, 47, 112, 62]);

    test("follows the content type", async () => {
        const net = web({ "https://a.test/": page(turkish, "text/html; charset=\"ISO-8859-9\"") });

        expect(await run(["https://a.test/"], {}, net)).toBe(0);
        expect(output()).toBe("Ğış");
    });

    test.each([
        "<meta charset=\"windows-1254\">",
        "<meta http-equiv=\"Content-Type\" content=\"text/html; charset=iso-8859-9\">",
    ])("follows %s", async (meta) => {
        const bytes = Buffer.concat([Buffer.from(meta), Buffer.from(turkish)]);

        expect(await run([put("tr.html", bytes)])).toBe(0);
        expect(output()).toBe("Ğış");
    });

    test("falls back to UTF-8 for a charset nobody knows", async () => {
        const net = web({ "https://a.test/": page("<p>Ğış</p>", "text/html; charset=klingon") });

        expect(await run(["https://a.test/"], {}, net)).toBe(0);
        expect(output()).toBe("Ğış");
    });
});

describe("--find", () => {
    test("prints the hit with context on both sides and nothing else", async () => {
        const html = `<p>${"a".repeat(30)} Needle ${"b".repeat(30)}</p>`;

        expect(await textOf(html, { find: ["needle"], context: 5 })).toBe("aaaa Needle bbbb");
    });

    test("finds a phrase that crosses lines and keeps the lines in the window", async () => {
        const html = "<p>scan a QR</p><p>code now</p>";

        expect(await textOf(html, { find: ["qr   CODE"] })).toBe("scan a QR\ncode now");
    });

    test.each([
        ["istanbul", "İSTANBUL"],
        ["İstanbul", "istanbul"],
        ["ışık", "IŞIK"],
        ["IŞIK", "ışık"],
        ["ÇAĞRI", "çağrı"],
        ["info", "INFO"],
    ])("matches %s against %s without shifting the window", async (words, shown) => {
        // Every İ before the hit lowercases to two code units, which would move an offset found in lowercased text.
        const html = `<p>${"İ".repeat(40)} [${shown}] end</p>`;

        expect(await textOf(html, { find: [words], context: 2 })).toBe(` [${shown}] `.trim());
    });

    test("takes the words literally", async () => {
        expect(await textOf("<p>a+b (c) and aab</p>", { find: ["a+b (c)"], context: 0 })).toBe("a+b (c)");
    });

    test("merges overlapping windows and separates the others", async () => {
        const html = `<p>x1 x2 ${"-".repeat(50)} x3</p>`;

        expect(await textOf(html, { find: ["x"], context: 3 })).toBe("x1 x2 -\n--\n-- x3");
    });

    test("shows at most --max hits per phrase and counts the rest", async () => {
        const html = `<p>${Array.from({ length: 4 }, () => `cat ${".".repeat(20)}`).join(" ")} dog</p>`;

        const text = await textOf(html, { find: ["cat", "dog"], context: 0, max: 2 });

        expect(text).toBe("cat\n--\ncat\n--\ndog\n[2 more hits for \"cat\"; --max raises the limit]");
    });

    test("does not count a hit that a shown window already holds", async () => {
        expect(await textOf("<p>ab ab ab</p>", { find: ["ab"], max: 1 })).toBe("ab ab ab");
    });

    test("says which phrase matched nothing, for each source", async () => {
        const sources = [put("a.html", "<p>one</p>"), put("b.html", "<p>two</p>")];

        expect(await run(sources, { find: ["one", "three"], context: 0 })).toBe(0);
        expect(output()).toBe("== a.html\none\nno match: three\n== b.html\nno match: one\nno match: three");
    });

    test("searches a response that is not HTML", async () => {
        const net = web({ "https://a.test/": page("{\n    \"area\": \"square\n kilometers\"\n}", "application/json") });

        expect(await run(["https://a.test/"], { find: ["square kilometers"], context: 0 }, net)).toBe(0);
        expect(output()).toBe("square\n kilometers");
    });
});

describe("limits", () => {
    test("cuts a source at --chars and says what is left", async () => {
        const text = await textOf(`<p>${"a".repeat(100)}</p>`, { chars: 40 });

        expect(text).toBe(`${"a".repeat(40)}\n[cut: 60 characters left; --find <words> shows the part you need, `
            + "--chars <n> shows more]");
    });

    test.each([
        ["--chars", { chars: 1_000_000 }],
        ["--context", { find: ["a"], context: 1_000_000 }],
    ])("keeps the whole output under 28,000 characters however high %s is", async (_name, options) => {
        const sources = [
            put("a.html", `<p>${"a ".repeat(20_000)}</p>`),
            put("b.html", `<p>${"a".repeat(20_000)}</p>`),
        ];

        expect(await run([...sources, "gone.html"], options)).toBe(1);
        const total = output().length + 1 + err.join("\n").length + 1;
        expect(total).toBeLessThanOrEqual(28_000);
        expect(output().split("\n").at(-1)).toMatch(/^\[output cut at 28,000 characters/);
    });
});

describe("failures", () => {
    test("stop being listed at a third of the output, the rest counted", async () => {
        const gone = Array.from({ length: 400 }, (_value, index) => `gone-${index}-${"x".repeat(60)}.html`);

        expect(await run([put("a.html", `<p>${"a".repeat(30_000)}</p>`), ...gone], { chars: 30_000 })).toBe(1);

        const listed = err.length - 1;
        expect(err.at(-1)).toBe(`ac text: ${400 - listed} more sources failed`);
        expect(err.join("\n").length).toBeLessThan(28_000 / 3 + 100);
        expect(output().length + err.join("\n").length + 2).toBeLessThanOrEqual(28_000);
        expect(output()).toStartWith("== a.html\naaaa");
    });
});

describe("sources", () => {
    test("reads stdin for -", async () => {
        const deps = { readStdin: async () => Buffer.from("<p>piped</p>") };

        expect(await run(["-"], {}, deps)).toBe(0);
        expect(output()).toBe("piped");
    });

    test("reports an empty stdin", async () => {
        const deps = { readStdin: async () => Buffer.alloc(0) };

        expect(await run(["-"], {}, deps)).toBe(1);
        expect(err).toEqual(["ac text: -: nothing on stdin"]);
    });

    test("prints the others when one fails, in the order given", async () => {
        const net = web({
            "https://slow.test/": async () => {
                await Bun.sleep(20);

                return page("<p>slow</p>")();
            },
            "https://fast.test/": page("<p>fast</p>"),
        });

        const code = await run(["https://slow.test/", "gone.html", "https://fast.test/"], {}, net);

        expect(code).toBe(1);
        expect(output()).toBe("== https://slow.test/\nslow\n== https://fast.test/\nfast");
        expect(err).toEqual(["ac text: gone.html: no such file"]);
    });

    test("fetches the URLs side by side", async () => {
        const second = Promise.withResolvers<void>();
        const net = web({
            "https://a.test/": async () => {
                await second.promise;

                return page("<p>a</p>")();
            },
            "https://b.test/": () => {
                second.resolve();

                return page("<p>b</p>")();
            },
        });

        expect(await run(["https://a.test/", "https://b.test/"], {}, net)).toBe(0);
    });

    test.each([
        ["a directory", ".", "ac text: .: is a directory"],
        ["a scheme that is not http", "file:///etc/passwd", "ac text: file:///etc/passwd: scheme not allowed: file"],
    ])("refuses %s", async (_name, source, message) => {
        expect(await run([source])).toBe(1);
        expect(err).toEqual([message]);
    });

    test("names a failed status", async () => {
        expect(await run(["https://a.test/gone"], {}, web({}))).toBe(1);
        expect(err).toEqual(["ac text: https://a.test/gone: fetch failed with status 404"]);
    });

    test("caps a response at 5MB", async () => {
        const net = web({ "https://a.test/": page(new Uint8Array(5 * 1024 * 1024 + 1).fill(65)) });

        expect(await run(["https://a.test/"], {}, net)).toBe(1);
        expect(err).toEqual(["ac text: https://a.test/: response exceeds 5MB limit"]);
    });
});

describe("redirects", () => {
    test("follows one to another public host and a relative Location", async () => {
        const net = web({
            "http://a.test/start": redirect("https://b.test/dir/one", 301),
            "https://b.test/dir/one": redirect("two?q=1", 307),
            "https://b.test/dir/two?q=1": page("<p>landed</p>"),
        });

        expect(await run(["http://a.test/start"], {}, net)).toBe(0);
        expect(output()).toBe("landed");
    });

    test.each([
        ["a private IP", "http://127.0.0.1/admin", "URL resolves to private/loopback address: 127.0.0.1"],
        ["a metadata address", "http://169.254.169.254/", "URL resolves to private/loopback address: 169.254.169.254"],
        ["a name that resolves private", "https://private.test/", "URL resolves to private/loopback address: 10.0.0.5"],
        ["another port", "http://b.test:8080/", "port not allowed: 8080"],
        ["another scheme", "file:///etc/passwd", "scheme not allowed: file"],
    ])("refuses one to %s on a later hop", async (_name, target, reason) => {
        const net = web({
            "https://a.test/": redirect("https://b.test/"),
            "https://b.test/": redirect(target),
        });

        expect(await run(["https://a.test/"], {}, net)).toBe(1);
        expect(err).toEqual([`ac text: https://a.test/: ${reason}`]);
        expect(net.requested).toEqual(["https://a.test/", "https://b.test/"]);
    });

    function chain(length: number): Web {
        const routes: Record<string, () => Response> = { [`https://a.test/${length}`]: page("<p>end</p>") };
        for (let hop = 0; hop < length; hop++) {
            routes[`https://a.test/${hop}`] = redirect(`/${hop + 1}`);
        }

        return web(routes);
    }

    test("follows five", async () => {
        expect(await run(["https://a.test/0"], {}, chain(5))).toBe(0);
        expect(output()).toBe("end");
    });

    test("stops at a sixth", async () => {
        const net = chain(6);

        expect(await run(["https://a.test/0"], {}, net)).toBe(1);
        expect(err).toEqual(["ac text: https://a.test/0: more than 5 redirects"]);
        expect(net.requested).toHaveLength(6);
    });

    test("fails on a 3xx without a Location", async () => {
        const net = web({ "https://a.test/": () => new Response(null, { status: 304 }) });

        expect(await run(["https://a.test/"], {}, net)).toBe(1);
        expect(err).toEqual(["ac text: https://a.test/: status 304 without a Location"]);
    });
});

describe("ac text command", () => {
    function textCommand(args: readonly string[], input = ""): SpawnSyncReturns<string> {
        return spawnSync("bun", [join(import.meta.dir, "index.ts"), "text", ...args], {
            cwd: scratch,
            input,
            encoding: "utf8",
        });
    }

    test("prints files and stdin with the options from the command line", () => {
        put("a.html", "<p>alpha beta</p>");

        const args = ["a.html", "-", "--find", "beta", "--find", "gamma", "--context", "0"];

        const result = textCommand(args, "<b>gamma</b>");

        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("== a.html\nbeta\nno match: gamma\n== -\ngamma\nno match: beta\n");
        expect(result.status).toBe(0);
    });

    test("takes every phrase listed after one --find, wherever the sources stand", () => {
        put("a.html", "<p>alpha</p><p>beta</p><p>9 out of 10</p>");
        const wanted = "beta\n--\n9 out of 10\nno match: km/h\n";

        for (const args of [
            ["a.html", "--find", "beta", "9 out of 10", "km/h", "--context", "0"],
            ["--context", "0", "--find", "beta", "9 out of 10", "km/h", "a.html"],
        ]) {
            const result = textCommand(args);

            expect(result.stderr).toBe("");
            expect(result.stdout).toBe(wanted);
            expect(result.status).toBe(0);
        }
    });

    test("a phrase that is also a directory's name stays a phrase", () => {
        put("a.html", "<p>alpha</p><p>build</p>");
        mkdirSync(join(scratch, "build"));

        const result = textCommand(["a.html", "--context", "0", "--find", "alpha", "build"]);

        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("alpha\n--\nbuild\n");
    });

    test("still names a missing file beside a --find", () => {
        put("a.html", "<p>alpha</p>");

        for (const missing of ["gone.html", "./gone", "https://", "docs/gone.php"]) {
            const result = textCommand(["a.html", missing, "--find", "alpha"]);

            expect(result.status).toBe(1);
            expect(result.stderr).toContain(`ac text: ${missing}: `);
        }
        // With no other source left it can only have been meant as one.
        expect(textCommand(["gone", "--find", "alpha"]).stderr).toBe("ac text: gone: no such file\n");
    });

    test("exits 1 and names a missing file", () => {
        const result = textCommand(["gone.html"]);

        expect(result.status).toBe(1);
        expect(result.stderr).toBe("ac text: gone.html: no such file\n");
    });

    test.each([
        ["no source", []],
        ["an unknown option", ["a.html", "--json"]],
        ["a --max of zero", ["a.html", "--max", "0"]],
        ["a --context that is no number", ["a.html", "--context", "much"]],
        ["a --chars below zero", ["a.html", "--chars", "-1"]],
        ["an empty --find", ["a.html", "--find", "  "]],
    ])("exits 2 with the usage for %s", (_name, args) => {
        const result = textCommand(args);

        expect(result.status).toBe(2);
        expect(result.stderr).toContain("error:");
        expect(result.stderr).toContain("Usage: ac text");
    });

    test("explains itself in under 15 lines with two examples", () => {
        const result = textCommand(["--help"]);
        const lines = result.stdout.trimEnd().split("\n");

        expect(result.status).toBe(0);
        expect(lines.length).toBeLessThan(15);
        expect(lines.filter((line) => /ac-text /.test(line))).toHaveLength(2);
    });
});
