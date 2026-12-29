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
    const SELECTOR_PREFIX = "css:";
    const BACK_NAMES = [
        "back",
        "go back",
        "geri",
        "geri dön",
    ];

    function fold(text) {
        return String(text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    }

    /** What a person would call the control: its label for a screen reader, else the text on it. */
    function controlName(element) {
        const image = element.querySelector("img[alt]");
        const name = [
            element.getAttribute("aria-label"),
            element.innerText,
            element.value,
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
        const byPath = new Map(items.filter((other) => other.src && other.id !== item.id).map((other) => [
            new URL(UI.fileUrl(other.src), location.href).pathname,
            other,
        ]));
        for (const anchor of doc.querySelectorAll("a[href]")) {
            const target = visible(anchor) && byPath.get(anchor.pathname);
            if (target && !routes.some((route) => route.link.to === target.id)) {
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
        }

        return routes;
    }

    /** The routes of the innermost linked control around `target`, none when that control is off. */
    function hit(target, routes) {
        for (let node = target; node; node = node.parentElement) {
            const found = routes.filter((route) => route.elements.includes(node));
            if (found.length) {
                return isOff(node) ? [] : found;
            }
        }

        return [];
    }

    function controlAt(target) {
        return target.closest(CONTROLS);
    }

    function isBack(control) {
        return BACK_NAMES.includes(fold(controlName(control)));
    }

    /** Following this link would leave the screen's own document, which the demo never lets the frame do. */
    function leavesScreen(control) {
        return control.localName === "a" && (
            control.origin !== control.ownerDocument.location.origin
            || control.pathname !== control.ownerDocument.location.pathname
        );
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

    function pushStep(path, id, via) {
        history.pushState({
            demo: [
                ...path,
                {
                    id,
                    via,
                },
            ],
        }, "", `#demo=${encodeURIComponent(id)}`);
    }

    /** Goes back to the step at `index`; the page hears it as `popstate`. */
    function backTo(path, index) {
        const steps = index - (path.length - 1);
        if (steps < 0) {
            history.go(steps);
        }
    }

    return {
        controlName,
        routesOf,
        hit,
        isOff,
        controlAt,
        isBack,
        leavesScreen,
        readPath,
        pushStep,
        backTo,
    };
})();
