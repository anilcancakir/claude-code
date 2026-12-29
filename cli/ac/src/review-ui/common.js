// Shared runtime of the review hub pages: strings, API access, markdown and the per-kind artifact viewer.
// Loaded as a classic script before each page's inline script; everything public hangs off `ReviewUI`.
const ReviewUI = (() => {
    const STRINGS = {
        en: {
            "page.hub": "{title} · review hub",
            "page.review": "{title} · review",
            "round": "Round {n}",
            "answeredCount": "{done} / {total} answered",
            "openHub": "Open the hub",
            "saving": "Saving…",
            "saved": "Saved {time}",
            "saveFailed": "Not saved: {error}",
            "loadFailed": "Cannot reach the review server: {error}",
            "loading": "Loading…",
            "fileFailed": "Could not load {path}: {error}",
            "approve": "Approve",
            "revise": "Request revision",
            "later": "Later",
            "choose": "Choose",
            "previous": "Previous",
            "next": "Next",
            "summaryNav": "Summary",
            "reviseNeedsNote": "Write a note or a pin before asking for a revision.",
            "brief": "What to review",
            "itemSummary": "Summary",
            "yourPins": "Your pins",
            "noPins": "No pins yet.",
            "pinPlaceholder": "What should change here?",
            "deletePin": "Delete pin {n}",
            "pinNotFound": "not found in the current text",
            "showPreviousPins": "Show previous pins",
            "note": "Note",
            "notePlaceholderItem": "What should change? Optional when approving.",
            "notePlaceholderDecision": "Reasoning or another way (optional)",
            "history": "History",
            "noHistory": "No notes yet.",
            "answered": "Answered: {verdict}",
            "decision": "Decision",
            "options": "Options",
            "recommended": "Recommended",
            "example": "Example",
            "context": "Context",
            "nothingWaiting": "Nothing waiting for review",
            "summaryTitle": "Round summary",
            "summaryHint": "Every answer is already saved. Sending the round tells the agent you are done.",
            "unanswered": "Unanswered",
            "unansweredCount": "{n} unanswered; they stay for the next round.",
            "sendRound": "Send round",
            "sending": "Sending…",
            "sendFailed": "Could not send the round: {error}",
            "roundSent": "Round {n} sent",
            "sentSummary": "{approved} approved · {revise} revision · {chose} chosen · {skipped} later",
            "backToHub": "Back to the hub",
            "live": "Live",
            "still": "Still",
            "pinMode": "Pin mode",
            "hintImage": "Click the image to pin a note.",
            "hintPinMode": "Pin mode is on: a click pins the element. Turn it off to use the page.",
            "hintInteractive": "The page is interactive.",
            "pinMoment": "Pin at this moment",
            "noteMoment": "Note at this moment",
            "hintPinMoment": "Click the frame to place the pin.",
            "hintMarkdown": "Select text to add a note.",
            "addNote": "Add note",
            "pageNumber": "Page",
            "noteOnPage": "Note on page",
            "pageShort": "p. {n}",
            "notInHub": "(not in the hub)",
            "audioFile": "Audio",
            "pdfFile": "PDF",
            "imageNotLoaded": "Image not loaded: {alt}",
            "frontMatter": "Front matter",
            "startReview": "Start review ({n})",
            "all": "All",
            "ungrouped": "Other",
            "decisions": "Decisions",
            "noItems": "No items match this filter.",
            "emptyHub": "Nothing here yet.",
            "close": "Close",
            "fromHere": "From here",
            "toHere": "To here",
            "none": "None.",
            "details": "Details",
            "revisePins": "Pins of the latest revision request",
            "lastNote": "Last note {date}",
            "chosen": "Chosen",
            "statusChange": "Status: {status}",
            "choseOption": "Chose: {option}",
            "by.user": "You",
            "by.agent": "Agent",
            "type.approved": "Approved",
            "type.revise": "Revision",
            "type.skipped": "Later",
            "type.chose": "Chosen",
            "type.redrawn": "Redrawn",
            "type.note": "Note",
            "type.status": "Status",
            "status.planned": "Planned",
            "status.review": "In review",
            "status.redo": "To redo",
            "status.approved": "Approved",
            "status.archived": "Archived",
            "status.open": "Open",
            "status.decided": "Decided",
            "readOnlyBanner": "{root}: read-only preview, exported {date}",
            "readOnlyTitle": "Read-only preview",
            "readOnlyReview": "This export only shows the hub; answering happens in the live review.",
            "view": "View",
            "viewList": "List",
            "viewFlow": "Flow",
            "flowMap": "Flow of the items",
            "notLinked": "Not linked yet",
            "zoomIn": "Zoom in",
            "zoomOut": "Zoom out",
            "fit": "Fit",
            "spec": "Spec",
            "earlierVersions": "Earlier versions",
            "currentVersion": "Current",
            "showingVersion": "Showing an earlier version: {label}",
            "backToCurrent": "Back to current",
            "openLarge": "Open {name} large",
            "demo": "Demo",
            "demoStart": "Start the demo here",
            "demoOf": "Start the demo at {name}",
            "demoStep": "Step {n}",
            "demoBackToFlow": "Back to the flow",
            "demoBack": "Back",
            "demoRestart": "Restart",
            "demoWalk": "Walk",
            "demoPin": "Pin",
            "demoWalkHint": "Press the buttons of the screen. ← back, R restart, C pin.",
            "demoPinHint": "Click what should change. Esc returns to walking.",
            "demoPath": "The way here",
            "demoOut": "From here",
            "demoIn": "To here",
            "demoSeen": "{seen} of {total} screens seen",
            "demoLoose": "Without a button on the screen",
            "demoOff": "off until the screen is filled in",
            "demoOffPressed": "“{name}” is off until the screen is filled in.",
            "demoCase": "“{name}”: which case?",
            "demoUnlinked": "“{name}” leads nowhere in the flow.",
            "demoUnlinkedBare": "This button leads nowhere in the flow.",
            "demoNotInHub": "This leads to “{to}”, which is not in the hub yet.",
            "demoStrayed": "The screen opened a page that is not in the hub.",
            "demoUnsent": "Not sent yet",
            "demoSendAll": "Ask for these changes ({n})",
            "demoPinIt": "Pin it",
            "demoMissed": "The framed buttons lead on.",
            "demoNoRoutes": "No button here leads on; use the list on the right.",
            "demoUnknown": "This screen is not in the hub.",
            "demoArrived": "you came from here",
        },
        tr: {
            "page.hub": "{title} · inceleme merkezi",
            "page.review": "{title} · inceleme",
            "round": "Tur {n}",
            "answeredCount": "{done} / {total} yanıtlandı",
            "openHub": "Merkezi aç",
            "saving": "Kaydediliyor…",
            "saved": "Kaydedildi {time}",
            "saveFailed": "Kaydedilemedi: {error}",
            "loadFailed": "İnceleme sunucusuna ulaşılamıyor: {error}",
            "loading": "Yükleniyor…",
            "fileFailed": "{path} yüklenemedi: {error}",
            "approve": "Onayla",
            "revise": "Revize iste",
            "later": "Sonra",
            "choose": "Seç",
            "previous": "Önceki",
            "next": "Sonraki",
            "summaryNav": "Özet",
            "reviseNeedsNote": "Revize istemeden önce bir not yaz ya da bir işarete not ekle.",
            "brief": "Neyi inceliyorsun",
            "itemSummary": "Özet",
            "yourPins": "İşaretlerin",
            "noPins": "Henüz işaret yok.",
            "pinPlaceholder": "Burada ne değişmeli?",
            "deletePin": "{n}. işareti sil",
            "pinNotFound": "güncel metinde bulunamadı",
            "showPreviousPins": "Önceki işaretleri göster",
            "note": "Not",
            "notePlaceholderItem": "Ne değişmeli? Onaylarken isteğe bağlı.",
            "notePlaceholderDecision": "Gerekçe ya da başka bir yol (isteğe bağlı)",
            "history": "Geçmiş",
            "noHistory": "Henüz not yok.",
            "answered": "Yanıt: {verdict}",
            "decision": "Karar",
            "options": "Seçenekler",
            "recommended": "Önerilen",
            "example": "Örnek",
            "context": "Bağlam",
            "nothingWaiting": "İnceleme bekleyen bir şey yok",
            "summaryTitle": "Tur özeti",
            "summaryHint": "Her yanıt zaten kaydedildi. Turu göndermek ajana bitirdiğini bildirir.",
            "unanswered": "Yanıtsız",
            "unansweredCount": "{n} öğe yanıtsız; bir sonraki tura kalır.",
            "sendRound": "Turu gönder",
            "sending": "Gönderiliyor…",
            "sendFailed": "Tur gönderilemedi: {error}",
            "roundSent": "{n}. tur gönderildi",
            "sentSummary": "{approved} onay · {revise} revize · {chose} seçim · {skipped} sonraya",
            "backToHub": "Merkeze dön",
            "live": "Canlı",
            "still": "Görsel",
            "pinMode": "İşaret modu",
            "hintImage": "Not iliştirmek için görsele tıkla.",
            "hintPinMode": "İşaret modu açık: tıklama öğeyi işaretler. Sayfayı kullanmak için kapat.",
            "hintInteractive": "Sayfa etkileşimli.",
            "pinMoment": "Bu ana işaret koy",
            "noteMoment": "Bu ana not ekle",
            "hintPinMoment": "İşareti koymak için kareye tıkla.",
            "hintMarkdown": "Not eklemek için metin seç.",
            "addNote": "Not ekle",
            "pageNumber": "Sayfa",
            "noteOnPage": "Sayfaya not ekle",
            "pageShort": "s. {n}",
            "notInHub": "(merkezde yok)",
            "audioFile": "Ses",
            "pdfFile": "PDF",
            "imageNotLoaded": "Görsel yüklenmedi: {alt}",
            "frontMatter": "Ön bilgi",
            "startReview": "İncelemeye başla ({n})",
            "all": "Tümü",
            "ungrouped": "Diğer",
            "decisions": "Kararlar",
            "noItems": "Bu filtreye uyan öğe yok.",
            "emptyHub": "Henüz bir şey yok.",
            "close": "Kapat",
            "fromHere": "Buradan",
            "toHere": "Buraya",
            "none": "Yok.",
            "details": "Ayrıntılar",
            "revisePins": "Son revize isteğinin işaretleri",
            "lastNote": "Son not {date}",
            "chosen": "Seçilen",
            "statusChange": "Durum: {status}",
            "choseOption": "Seçim: {option}",
            "by.user": "Sen",
            "by.agent": "Ajan",
            "type.approved": "Onaylandı",
            "type.revise": "Revize",
            "type.skipped": "Sonra",
            "type.chose": "Seçildi",
            "type.redrawn": "Yeniden çizildi",
            "type.note": "Not",
            "type.status": "Durum",
            "status.planned": "Planlandı",
            "status.review": "İncelemede",
            "status.redo": "Yeniden yapılacak",
            "status.approved": "Onaylandı",
            "status.archived": "Arşivlendi",
            "status.open": "Açık",
            "status.decided": "Karara bağlandı",
            "readOnlyBanner": "{root}: salt okunur önizleme, {date} tarihinde dışa aktarıldı",
            "readOnlyTitle": "Salt okunur önizleme",
            "readOnlyReview": "Bu dışa aktarım yalnızca merkezi gösterir; yanıtlar canlı incelemede verilir.",
            "view": "Görünüm",
            "viewList": "Liste",
            "viewFlow": "Akış",
            "flowMap": "Öğelerin akışı",
            "notLinked": "Henüz bağlanmamış",
            "zoomIn": "Yakınlaştır",
            "zoomOut": "Uzaklaştır",
            "fit": "Sığdır",
            "spec": "Tanım",
            "earlierVersions": "Önceki sürümler",
            "currentVersion": "Güncel",
            "showingVersion": "Önceki bir sürüm gösteriliyor: {label}",
            "backToCurrent": "Güncel sürüme dön",
            "openLarge": "{name} öğesini büyük aç",
            "demo": "Demo",
            "demoStart": "Demoyu buradan başlat",
            "demoOf": "Demoyu {name} ekranından başlat",
            "demoStep": "Adım {n}",
            "demoBackToFlow": "Akışa dön",
            "demoBack": "Geri",
            "demoRestart": "Baştan",
            "demoWalk": "Gez",
            "demoPin": "İşaretle",
            "demoWalkHint": "Ekrandaki düğmelere bas. ← geri, R baştan, C işaretle.",
            "demoPinHint": "Değişmesi gereken yere tıkla. Esc ile gezmeye dönersin.",
            "demoPath": "Geldiğin yol",
            "demoOut": "Buradan nereye",
            "demoIn": "Buraya nereden",
            "demoSeen": "{total} ekranın {seen} tanesi görüldü",
            "demoLoose": "Ekranda düğmesi olmayanlar",
            "demoOff": "ekran doldurulunca açılır",
            "demoOffPressed": "“{name}” ekran doldurulunca açılır.",
            "demoCase": "“{name}”: hangi durum?",
            "demoUnlinked": "“{name}” akışta bir yere gitmiyor.",
            "demoUnlinkedBare": "Bu düğme akışta bir yere gitmiyor.",
            "demoNotInHub": "Bu düğme “{to}” ekranına gidiyor, o ekran henüz merkezde yok.",
            "demoStrayed": "Ekran, merkezde olmayan bir sayfa açtı.",
            "demoUnsent": "Henüz gönderilmedi",
            "demoSendAll": "Hepsi için revize iste ({n})",
            "demoPinIt": "İşaretle",
            "demoMissed": "Çerçeveli düğmeler ilerletir.",
            "demoNoRoutes": "Bu ekranda ilerleten düğme yok; sağdaki listeden geç.",
            "demoUnknown": "Bu ekran merkezde yok.",
            "demoArrived": "buradan geldin",
        },
    };
    const VERDICTS = [
        "approved",
        "revise",
        "skipped",
        "chose",
    ];
    const POLL_MS = 2000;
    const QUOTE_CONTEXT = 32;
    const VIDEO_PIN_WINDOW = 0.75;
    const DEFAULT_FRAME_WIDTH = 390;
    // As long as the `rv-flash` animation in app.css.
    const OUTLINE_MS = 900;
    /** How often a screen's frame is asked whether its next page is there. */
    const ARRIVAL_MS = 30;
    // A frame whose document cannot be measured gets a screen-like height: a phone below this width, else 16:10.
    const PORTRAIT_BELOW = 600;
    const PHONE_RATIO = 844 / 390;
    const WIDE_RATIO = 10 / 16;
    // data.js runs first: live it defines nothing, an export sets `{ hub, root, exportedAt, texts }`.
    const STATIC = window.REVIEW_STATIC || null;

    let lang = "en";

    /** Adds a page's own texts, `{ en: {...}, tr: {...} }`, to the shared table. */
    function addStrings(strings) {
        for (const [code, table] of Object.entries(strings)) {
            STRINGS[code] = {
                ...STRINGS[code],
                ...table,
            };
        }
    }

    function setLang(next) {
        lang = STRINGS[next] ? next : "en";
        document.documentElement.lang = lang;
    }

    function t(key, params) {
        const template = STRINGS[lang][key] ?? STRINGS.en[key] ?? key;

        return template.replace(/\{(\w+)\}/g, (match, name) => (
            params && name in params ? String(params[name]) : match
        ));
    }

    function esc(text) {
        return String(text ?? "").replace(/[&<>"']/g, (c) => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            "\"": "&quot;",
            "'": "&#39;",
        }[c]));
    }

    function unesc(text) {
        return text.replace(/&(amp|lt|gt|quot|#39);/g, (match, name) => ({
            "amp": "&",
            "lt": "<",
            "gt": ">",
            "quot": "\"",
            "#39": "'",
        }[name]));
    }

    /**
     * Builds an element; strings among the children become text nodes, so untrusted data never reaches markup.
     * Props: `class`, `text`, `value`, `on<event>` handlers, `style` object; anything else becomes an attribute,
     * skipped when null, undefined or false.
     */
    function h(tag, props, ...children) {
        const node = document.createElement(tag);

        for (const [key, value] of Object.entries(props || {})) {
            if (value === null || value === undefined || value === false) {
                continue;
            }
            if (key === "class") {
                node.className = value;
            } else if (key === "text") {
                node.textContent = value;
            } else if (key === "value") {
                node.value = value;
            } else if (key === "style") {
                Object.assign(node.style, value);
            } else if (key.startsWith("on")) {
                node.addEventListener(key.slice(2), value);
            } else {
                node.setAttribute(key, value === true ? "" : String(value));
            }
        }
        node.append(...children.flat(Infinity).filter((child) => (
            child !== null && child !== undefined && child !== false
        )));

        return node;
    }

    /** Relative, so the same pages work served at `/` and opened from an exported folder. */
    function fileUrl(path) {
        return "files/" + String(path).split("/").map(encodeURIComponent).join("/");
    }

    /** A URL's pathname with every escape undone, byte by byte: a link may write `@` where `fileUrl` has `%40`. */
    function plainPath(pathname) {
        return pathname.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    }

    /** The `plainPath` an item's file is served at. */
    function filePath(item) {
        return plainPath(new URL(fileUrl(item.src), location.href).pathname);
    }

    /**
     * The text of an entity: its `body` when it has no `src`, else the file. An export carries the text of
     * every markdown and text item, because a page opened from `file://` cannot fetch; any other path is
     * fetched from the folder, which works once the export is served.
     */
    function readText(entity) {
        if (!entity.src) {
            return Promise.resolve(entity.body ?? "");
        }
        if (STATIC && Object.hasOwn(STATIC.texts, entity.src)) {
            return Promise.resolve(STATIC.texts[entity.src]);
        }

        return fetch(fileUrl(entity.src), {
            cache: "no-store",
        }).then((response) => {
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            return response.text();
        });
    }

    async function postJson(path, body, options) {
        const response = await fetch(path, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
            keepalive: Boolean(options && options.keepalive),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.error || `HTTP ${response.status}`);
        }

        return data;
    }

    /**
     * Polls `/api/hub` every two seconds and hands the payload to `onData` only when `rev` moved.
     * Returns `refresh()`, which polls at once and resolves after `onData` ran.
     */
    function watchHub(onData, onError) {
        let rev = null;
        let timer = null;
        let inFlight = null;

        async function poll() {
            clearTimeout(timer);
            try {
                const response = await fetch("/api/hub", {
                    cache: "no-store",
                });
                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}`);
                }
                const data = await response.json();
                if (data.rev !== rev) {
                    rev = data.rev;
                    onData(data);
                }
            } catch (error) {
                onError(error);
            }
            timer = setTimeout(refresh, POLL_MS);
        }

        function refresh() {
            inFlight ||= poll().finally(() => {
                inFlight = null;
            });

            return inFlight;
        }

        refresh();

        return refresh;
    }

    function formatDate(iso) {
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) {
            return String(iso ?? "");
        }

        return date.toLocaleString(lang, {
            day: "numeric",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
        });
    }

    function formatClock(date) {
        return date.toLocaleTimeString(lang, {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hour12: false,
        });
    }

    /** Seconds as `m:ss.s`, the timecode a video pin is listed with. */
    function formatTime(seconds) {
        const total = Math.max(0, Number(seconds) || 0);
        const minutes = Math.floor(total / 60);
        const rest = (total - minutes * 60).toFixed(1).padStart(4, "0");

        return `${minutes}:${rest}`;
    }

    function statusChip(status) {
        return h("span", {
            class: `rv-chip rv-chip--${status}`,
            text: t(`status.${status}`),
        });
    }

    function verdictChip(type) {
        return h("span", {
            class: `rv-verdict rv-verdict--${type}`,
            text: t(`type.${type}`),
        });
    }

    /** Items in group order with ungrouped (or unknown-group) items last, hub order kept inside a group. */
    function orderedItems(hub) {
        const rank = new Map(hub.groups.map((group, index) => [group.id, index]));
        const rankOf = (entity) => rank.get(entity.group) ?? hub.groups.length;

        return hub.items
            .map((item, index) => ({
                item,
                index,
            }))
            .sort((a, b) => rankOf(a.item) - rankOf(b.item) || a.index - b.index)
            .map((entry) => entry.item);
    }

    function groupName(hub, id) {
        const group = hub.groups.find((candidate) => candidate.id === id);

        return group ? group.name : "";
    }

    /** The pins of the newest `revise` note, which is what the agent last worked from. */
    function latestRevisePins(entity) {
        const note = [...entity.notes].reverse().find((candidate) => candidate.type === "revise");

        return note ? note.pins : [];
    }

    function pinLabel(pin) {
        const anchor = pin.anchor;
        if (anchor.kind === "time") {
            return formatTime(anchor.t);
        }
        if (anchor.kind === "page") {
            return t("pageShort", {
                n: anchor.page,
            });
        }
        if (anchor.kind === "quote") {
            const exact = anchor.exact.length > 48 ? anchor.exact.slice(0, 47) + "…" : anchor.exact;

            return `“${exact}”`;
        }

        return "";
    }

    function noteHeadline(note) {
        const parts = [
            formatDate(note.at),
            t(`by.${note.by}`),
            t(`type.${note.type}`),
            t("round", {
                n: note.round,
            }),
        ];

        return parts.join(" · ");
    }

    /** Notes newest first: date, author, type, text and numbered pins. */
    function notesList(notes) {
        if (!notes.length) {
            return h("p", {
                class: "rv-muted",
                text: t("noHistory"),
            });
        }

        return h("ol", {
            class: "rv-notes",
        }, [...notes].reverse().map((note) => h("li", {
            class: `rv-note rv-note--${note.by}`,
        }, [
            h("div", {
                class: "rv-note-head rv-mono",
                text: noteHeadline(note),
            }),
            note.type === "status" && note.status ? h("p", {
                text: t("statusChange", {
                    status: t(`status.${note.status}`),
                }),
            }) : null,
            note.option ? h("p", {
                text: t("choseOption", {
                    option: note.option,
                }),
            }) : null,
            note.text ? h("p", {
                class: "rv-note-text",
                text: note.text,
            }) : null,
            note.pins.length ? h("ol", {
                class: "rv-note-pins",
            }, note.pins.map((pin, index) => h("li", null, [
                h("span", {
                    class: "rv-num",
                    text: String(index + 1),
                }),
                pinLabel(pin) ? h("span", {
                    class: "rv-mono rv-muted",
                    text: pinLabel(pin),
                }) : null,
                h("span", {
                    text: pin.text,
                }),
            ]))) : null,
        ])));
    }

    /** What a viewer shows for earlier version `index`: the item with that file; a spec's versions are markdown. */
    function versionEntity(item, index) {
        const version = item.versions[index];

        return {
            ...item,
            kind: item.kind || "markdown",
            src: version.src,
            still: undefined,
            name: `${item.name} · ${version.label}`,
        };
    }

    /** "Earlier versions" with the current file first; `onPick(index)` gets null for the current one. */
    function versionsList(item, active, onPick) {
        const versions = item.versions || [];
        if (!versions.length) {
            return null;
        }
        const entry = (index, label, note) => h("button", {
            "type": "button",
            "class": active === index ? "is-on" : null,
            "aria-pressed": active === index ? "true" : "false",
            "onclick": () => onPick(index),
        }, h("span", {
            text: label,
        }), note ? h("small", {
            text: note,
        }) : null);

        return h("div", null, h("div", {
            class: "rv-label",
            text: t("earlierVersions"),
        }), h("div", {
            class: "rv-links rv-versions",
        }, entry(null, t("currentVersion"), ""), versions.map((version, index) => (
            entry(index, version.label, version.note)
        ))));
    }

    /** The bar above a viewer that shows an earlier version, or null while the current file is shown. */
    function versionBar(item, active, onBack) {
        if (active === null) {
            return null;
        }

        return h("div", {
            class: "rv-version-bar",
        }, h("span", {
            text: t("showingVersion", {
                label: item.versions[active].label,
            }),
        }), h("button", {
            type: "button",
            class: "rv-button",
            onclick: onBack,
        }, t("backToCurrent")));
    }

    /** An item with both a file and a `body` shows the body beside the file as its spec. */
    function specBox(entity) {
        if (!entity.src || !entity.body) {
            return null;
        }
        const body = h("div", {
            class: "rv-spec",
        });
        body.innerHTML = renderMarkdown(entity.body, "");

        return h("div", {
            class: "rv-box",
        }, h("div", {
            class: "rv-eyebrow",
            text: t("spec"),
        }), body);
    }

    // ---- Markdown ------------------------------------------------------------------------------------------

    function resolvePath(baseDir, target) {
        const absolute = target.startsWith("/");
        const parts = absolute ? [] : baseDir.split("/").filter(Boolean);
        for (const segment of target.split("/")) {
            if (segment === "..") {
                parts.pop();
            } else if (segment && segment !== ".") {
                parts.push(segment);
            }
        }

        return parts.join("/");
    }

    function splitUrl(url) {
        const match = url.match(/^([^?#]*)(.*)$/);

        return [
            decodeURIComponent(match[1]),
            match[2],
        ];
    }

    function isExternal(url) {
        return /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("//");
    }

    /** `href` for a markdown link: project files go through `/files/`, only web and mail schemes pass through. */
    function linkHref(url, baseDir) {
        if (url.startsWith("#")) {
            return url;
        }
        if (isExternal(url)) {
            return /^(https?|mailto):/i.test(url) ? url : null;
        }
        const [path, rest] = splitUrl(url);

        return fileUrl(resolvePath(baseDir, path)) + rest;
    }

    function renderInline(raw, baseDir) {
        const codes = [];
        let html = esc(raw).replace(/`([^`]+)`/g, (match, code) => {
            codes.push(`<code>${code}</code>`);

            return `\u0000${codes.length - 1}\u0000`;
        });
        html = html.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, (match, alt, url) => {
            const target = unesc(url);
            if (isExternal(target)) {
                // Remote images would be a network request the hub must not make.
                return `<span class="rv-muted">${esc(t("imageNotLoaded", {
                    alt: unesc(alt) || target,
                }))}</span>`;
            }
            const [path] = splitUrl(target);

            return `<img src="${esc(fileUrl(resolvePath(baseDir, path)))}" alt="${alt}" loading="lazy">`;
        });
        html = html.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, (match, text, url) => {
            const href = linkHref(unesc(url), baseDir);

            if (href === null) {
                return text;
            }

            return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
        });
        html = html
            .replace(/\*\*(?=\S)(.+?)\*\*/g, "<strong>$1</strong>")
            .replace(/__(?=\S)(.+?)__/g, "<strong>$1</strong>")
            .replace(/\*(?=\S)([^*]+?)\*/g, "<em>$1</em>")
            .replace(/(^|[^\w])_(?=\S)([^_]+?)_(?!\w)/g, "$1<em>$2</em>");

        return html.replace(/\u0000(\d+)\u0000/g, (match, index) => codes[Number(index)]);
    }

    const BLOCK_START = /^(\s*(```|~~~)|#{1,6}\s|\s*>|\s*([-*+]|\d+[.)])\s+|\s*([-*_])(\s*\4){2,}\s*$)/;
    const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
    const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

    function tableCells(line) {
        return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
    }

    function renderList(lines, baseDir) {
        const ordered = /^\s*\d/.test(lines[0]);
        const indent = lines[0].match(/^\s*/)[0].length;
        const items = [];
        for (const line of lines) {
            const match = line.match(LIST_ITEM);
            if (match && match[1].length <= indent) {
                items.push([match[3]]);
            } else {
                items[items.length - 1].push(line.slice(Math.min(indent + 2, line.match(/^\s*/)[0].length)));
            }
        }
        const body = items.map((item) => {
            const [first, ...rest] = item;
            const nested = rest.some((line) => line.trim()) ? renderBlocks(rest, baseDir) : "";

            return `<li>${renderInline(first, baseDir)}${nested}</li>`;
        }).join("");

        return ordered ? `<ol>${body}</ol>` : `<ul>${body}</ul>`;
    }

    function renderBlocks(lines, baseDir) {
        const out = [];
        let i = 0;
        while (i < lines.length) {
            const line = lines[i];
            const fence = line.match(/^\s*(```|~~~)/);
            if (!line.trim()) {
                i++;
            } else if (fence) {
                const code = [];
                for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) {
                    code.push(lines[i]);
                }
                i++;
                out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
            } else if (/^#{1,6}\s/.test(line)) {
                const level = line.match(/^#+/)[0].length;
                const heading = line.slice(level).trim().replace(/\s#+$/, "");
                out.push(`<h${level}>${renderInline(heading, baseDir)}</h${level}>`);
                i++;
            } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
                out.push("<hr>");
                i++;
            } else if (/^\s*>/.test(line)) {
                const quoted = [];
                for (; i < lines.length && /^\s*>/.test(lines[i]); i++) {
                    quoted.push(lines[i].replace(/^\s*>\s?/, ""));
                }
                out.push(`<blockquote>${renderBlocks(quoted, baseDir)}</blockquote>`);
            } else if (LIST_ITEM.test(line)) {
                const block = [];
                const indent = line.match(/^\s*/)[0].length;
                for (; i < lines.length; i++) {
                    const current = lines[i];
                    const continues = LIST_ITEM.test(current) || current.match(/^\s*/)[0].length > indent;
                    const blankBeforeMore = !current.trim() && i + 1 < lines.length
                        && (LIST_ITEM.test(lines[i + 1]) || lines[i + 1].match(/^\s*/)[0].length > indent);
                    if (!(current.trim() && continues) && !blankBeforeMore) {
                        break;
                    }
                    block.push(current);
                }
                out.push(renderList(block, baseDir));
            } else if (line.includes("|") && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1])) {
                const head = tableCells(line);
                const rows = [];
                for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) {
                    rows.push(tableCells(lines[i]));
                }
                const cells = (row, tag) => row
                    .map((cell) => `<${tag}>${renderInline(cell, baseDir)}</${tag}>`)
                    .join("");
                out.push(`<div class="rv-table"><table><thead><tr>${cells(head, "th")}</tr></thead><tbody>${
                    rows.map((row) => `<tr>${cells(row, "td")}</tr>`).join("")}</tbody></table></div>`);
            } else {
                const paragraph = [line];
                for (i++; i < lines.length && lines[i].trim() && !BLOCK_START.test(lines[i]); i++) {
                    paragraph.push(lines[i]);
                }
                out.push(`<p>${renderInline(paragraph.join("\n"), baseDir)}</p>`);
            }
        }

        return out.join("\n");
    }

    /** Markdown to HTML; every piece of source text is escaped before any tag is added. */
    function renderMarkdown(source, path) {
        const baseDir = path.split("/").slice(0, -1).join("/");
        const text = source.replace(/\r\n?/g, "\n");
        const front = text.match(/^---\n([\s\S]*?)\n---\n/);
        const body = front ? text.slice(front[0].length) : text;
        const summary = `<summary>${esc(t("frontMatter"))}</summary>`;
        const frontHtml = front ? `<details class="rv-front">${summary}<pre>${esc(front[1])}</pre></details>` : "";

        return frontHtml + renderBlocks(body.split("\n"), baseDir);
    }

    // ---- Quote anchors -------------------------------------------------------------------------------------

    /** Finds a quote pin in `text`: the full prefix+exact+suffix first, else the `exact` match nearest `start`. */
    function locateQuote(text, anchor) {
        if (!anchor.exact) {
            return -1;
        }
        const whole = text.indexOf(anchor.prefix + anchor.exact + anchor.suffix);
        if (whole !== -1) {
            return whole + anchor.prefix.length;
        }
        let best = -1;
        for (let at = text.indexOf(anchor.exact); at !== -1; at = text.indexOf(anchor.exact, at + 1)) {
            if (best === -1 || Math.abs(at - anchor.start) < Math.abs(best - anchor.start)) {
                best = at;
            }
        }

        return best;
    }

    /** Wraps the text range [start, end) of `root` in `<mark>`s; textContent is unchanged, so offsets stay valid. */
    function markRange(root, start, end, number, ghost) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const targets = [];
        let offset = 0;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const length = node.data.length;
            if (offset + length > start && offset < end) {
                targets.push([
                    node,
                    Math.max(0, start - offset),
                    Math.min(length, end - offset),
                ]);
            }
            offset += length;
        }
        targets.forEach(([node, from, to], index) => {
            const range = document.createRange();
            range.setStart(node, from);
            range.setEnd(node, to);
            const mark = h("mark", {
                class: ghost ? "rv-mark rv-mark--ghost" : "rv-mark",
            });
            range.surroundContents(mark);
            if (index === targets.length - 1) {
                mark.classList.add("rv-mark--end");
                mark.dataset.n = String(number);
            }
        });
    }

    // ---- Viewer --------------------------------------------------------------------------------------------

    // Every caller passes a fraction of a box; a click on its 1 px border lands just outside [0, 1], which the
    // server refuses, so clamp rather than let one stray pin block every save.
    function round4(value) {
        return Math.round(Math.min(1, Math.max(0, value)) * 10000) / 10000;
    }

    function pinDot(number, left, top, ghost) {
        return h("span", {
            class: ghost ? "rv-pin rv-pin--ghost" : "rv-pin",
            style: {
                left,
                top,
            },
            text: String(number),
        });
    }

    /** A unique CSS path for `element`: the nearest unique id, else `tag:nth-of-type(n)` steps up to `body`. */
    function cssPath(element, doc) {
        const steps = [];
        for (let node = element; node && node !== doc.body && node !== doc.documentElement; node = node.parentElement) {
            if (node.id && doc.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
                steps.unshift(`#${CSS.escape(node.id)}`);

                return steps.join(" > ");
            }
            let index = 1;
            for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
                if (sibling.localName === node.localName) {
                    index++;
                }
            }
            steps.unshift(`${CSS.escape(node.localName)}:nth-of-type(${index})`);
        }
        steps.unshift("body");

        return steps.join(" > ");
    }

    function queryAnchor(doc, selector) {
        try {
            return doc.querySelector(selector);
        } catch (error) {
            // A selector written by hand into hub.json can be malformed; the stored x, y still place the pin.
            if (error instanceof DOMException && error.name === "SyntaxError") {
                return null;
            }
            throw error;
        }
    }

    function queryAll(doc, selector) {
        try {
            return [...doc.querySelectorAll(selector)];
        } catch (error) {
            // As in queryAnchor: a selector written by hand can be malformed, and then matches nothing.
            if (error instanceof DOMException && error.name === "SyntaxError") {
                return [];
            }
            throw error;
        }
    }

    function toggleButton(label, on, onclick) {
        return h("button", {
            "type": "button",
            "class": on ? "rv-toggle is-on" : "rv-toggle",
            "aria-pressed": on ? "true" : "false",
            onclick,
        }, label);
    }

    /** Image surface shared by `image` items and the still of an `html` item: `point` pins as numbered dots. */
    function pointSurface(ctx, src, alt) {
        const layer = h("div", {
            class: "rv-layer",
        });
        const img = h("img", {
            src: fileUrl(src),
            alt,
            draggable: "false",
        });
        const shot = h("div", {
            class: ctx.editable ? "rv-shot is-pinnable" : "rv-shot",
        }, img, layer);
        if (ctx.editable) {
            shot.addEventListener("click", (event) => {
                const rect = img.getBoundingClientRect();
                ctx.addPin({
                    kind: "point",
                    x: round4((event.clientX - rect.left) / rect.width),
                    y: round4((event.clientY - rect.top) / rect.height),
                });
            });
        }

        return {
            nodes: [
                shot,
                ctx.editable ? h("p", {
                    class: "rv-hint",
                    text: t("hintImage"),
                }) : null,
            ],
            draw() {
                layer.replaceChildren(...ctx.pinsOf("point").map(({ pin, number, ghost }) => pinDot(
                    number,
                    `${pin.anchor.x * 100}%`,
                    `${pin.anchor.y * 100}%`,
                    ghost,
                )));
            },
            focus() {},
            destroy() {},
        };
    }

    /**
     * Live HTML surface: the iframe is sized to its document, measured at the height of a screen, so it scrolls
     * only when the document has no height of its own. It is scaled down when the column is narrower, and in pin
     * mode a capture-phase click listener turns clicks into `element` pins.
     *
     * With `ctx.screen`, an element, the frame is one screen of a device instead: it keeps the screen's height,
     * scrolls inside, and is scaled to fit that element whole. Clicks outside pin mode go to `ctx.onClick`.
     */
    function liveSurface(ctx, item, host) {
        const width = item.width || DEFAULT_FRAME_WIDTH;
        const screenHeight = Math.round(width * (width < PORTRAIT_BELOW ? PHONE_RATIO : WIDE_RATIO));
        const iframe = h("iframe", {
            src: fileUrl(item.src),
            title: item.name,
            scrolling: "no",
        });
        const inner = h("div", {
            class: "rv-live-inner",
        }, iframe);
        const layer = h("div", {
            class: "rv-layer",
        });
        const outlines = h("div", {
            class: "rv-layer",
        });
        const box = h("div", {
            class: ctx.screen ? "rv-live rv-live--screen is-loading" : "rv-live",
        }, inner, outlines, layer);
        const hint = h("p", {
            class: "rv-hint",
        });
        let height = 0;
        let scale = 1;
        let docObserver = null;
        let lateTimer = null;
        let outlined = [];
        let outlineTimer = null;
        let liveTimer = null;
        let arrivalTimer = null;
        let destroyed = false;
        // The document last taken as the item's page or handed to `ctx.onAway`.
        let settled;
        // Opened from file:// the frame is another origin and contentDocument is null: the frame then keeps a
        // screen-like height, scrolls itself, and element pins fall back to their stored x, y.
        let opaque = false;
        const hostObserver = new ResizeObserver(() => fit());

        function doc() {
            return iframe.contentDocument;
        }

        function showOpaque() {
            opaque = true;
            height = screenHeight;
            iframe.setAttribute("scrolling", "auto");
            fit();
        }

        function fit() {
            const room = ctx.screen && height ? ctx.screen.clientHeight / height : 1;
            scale = Math.min(1, (host.clientWidth || width) / width, room);
            iframe.style.width = `${width}px`;
            iframe.style.height = `${height}px`;
            inner.style.transform = scale < 1 ? `scale(${scale})` : "";
            box.style.width = `${width * scale}px`;
            box.style.height = `${height * scale}px`;
            draw();
        }

        /**
         * The document's height, read synchronously at known frame heights: `100vh` follows the frame, so a frame
         * that starts at 0 collapses a full-screen layout. `scrolls` marks a document that outgrows every frame
         * fitted to it.
         */
        function documentSize(root) {
            const contentAt = (frameHeight) => {
                iframe.style.height = `${frameHeight}px`;
                return root.scrollHeight;
            };

            // 1. Taller than a screen: fit it, unless a part of it grows with the frame.
            const tall = contentAt(screenHeight);
            if (tall > screenHeight) {
                const scrolls = contentAt(tall) > tall;
                return { height: scrolls ? screenHeight : tall, scrolls };
            }

            // 2. Shorter: shrink to it, unless it was laid out against the screen's height.
            const natural = root.offsetHeight;
            const settled = contentAt(natural);
            return { height: root.offsetHeight < natural ? screenHeight : settled, scrolls: false };
        }

        function measure() {
            const current = doc();
            if (!current || !current.documentElement) {
                return;
            }
            const size = ctx.screen ? {
                height: screenHeight,
                scrolls: true,
            } : documentSize(current.documentElement);
            height = size.height;
            iframe.setAttribute("scrolling", size.scrolls ? "auto" : "no");
            fit();
        }

        function clickAnchor(event, target) {
            const current = doc();
            const rect = target.getBoundingClientRect();
            const root = current.documentElement;

            return {
                kind: "element",
                selector: cssPath(target, current),
                x: round4(event.pageX / root.scrollWidth),
                y: round4(event.pageY / root.scrollHeight),
                fx: round4(rect.width ? (event.clientX - rect.left) / rect.width : 0.5),
                fy: round4(rect.height ? (event.clientY - rect.top) / rect.height : 0.5),
            };
        }

        function onFrameClick(event) {
            const target = event.target.nodeType === Node.ELEMENT_NODE ? event.target : event.target.parentElement;
            if (!ctx.state.pinMode) {
                if (ctx.onClick) {
                    ctx.onClick(event, target, clickAnchor(event, target));
                }
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            ctx.addPin(clickAnchor(event, target));
        }

        /** A disabled control sends no click, so its press is read from the pointer; then the click is skipped. */
        function onScreenPress(event) {
            const off = Boolean(event.target.closest && event.target.closest(":disabled"));
            if (off === (event.type === "pointerup")) {
                onFrameClick(event);
            }
        }

        /** Scrolls `element` to the middle of the frame and leaves the page around the frame where it is. */
        function reveal(element) {
            const around = [];
            for (let node = iframe.parentElement; node; node = node.parentElement) {
                around.push([
                    node,
                    node.scrollTop,
                ]);
            }
            element.scrollIntoView({
                block: "center",
                behavior: "instant",
            });
            around.forEach(([node, top]) => {
                node.scrollTop = top;
            });
        }

        function inFrame(element) {
            const rect = element.getBoundingClientRect();

            return rect.bottom > 0 && rect.top < height && rect.right > 0 && rect.left < width;
        }

        function placeOutlines() {
            [...outlines.children].forEach((frame, index) => {
                const rect = outlined[index].getBoundingClientRect();
                frame.style.left = `${rect.left * scale}px`;
                frame.style.top = `${rect.top * scale}px`;
                frame.style.width = `${rect.width * scale}px`;
                frame.style.height = `${rect.height * scale}px`;
            });
        }

        /** Frames `elements` until the next call; with `flash` the frames fade by themselves. */
        function outline(elements, flash) {
            clearTimeout(outlineTimer);
            if (elements.length && !elements.some(inFrame)) {
                reveal(elements[0]);
            }
            outlined = elements;
            outlines.replaceChildren(...elements.map(() => h("span", {
                class: flash ? "rv-outline is-flash" : "rv-outline",
            })));
            placeOutlines();
            if (flash) {
                outlineTimer = setTimeout(() => outline([]), OUTLINE_MS);
            }
        }

        function isOwnPage(current) {
            return Boolean(current) && plainPath(current.location.pathname) === filePath(item);
        }

        /** Hides the frame and looks out for its next page; `load` alone would come only after the last image. */
        function awaitPage() {
            box.classList.add("is-loading");
            clearInterval(liveTimer);
            clearInterval(arrivalTimer);
            if (!destroyed) {
                arrivalTimer = setInterval(arrive, ARRIVAL_MS);
            }
        }

        /** Takes a screen's page once it is parsed, or hands on at once that the frame went to another one. */
        function arrive() {
            const current = doc();
            if (current === settled || (current && current.URL === "about:blank")) {
                return;
            }
            if (!isOwnPage(current)) {
                leave(current);
            } else if (current.readyState !== "loading") {
                take(current);
            }
        }

        /**
         * The frame has gone to another page by itself (a script, a timer). It stays hidden, before a pin or a
         * note could land on the wrong item, and `ctx.onAway` hears where it went, null for another origin.
         */
        function leave(current) {
            settled = current;
            box.classList.add("is-loading");
            clearInterval(arrivalTimer);
            ctx.onAway(current && current.location.pathname);
        }

        function applyPinMode() {
            const current = doc();
            if (current && current.documentElement) {
                current.documentElement.style.cursor = ctx.editable && ctx.state.pinMode ? "crosshair" : "";
            }
            hint.textContent = ctx.state.pinMode ? t("hintPinMode") : t("hintInteractive");
        }

        // Captured, because the scroll of a box inside the page does not bubble.
        function onFrameScroll() {
            placeOutlines();
            draw();
        }

        // Sending a form would load its answer in place of the screen.
        function onFrameSubmit(event) {
            event.preventDefault();
        }

        /** Listens to the page in the frame and shows it. Runs again at its `load`, so it adds no listener twice. */
        function take(current) {
            settled = current;
            clearInterval(arrivalTimer);
            if (docObserver) {
                docObserver.disconnect();
            }
            // The observer has to come from the frame's own realm to watch its elements.
            docObserver = new iframe.contentWindow.ResizeObserver(() => measure());
            docObserver.observe(current.documentElement);
            current.addEventListener("scroll", onFrameScroll, true);
            if (ctx.screen) {
                current.addEventListener("click", onScreenPress, true);
                current.addEventListener("pointerup", onScreenPress, true);
                current.addEventListener("submit", onFrameSubmit, true);
                iframe.contentWindow.addEventListener("pagehide", awaitPage);
            } else if (ctx.editable) {
                current.addEventListener("click", onFrameClick, true);
            }
            if (ctx.onKey) {
                // On the window, so that the page's own key handlers have had the key first.
                iframe.contentWindow.addEventListener("keydown", ctx.onKey);
            }
            applyPinMode();
            measure();
            box.classList.remove("is-loading");
            clearTimeout(lateTimer);
            lateTimer = setTimeout(measure, 1000);
            if (ctx.onLive) {
                // Again every second: a screen draws and swaps its buttons while it is used.
                clearInterval(liveTimer);
                liveTimer = setInterval(() => ctx.onLive(current), 1000);
                ctx.onLive(current);
            }
        }

        iframe.addEventListener("load", () => {
            const current = doc();
            if (ctx.screen && !isOwnPage(current)) {
                if (current !== settled) {
                    leave(current);
                }
            } else if (!current) {
                showOpaque();
            } else if (current.documentElement) {
                take(current);
            }
        });
        hostObserver.observe(host);
        if (ctx.screen) {
            hostObserver.observe(ctx.screen);
            awaitPage();
        }

        function draw() {
            const current = doc();
            const root = current ? current.documentElement : null;
            if (!root && !opaque) {
                return;
            }
            layer.replaceChildren(...ctx.pinsOf("element").map(({ pin, number, ghost }) => {
                const anchor = pin.anchor;
                const element = root ? queryAnchor(current, anchor.selector) : null;
                const rect = element ? element.getBoundingClientRect() : null;
                const found = rect && (rect.width || rect.height);
                const x = found ? rect.left + anchor.fx * rect.width : anchor.x * (root ? root.scrollWidth : width);
                const y = found
                    ? rect.top + anchor.fy * rect.height
                    : anchor.y * (root ? root.scrollHeight : height) - (root ? root.scrollTop : 0);

                return pinDot(number, `${x * scale}px`, `${y * scale}px`, ghost);
            }));
        }

        const toolbar = ctx.editable && !ctx.screen ? h("div", {
            class: "rv-toolbar",
        }, toggleButton(t("pinMode"), ctx.state.pinMode, (event) => {
            ctx.state.pinMode = !ctx.state.pinMode;
            event.currentTarget.classList.toggle("is-on", ctx.state.pinMode);
            event.currentTarget.setAttribute("aria-pressed", String(ctx.state.pinMode));
            applyPinMode();
        })) : null;
        applyPinMode();

        return {
            nodes: [
                toolbar,
                box,
                ctx.editable && !ctx.screen ? hint : null,
            ],
            draw,
            outline,
            applyPinMode,
            /** Loads the item's own page again, without an entry in the tab's history. */
            restore() {
                iframe.contentWindow.location.replace(new URL(fileUrl(item.src), location.href).href);
                awaitPage();
            },
            focus(pin) {
                const current = doc();
                const element = current && ctx.screen ? queryAnchor(current, pin.anchor.selector) : null;
                if (element) {
                    reveal(element);
                }
            },
            destroy() {
                destroyed = true;
                clearInterval(arrivalTimer);
                hostObserver.disconnect();
                if (docObserver) {
                    docObserver.disconnect();
                }
                clearTimeout(lateTimer);
                clearTimeout(outlineTimer);
                clearInterval(liveTimer);
            },
        };
    }

    function videoSurface(ctx, item) {
        const video = h("video", {
            src: fileUrl(item.src),
            controls: true,
            preload: "metadata",
            playsinline: true,
        });
        const layer = h("div", {
            class: "rv-layer",
        });
        const frame = h("div", {
            class: "rv-video",
        }, video, layer);
        const hint = h("p", {
            class: "rv-hint",
        });
        let frameTime = null;
        let armed = false;

        // mediaTime is the timestamp of the frame on screen; currentTime can run ahead of it.
        if ("requestVideoFrameCallback" in video) {
            const tick = (now, metadata) => {
                frameTime = metadata.mediaTime;
                video.requestVideoFrameCallback(tick);
            };
            video.requestVideoFrameCallback(tick);
        }
        video.addEventListener("seeking", () => {
            frameTime = null;
        });

        function moment() {
            return Math.round((frameTime ?? video.currentTime) * 1000) / 1000;
        }

        function arm(on) {
            armed = on;
            frame.classList.toggle("is-armed", on);
            hint.textContent = on ? t("hintPinMoment") : "";
        }

        layer.addEventListener("click", (event) => {
            if (!armed) {
                return;
            }
            const rect = video.getBoundingClientRect();
            arm(false);
            ctx.addPin({
                kind: "time",
                t: moment(),
                x: round4((event.clientX - rect.left) / rect.width),
                y: round4((event.clientY - rect.top) / rect.height),
            });
        });

        function draw() {
            const now = video.currentTime;
            layer.replaceChildren(...ctx.pinsOf("time")
                .filter(({ pin }) => (
                    typeof pin.anchor.x === "number" && Math.abs(pin.anchor.t - now) <= VIDEO_PIN_WINDOW
                ))
                .map(({ pin, number, ghost }) => pinDot(
                    number,
                    `${pin.anchor.x * 100}%`,
                    `${pin.anchor.y * 100}%`,
                    ghost,
                )));
        }

        video.addEventListener("timeupdate", draw);
        video.addEventListener("seeked", draw);
        video.addEventListener("loadedmetadata", draw);

        const toolbar = ctx.editable ? h("div", {
            class: "rv-toolbar",
        }, [
            h("button", {
                type: "button",
                class: "rv-button",
                onclick: () => {
                    video.pause();
                    arm(true);
                },
            }, t("pinMoment")),
            noteMomentButton(ctx, video, moment),
        ]) : null;

        return {
            nodes: [
                frame,
                toolbar,
                ctx.editable ? hint : null,
            ],
            draw,
            focus: (pin) => seekTo(video, pin),
            destroy() {
                video.pause();
            },
        };
    }

    /** Adds a `time` pin without a position at the media's current moment. */
    function noteMomentButton(ctx, media, moment) {
        return h("button", {
            type: "button",
            class: "rv-button",
            onclick: () => {
                media.pause();
                ctx.addPin({
                    kind: "time",
                    t: moment(),
                });
            },
        }, t("noteMoment"));
    }

    function seekTo(media, pin) {
        if (pin.anchor.kind !== "time") {
            return;
        }
        media.pause();
        media.currentTime = pin.anchor.t;
    }

    function audioSurface(ctx, item) {
        const audio = h("audio", {
            src: fileUrl(item.src),
            controls: true,
            preload: "metadata",
        });
        const moment = () => Math.round(audio.currentTime * 1000) / 1000;

        return {
            nodes: [
                h("div", {
                    class: "rv-audio",
                }, audio),
                ctx.editable ? h("div", {
                    class: "rv-toolbar",
                }, noteMomentButton(ctx, audio, moment)) : null,
            ],
            draw() {},
            focus: (pin) => seekTo(audio, pin),
            destroy() {
                audio.pause();
            },
        };
    }

    /** The PDF in the browser's own viewer; a page pin is the only anchor a foreign viewer allows. */
    function pdfSurface(ctx, item) {
        const frame = h("iframe", {
            class: "rv-pdf",
            src: fileUrl(item.src),
            title: item.name,
        });
        const last = Number.isInteger(item.pages) ? item.pages : Infinity;
        const page = h("input", {
            "type": "number",
            "class": "rv-page-input",
            "min": "1",
            "max": Number.isFinite(last) ? String(last) : null,
            "step": "1",
            "value": "1",
            "aria-label": t("pageNumber"),
        });
        const toolbar = ctx.editable ? h("div", {
            class: "rv-toolbar",
        }, h("label", {
            class: "rv-check",
        }, t("pageNumber"), page), h("button", {
            type: "button",
            class: "rv-button",
            onclick: () => {
                // A page past the end lands on the last page, and the field shows where it landed.
                page.value = String(Math.min(last, Math.max(1, Math.floor(Number(page.value) || 1))));
                ctx.addPin({
                    kind: "page",
                    page: Number(page.value),
                });
            },
        }, t("noteOnPage"))) : null;

        return {
            nodes: [
                toolbar,
                frame,
            ],
            draw() {},
            focus(pin) {
                if (pin.anchor.kind === "page") {
                    frame.src = `${fileUrl(item.src)}#page=${pin.anchor.page}`;
                }
            },
            destroy() {},
        };
    }

    function renderPlainText(source) {
        const lines = source.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");

        return lines.map((line) => `<span class="rv-line">${esc(line)}\n</span>`).join("");
    }

    /**
     * A fetched text artifact rendered by `toHtml(source)` with `quote` pins: a selection becomes a pin through a
     * floating button, and stored pins are re-found in the text and marked. Markdown and plain text share it.
     */
    function quoteSurface(ctx, item, toHtml, plain) {
        const article = h("article", {
            class: plain ? "rv-doc rv-text" : "rv-doc",
            text: t("loading"),
        });
        const addButton = h("button", {
            type: "button",
            class: "rv-float",
            hidden: true,
            onmousedown: (event) => event.preventDefault(),
            onclick: () => addSelection(),
        }, t("addNote"));
        const wrap = h("div", {
            class: plain ? "rv-doc-wrap rv-doc-wrap--wide" : "rv-doc-wrap",
        }, article, addButton);
        let html = null;
        let text = "";

        readText(item).then((source) => {
            html = toHtml(source);
            draw();
        }, (error) => {
            article.textContent = t("fileFailed", {
                path: item.src,
                error: error.message,
            });
        });

        function selectionRange() {
            const selection = document.getSelection();
            if (!selection || selection.isCollapsed || !selection.rangeCount) {
                return null;
            }
            const range = selection.getRangeAt(0);

            return article.contains(range.commonAncestorContainer) && range.toString().trim() ? range : null;
        }

        function placeButton() {
            const range = html === null ? null : selectionRange();
            if (!range) {
                addButton.hidden = true;
                return;
            }
            const rect = range.getBoundingClientRect();
            const origin = wrap.getBoundingClientRect();
            addButton.style.left = `${Math.max(0, rect.left - origin.left + rect.width / 2)}px`;
            addButton.style.top = `${rect.bottom - origin.top + 8}px`;
            addButton.hidden = false;
        }

        function addSelection() {
            const range = selectionRange();
            if (!range) {
                return;
            }
            const before = document.createRange();
            before.selectNodeContents(article);
            before.setEnd(range.startContainer, range.startOffset);
            const start = before.toString().length;
            const exact = range.toString();
            document.getSelection().removeAllRanges();
            addButton.hidden = true;
            ctx.addPin({
                kind: "quote",
                exact,
                prefix: text.slice(Math.max(0, start - QUOTE_CONTEXT), start),
                suffix: text.slice(start + exact.length, start + exact.length + QUOTE_CONTEXT),
                start,
            });
        }

        if (ctx.editable) {
            document.addEventListener("selectionchange", placeButton);
        }

        function draw() {
            if (html === null) {
                return;
            }
            article.innerHTML = html;
            text = article.textContent;
            const missing = [];
            for (const { pin, number, ghost, index } of ctx.pinsOf("quote")) {
                const start = locateQuote(text, pin.anchor);
                if (start === -1) {
                    if (!ghost) {
                        missing.push(index);
                    }
                    continue;
                }
                markRange(article, start, start + pin.anchor.exact.length, number, ghost);
            }
            ctx.reportMissing(missing);
        }

        return {
            nodes: [
                ctx.editable ? h("p", {
                    class: "rv-hint",
                    text: t("hintMarkdown"),
                }) : null,
                wrap,
            ],
            draw,
            focus(pin, number) {
                const mark = article.querySelector(`mark.rv-mark--end[data-n="${number}"]:not(.rv-mark--ghost)`);
                if (mark) {
                    mark.scrollIntoView({
                        block: "center",
                        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
                    });
                }
            },
            destroy() {
                document.removeEventListener("selectionchange", placeButton);
            },
        };
    }

    /** A decision option as the entity a viewer or a thumbnail shows; without a width it takes the decision's. */
    function optionEntity(decision, option) {
        return {
            kind: option.kind,
            src: option.src,
            still: option.still,
            width: option.width || decision.width,
            name: option.label,
            updated: decision.updated,
        };
    }

    /** A link over an option's preview that opens its file full size in a new tab, served or exported alike. */
    function fullSizeLink(entity) {
        return h("a", {
            "class": "rv-option-open",
            "href": fileUrl(entity.src),
            "target": "_blank",
            "rel": "noopener",
            "title": t("openLarge", {
                name: entity.name,
            }),
            "aria-label": t("openLarge", {
                name: entity.name,
            }),
        });
    }

    /**
     * Mounts the artifact viewer for `item` into `host`.
     *
     * Options: `editable` turns clicks into pins through `onAddPin(anchor)`; `onMissing(indexes)` hears which
     * of the current pins a markdown text no longer contains. The returned controller redraws with
     * `setPins(pins, ghosts)`, where ghosts are earlier pins drawn muted and never edited.
     *
     * A demo passes `screen`, the element a live html frame has to fit into as one device screen, and starts
     * outside pin mode. It hears `onLive(doc)` when the page is up and every second after, `onClick(event, target,
     * anchor)` for a click that does not pin, `onKey(event)` for keys pressed inside the frame, which never reach
     * the page around it, and `onAway(pathname)` when the frame left the item's page by itself; `restore()`
     * brings the page back.
     */
    function createViewer(host, item, options) {
        const state = {
            mode: "live",
            pinMode: !options.screen || Boolean(options.pinMode),
        };
        let pins = [];
        let ghosts = [];
        let surface = null;
        const ctx = {
            editable: Boolean(options.editable),
            screen: options.screen || null,
            onLive: options.onLive,
            onClick: options.onClick,
            onKey: options.onKey,
            onAway: options.onAway,
            state,
            addPin: (anchor) => options.onAddPin(anchor),
            reportMissing: (indexes) => options.onMissing && options.onMissing(indexes),
            pinsOf(kind) {
                const own = pins.map((pin, index) => ({
                    pin,
                    index,
                    number: index + 1,
                    ghost: false,
                }));
                const old = ghosts.map((pin, index) => ({
                    pin,
                    index,
                    number: index + 1,
                    ghost: true,
                }));

                return [
                    ...old,
                    ...own,
                ].filter((entry) => entry.pin.anchor.kind === kind);
            },
        };

        function mount() {
            if (surface) {
                surface.destroy();
            }
            const stage = h("div", {
                class: "rv-viewer-stage",
            });
            const modes = item.kind === "html" && item.still && !ctx.screen ? h("div", {
                class: "rv-toolbar",
            }, [
                toggleButton(t("live"), state.mode === "live", () => switchMode("live")),
                toggleButton(t("still"), state.mode === "still", () => switchMode("still")),
            ]) : null;
            host.replaceChildren(h("div", {
                class: `rv-viewer rv-viewer--${item.src ? item.kind : "spec"}`,
            }, modes, stage));
            if (!item.src) {
                // A spec: the `body` rendered as markdown, quote pins anchored on it exactly as on a file.
                surface = quoteSurface(ctx, item, (source) => renderMarkdown(source, ""), false);
            } else if (item.kind === "image") {
                surface = pointSurface(ctx, item.src, item.name);
            } else if (item.kind === "html") {
                surface = state.mode === "still"
                    ? pointSurface(ctx, item.still, item.name)
                    : liveSurface(ctx, item, stage);
            } else if (item.kind === "video") {
                surface = videoSurface(ctx, item);
            } else if (item.kind === "audio") {
                surface = audioSurface(ctx, item);
            } else if (item.kind === "pdf") {
                surface = pdfSurface(ctx, item);
            } else if (item.kind === "text") {
                surface = quoteSurface(ctx, item, renderPlainText, true);
            } else {
                surface = quoteSurface(ctx, item, (source) => renderMarkdown(source, item.src), false);
            }
            stage.append(...surface.nodes.filter(Boolean));
            surface.draw();
        }

        function switchMode(mode) {
            if (state.mode !== mode) {
                state.mode = mode;
                mount();
            }
        }

        mount();

        return {
            setPins(nextPins, nextGhosts) {
                pins = nextPins;
                ghosts = nextGhosts || [];
                surface.draw();
            },
            focusPin(index) {
                const pin = pins[index];
                if (!pin) {
                    return;
                }
                const wantsStill = pin.anchor.kind === "point";
                if (item.kind === "html" && item.still && !ctx.screen && wantsStill !== (state.mode === "still")) {
                    switchMode(wantsStill ? "still" : "live");
                }
                surface.focus(pin, index + 1);
            },
            /** Turns clicks in a live frame into pins or back; the other kinds pin as they always do. */
            setPinMode(on) {
                state.pinMode = on;
                if (surface.applyPinMode) {
                    surface.applyPinMode();
                }
            },
            outline(elements, flash) {
                if (surface.outline) {
                    surface.outline(elements, Boolean(flash));
                }
            },
            restore() {
                surface.restore();
            },
            destroy() {
                surface.destroy();
            },
        };
    }

    return {
        VERDICTS,
        addStrings,
        setLang,
        t,
        esc,
        h,
        staticData: STATIC,
        fileUrl,
        plainPath,
        filePath,
        queryAll,
        readText,
        postJson,
        watchHub,
        formatDate,
        formatClock,
        formatTime,
        statusChip,
        verdictChip,
        orderedItems,
        groupName,
        latestRevisePins,
        pinLabel,
        notesList,
        versionEntity,
        versionsList,
        versionBar,
        specBox,
        renderMarkdown,
        optionEntity,
        fullSizeLink,
        createViewer,
    };
})();
