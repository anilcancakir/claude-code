// Flow demo: finds the controls of a live screen that follow its links, and keeps the path walked.
// Loaded after common.js by the review page; everything public hangs off `ReviewDemo`.
const ReviewDemo = (() => {
    const UI = ReviewUI;
    const CONTROLS = [
        "a[href]",
        "button",
        "input",
        "label",
        "select",
        "summary",
        "textarea",
        "[contenteditable]",
        "[onclick]",
        "[role=button]",
        "[role=checkbox]",
        "[role=link]",
        "[role=menuitem]",
        "[role=option]",
        "[role=radio]",
        "[role=switch]",
        "[role=tab]",
    ].join(",");
    // Pressed to make something happen; the other controls are fields, which answer for themselves.
    const BUTTONS = [
        "a[href]",
        "button",
        "input[type=button]",
        "input[type=image]",
        "input[type=reset]",
        "input[type=submit]",
        "[onclick]",
        "[role=button]",
        "[role=link]",
        "[role=menuitem]",
    ].join(",");
    const SELECTOR_PREFIX = "css:";
    const SEEN_KEY = "ac-review-demo-seen";
    const BACK_NAMES = [
        "back",
        "go back",
        "geri",
        "geri dön",
    ];

    /** The dotted and dotless i count as one letter: text drawn in capitals by CSS reads "GİRİŞ YAP". */
    function fold(text) {
        return String(text ?? "").replace(/\s+/g, " ").trim().replace(/[İIı]/g, "i").toLowerCase();
    }

    /** What a person would call the control: its label for a screen reader, else the text on it. */
    function controlName(element) {
        const image = element.querySelector("img[alt]");
        const name = [
            element.getAttribute("aria-label"),
            element.innerText,
            element.matches(BUTTONS) ? element.value : "",
            element.title,
            image && image.alt,
        ].find((candidate) => typeof candidate === "string" && candidate.trim());

        return (name || "").replace(/\s+/g, " ").trim();
    }

    function visible(element) {
        return element.getClientRects().length > 0;
    }

    /** A control that is off still belongs to its link; it leads on once the screen turns it on. */
    function isOff(element) {
        return element.matches(":disabled") || element.getAttribute("aria-disabled") === "true";
    }

    /**
     * The controls that follow `link`. A named control may carry more text after its name (a card with a
     * description); a label standing in for a name may end in a case, as in "Continue (nothing entered)".
     */
    function controlsOf(link, doc, named) {
        if (link.control && link.control.startsWith(SELECTOR_PREFIX)) {
            return UI.queryAll(doc, link.control.slice(SELECTOR_PREFIX.length)).filter(visible);
        }
        const wanted = fold(link.control || link.label);
        const matching = (test) => named.filter(([, name]) => name && test(name)).map(([element]) => element);
        const exact = matching((name) => name === wanted);
        if (exact.length || !wanted) {
            return exact;
        }
        if (link.control) {
            return matching((name) => name.startsWith(`${wanted} `));
        }
        const bare = wanted.replace(/\s*\([^()]*\)$/, "");

        return matching((name) => name === bare);
    }

    /** Where an `<a href>` leads, null for an address that cannot be read. A link inside an SVG keeps it apart. */
    function linkUrl(anchor) {
        const href = typeof anchor.href === "string" ? anchor.href : anchor.href.baseVal;

        return URL.canParse(href, anchor.baseURI) ? new URL(href, anchor.baseURI) : null;
    }

    /** The other item that shows the file at `pathname`; of several, the one as wide as `item`. */
    function itemAt(pathname, item, items) {
        const path = UI.plainPath(pathname);
        if (item.src && path === UI.filePath(item)) {
            return null;
        }
        const found = items.filter((other) => other.src && other.status !== "archived" && UI.filePath(other) === path);

        return found.find((other) => other.width === item.width) || found[0] || null;
    }

    /**
     * Every way out of `item` with the elements that take it, empty when the screen shows none. An `<a href>`
     * to another item's file is a way out too, without a link in the hub. `doc` is null while no page is live.
     */
    function routesOf(item, items, doc) {
        if (!doc) {
            return item.links.map((link) => ({
                link,
                elements: [],
            }));
        }
        const named = [...doc.querySelectorAll(CONTROLS)].filter(visible).map((element) => [
            element,
            fold(controlName(element)),
        ]);
        const routes = item.links.map((link) => ({
            link,
            elements: controlsOf(link, doc, named),
        }));
        for (const anchor of doc.querySelectorAll("a[href]")) {
            const url = visible(anchor) && linkUrl(anchor);
            const target = url && url.origin === doc.location.origin && itemAt(url.pathname, item, items);
            if (!target || routes.some((route) => route.elements.includes(anchor))) {
                continue;
            }
            const known = routes.filter((route) => route.link.to === target.id);
            const route = known.find(({ elements }) => !elements.length) || known[0];
            if (route) {
                route.elements.push(anchor);
                continue;
            }
            routes.push({
                link: {
                    to: target.id,
                    label: controlName(anchor),
                },
                elements: [
                    anchor,
                ],
            });
        }

        return routes;
    }

    /**
     * Whether a press on `inner`, a control without a link, counts for the linked `outer` around it. It does
     * inside a label, and when `outer` only wraps that one control; a card's own small buttons are not the card.
     */
    function standsFor(outer, inner) {
        if (outer.localName === "label") {
            return true;
        }

        return outer.querySelectorAll(CONTROLS).length === 1
            && (!outer.matches(CONTROLS) || fold(controlName(outer)) === fold(controlName(inner)));
    }

    /** Whether a press on a linked `element` does nothing: it is off, or it only wraps a control that is. */
    function leadsOff(element) {
        const inner = [...element.querySelectorAll(CONTROLS)];

        return isOff(element) || (inner.length === 1 && isOff(inner[0]) && standsFor(element, inner[0]));
    }

    /** The routes of the innermost linked control around `target`, and whether that control is off. */
    function hit(target, routes) {
        let inner = null;
        for (let node = target; node; node = node.parentElement) {
            const found = routes.filter((route) => route.elements.includes(node));
            if (found.length) {
                return {
                    routes: !inner || standsFor(node, inner) ? found : [],
                    off: leadsOff(node),
                };
            }
            if (!inner && node.localName !== "label" && node.matches(CONTROLS)) {
                inner = node;
            }
        }

        return {
            routes: [],
            off: false,
        };
    }

    function controlAt(target) {
        return target.closest(CONTROLS);
    }

    function isButton(control) {
        return control.matches(BUTTONS);
    }

    function isBack(control) {
        return BACK_NAMES.includes(fold(controlName(control)));
    }

    /** Whether a press at `target` follows an `<a href>` out of the screen's own document. */
    function leavesScreen(target) {
        const anchor = target.closest("a[href]");
        const url = anchor && linkUrl(anchor);
        const own = target.ownerDocument.location;

        return Boolean(url) && url.protocol !== "javascript:"
            && (url.origin !== own.origin || UI.plainPath(url.pathname) !== UI.plainPath(own.pathname));
    }

    // ---- The path walked: `#demo=<id>` names the screen, history.state holds the steps that led to it ---------

    /** The steps `{ id, via }`, the last one being the screen shown; null outside a demo. */
    function readPath() {
        const id = new URLSearchParams(location.hash.slice(1)).get("demo");
        if (!id) {
            return null;
        }
        const stored = history.state && history.state.demo;

        return Array.isArray(stored) && stored.length && stored[stored.length - 1].id === id ? stored : [
            {
                id,
                via: null,
            },
        ];
    }

    /**
     * Makes `path` the path walked. Going back is a new entry too, never `history.go()`: the frame shares the
     * tab's history, so a link or a `pushState` inside a screen would be counted as a step.
     */
    function writePath(path) {
        history.pushState({
            demo: path,
        }, "", `#demo=${encodeURIComponent(path[path.length - 1].id)}`);
    }

    // ---- What was seen: the ids of the screens shown in this tab ---------------------------------------------

    function readSeen() {
        return new Set(JSON.parse(sessionStorage.getItem(SEEN_KEY) || "[]"));
    }

    function markSeen(id) {
        sessionStorage.setItem(SEEN_KEY, JSON.stringify([
            ...readSeen().add(id),
        ]));
    }

    /** The ids of the screens that links lead to from `id`, itself included. */
    function reachable(id, items) {
        const byId = new Map(items.map((item) => [
            item.id,
            item,
        ]));
        const found = new Set([
            id,
        ]);
        for (const current of found) {
            for (const link of byId.get(current).links) {
                if (byId.has(link.to)) {
                    found.add(link.to);
                }
            }
        }

        return found;
    }

    return {
        controlName,
        routesOf,
        itemAt,
        hit,
        leadsOff,
        controlAt,
        isButton,
        isBack,
        leavesScreen,
        readPath,
        writePath,
        readSeen,
        markSeen,
        reachable,
    };
})();
