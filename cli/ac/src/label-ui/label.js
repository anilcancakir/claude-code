// The labelling page. A classic script loaded after common.js; all state lives in `state` and the URL hash.
(() => {
    const UI = ReviewUI;
    const { t, h } = UI;

    UI.addStrings({
        en: {
            "lb.page": "{title} · labelling",
            "lb.tasksTitle": "Labelling tasks",
            "lb.taskProgress": "{settled} of {items} settled",
            "lb.taskQueue": "{n} waiting for you",
            "lb.taskSample": "Blind sample: {answered} of {total} answered",
            "lb.taskNoSample": "No blind sample yet",
            "lb.taskRun": "Run {run}",
            "lb.taskNoRun": "No active run",
            "lb.allTasks": "All tasks",
            "lb.settled": "{settled} / {items} settled",
            "lb.filters": "Item lists",
            "lb.filter.queue": "Queue",
            "lb.filter.auto": "Auto-accepted",
            "lb.filter.done": "Answered",
            "lb.filter.differs": "Model differed",
            "lb.filter.discarded": "Discarded",
            "lb.finish": "Finish",
            "lb.finishTitle": "Tell the agent you are done for now",
            "lb.finished": "The agent was told you are done",
            "lb.help": "Keys",
            "lb.position": "Item {n} of {total} · {id}",
            "lb.positionOutside": "Not in this list · {id}",
            "lb.guide": "Guide",
            "lb.blindTitle": "Blind sample",
            "lb.blind": "The model's answer is hidden on purpose: this item measures the model. Answer every field.",
            "lb.discardedBanner": "This item is discarded: it stays out of the dataset.",
            "lb.yes": "Yes",
            "lb.no": "No",
            "lb.unsure": "Unsure",
            "lb.none": "None of them",
            "lb.nothing": "Nothing here",
            "lb.doubt": "Check this",
            "lb.confidence": "model's confidence {percent}",
            "lb.modelUnsure": "the model was unsure",
            "lb.fromModel": "✓ from the model",
            "lb.noSuggestion": "No suggestion",
            "lb.yours": "Your answer",
            "lb.range": "{min} to {max}",
            "lb.min": "at least {min}",
            "lb.max": "at most {max}",
            "lb.badNumber": "Not a number",
            "lb.outOfRange": "Out of range",
            "lb.shape": "{label} {n}",
            "lb.suggestion": "suggestion",
            "lb.deleteShape": "Delete {label} {n}",
            "lb.drawHint.box": "Drag on {picture} to draw a box.",
            "lb.drawHint.line": "Click points on {picture}. Enter or double click ends.",
            "lb.drawHint.polygon": "Click points on {picture}. The first point, Enter or double click closes.",
            "lb.tooFew.line": "A line needs at least 2 points",
            "lb.tooFew.polygon": "A polygon needs at least 3 points",
            "lb.thePicture": "the picture",
            "lb.save": "Save and next",
            "lb.nextOnly": "Next item",
            "lb.discard": "Discard",
            "lb.restore": "Restore",
            "lb.note": "Note",
            "lb.notePlaceholder": "Why discard it? (optional)",
            "lb.missing": "Answer these before saving: {fields}",
            "lb.invalid": "Check the number in: {fields}",
            "lb.discardedToast": "Item {id} discarded",
            "lb.restoredToast": "Item {id} restored",
            "lb.undo": "Undo",
            "lb.conflict": "Not saved: the item changed in the meantime and was reloaded. Answer it again.",
            "lb.elsewhereAlert": "Not saved: {fields} was answered elsewhere in the meantime. Your entry is kept: "
                + "Enter saves it over the stored answer, undo (⌘/Ctrl + Z) takes the stored one.",
            "lb.elsewhere": "Answered elsewhere",
            "lb.storedNow": "stored now: {value}",
            "lb.tooEarly": "Ignored: that key or click came before the item was ready. Look at it, then answer or "
                + "press Enter.",
            "lb.keysIgnored": "You typed before the item was there, so everything up to Enter is ignored. Press Esc, "
                + "then answer.",
            "lb.withheldTitle": "Not shown yet",
            "lb.withheld": "Items of the blind sample still wait for your answer. Seeing where the model differed "
                + "before they are done would influence them.",
            "lb.offline": "Cannot reach the label server. Retrying. What you entered is kept.",
            "lb.failed": "Could not load: {error}",
            "lb.queueDone": "The queue is done",
            "lb.queueDoneNumbers": "{settled} of {items} items settled, {answered} answered by you, "
                + "{discarded} discarded.",
            "lb.queueDoneSample": "Blind sample: {answered} of {total} answered.",
            "lb.queueDoneNext": "Press Finish to tell the agent. It then checks the model against your blind "
                + "answers and exports the dataset.",
            "lb.listEmpty": "Nothing in this list",
            "lb.listEnd": "End of the list",
            "lb.backToQueue": "Back to the queue",
            "lb.continue": "Continue labelling ({n})",
            "lb.compareYou": "Your blind answer",
            "lb.compareModel": "Model",
            "lb.legendYou": "Your blind answer (solid)",
            "lb.legendModel": "Model (dashed)",
            "lb.correct": "Correct my answer",
            "lb.compare": "Compare again",
            "lb.enlarge": "Enlarge",
            "lb.shrink": "Show all",
            "lb.pictureFailed": "Could not load {picture}",
            "lb.helpTitle": "Keys and mouse",
            "lb.key.save": "Save and go on (ends a drawing first)",
            "lb.key.move": "Previous or next item without saving",
            "lb.key.fields": "Move between fields",
            "lb.key.tab": "Next button or input; Space or Enter presses the button",
            "lb.key.option": "Pick an option of the field (Yes 1, No 2; a single answer goes on to the next field; a shape label draws it, or relabels the selected shape)",
            "lb.key.unsure": "Unsure",
            "lb.key.none": "Nothing here, or none of them",
            "lb.key.tool": "Draw a box, a line, a polygon",
            "lb.key.remove": "Remove the selected point or shape",
            "lb.key.alt": "Remove a point",
            "lb.key.undo": "Undo, with Shift redo",
            "lb.key.enlarge": "Enlarge the picture and back",
            "lb.key.zoom": "Zoom in, out, fit",
            "lb.key.pan": "Pan the picture (also plain drag without a drawing tool)",
            "lb.key.discard": "Discard the item",
            "lb.key.escape": "Cancel drawing, tool, selection, enlarged view",
            "lb.key.help": "This list",
            "lb.wheel": "Wheel",
            "lb.drag": "drag",
            "lb.click": "click",
            "lb.middle": "Middle button",
        },
        tr: {
            "lb.page": "{title} · etiketleme",
            "lb.tasksTitle": "Etiketleme görevleri",
            "lb.taskProgress": "{items} öğeden {settled} tanesi tamam",
            "lb.taskQueue": "{n} öğe seni bekliyor",
            "lb.taskSample": "Kör örneklem: {total} öğeden {answered} tanesi yanıtlandı",
            "lb.taskNoSample": "Henüz kör örneklem yok",
            "lb.taskRun": "Koşu: {run}",
            "lb.taskNoRun": "Etkin koşu yok",
            "lb.allTasks": "Tüm görevler",
            "lb.settled": "{settled} / {items} tamam",
            "lb.filters": "Öğe listeleri",
            "lb.filter.queue": "Sırada",
            "lb.filter.auto": "Otomatik kabul",
            "lb.filter.done": "Yanıtlanan",
            "lb.filter.differs": "Model farklı",
            "lb.filter.discarded": "Atılan",
            "lb.finish": "Bitir",
            "lb.finishTitle": "Şimdilik bitirdiğini ajana bildir",
            "lb.finished": "Bitirdiğin ajana bildirildi",
            "lb.help": "Tuşlar",
            "lb.position": "Öğe {n} / {total} · {id}",
            "lb.positionOutside": "Bu listede değil · {id}",
            "lb.guide": "Kılavuz",
            "lb.blindTitle": "Kör örneklem",
            "lb.blind": "Modelin yanıtı bilerek gizlendi: bu öğe modeli ölçüyor. Her alanı yanıtla.",
            "lb.discardedBanner": "Bu öğe atıldı: veri kümesine girmiyor.",
            "lb.yes": "Evet",
            "lb.no": "Hayır",
            "lb.unsure": "Emin değilim",
            "lb.none": "Hiçbiri",
            "lb.nothing": "Burada yok",
            "lb.doubt": "Kontrol et",
            "lb.confidence": "modelin güveni {percent}",
            "lb.modelUnsure": "model emin değildi",
            "lb.fromModel": "✓ modelden",
            "lb.noSuggestion": "Öneri yok",
            "lb.yours": "Senin yanıtın",
            "lb.range": "{min} ile {max} arası",
            "lb.min": "en az {min}",
            "lb.max": "en çok {max}",
            "lb.badNumber": "Bu bir sayı değil",
            "lb.outOfRange": "Aralığın dışında",
            "lb.shape": "{label} {n}",
            "lb.suggestion": "öneri",
            "lb.deleteShape": "Sil: {label} {n}",
            "lb.drawHint.box": "Kutu çizmek için {picture} üzerinde sürükle.",
            "lb.drawHint.line": "{picture} üzerinde noktalara tıkla. Enter ya da çift tıklama bitirir.",
            "lb.drawHint.polygon": "{picture} üzerinde noktalara tıkla. İlk nokta, Enter ya da çift tıklama "
                + "çokgeni kapatır.",
            "lb.tooFew.line": "Çizgi için en az 2 nokta gerekir",
            "lb.tooFew.polygon": "Çokgen için en az 3 nokta gerekir",
            "lb.thePicture": "görsel",
            "lb.save": "Kaydet ve ilerle",
            "lb.nextOnly": "Sonraki öğe",
            "lb.discard": "Öğeyi at",
            "lb.restore": "Geri getir",
            "lb.note": "Not",
            "lb.notePlaceholder": "Neden atılıyor? (isteğe bağlı)",
            "lb.missing": "Kaydetmeden önce şunları yanıtla: {fields}",
            "lb.invalid": "Şu alandaki sayıyı kontrol et: {fields}",
            "lb.discardedToast": "{id} atıldı",
            "lb.restoredToast": "{id} geri getirildi",
            "lb.undo": "Geri al",
            "lb.conflict": "Kaydedilmedi: öğe bu arada değişti, güncel hali yüklendi. Yeniden yanıtla.",
            "lb.elsewhereAlert": "Kaydedilmedi: {fields} bu arada başka yerde yanıtlandı. Girdiğin duruyor: Enter "
                + "kayıtlı yanıtın yerine seninkini yazar, geri al (⌘/Ctrl + Z) kayıtlı yanıtı getirir.",
            "lb.elsewhere": "Başka yerde yanıtlandı",
            "lb.storedNow": "şu an kayıtlı: {value}",
            "lb.tooEarly": "Yok sayıldı: tuş ya da tıklama öğe hazır olmadan geldi. Öğeye bak, sonra yanıtla ya da "
                + "Enter'a bas.",
            "lb.keysIgnored": "Öğe gelmeden yazdın, bu yüzden Enter'a kadar her şey yok sayılıyor. Esc'e bas, sonra "
                + "yanıtla.",
            "lb.withheldTitle": "Henüz gösterilmiyor",
            "lb.withheld": "Kör örneklemde yanıtını bekleyen öğeler var. Onlar bitmeden modelin nerede farklı "
                + "olduğunu görmek yanıtlarını etkiler.",
            "lb.offline": "Etiket sunucusuna ulaşılamıyor. Yeniden deneniyor. Girdiklerin duruyor.",
            "lb.failed": "Yüklenemedi: {error}",
            "lb.queueDone": "Sıradaki işler bitti",
            "lb.queueDoneNumbers": "{items} öğeden {settled} tanesi tamam, {answered} tanesini sen yanıtladın, "
                + "{discarded} tanesi atıldı.",
            "lb.queueDoneSample": "Kör örneklem: {total} öğeden {answered} tanesi yanıtlandı.",
            "lb.queueDoneNext": "Ajana haber vermek için Bitir düğmesine bas. Ajan bundan sonra modeli kör "
                + "yanıtlarınla karşılaştırır ve veri kümesini dışa aktarır.",
            "lb.listEmpty": "Bu liste boş",
            "lb.listEnd": "Listenin sonu",
            "lb.backToQueue": "Sıraya dön",
            "lb.continue": "Etiketlemeye devam et ({n})",
            "lb.compareYou": "Kör yanıtın",
            "lb.compareModel": "Model",
            "lb.legendYou": "Kör yanıtın (düz çizgi)",
            "lb.legendModel": "Model (kesik çizgi)",
            "lb.correct": "Yanıtımı düzelt",
            "lb.compare": "Yeniden karşılaştır",
            "lb.enlarge": "Büyüt",
            "lb.shrink": "Tümünü göster",
            "lb.pictureFailed": "{picture} yüklenemedi",
            "lb.helpTitle": "Tuşlar ve fare",
            "lb.key.save": "Kaydet ve ilerle (çizim açıksa önce onu bitirir)",
            "lb.key.move": "Kaydetmeden önceki ya da sonraki öğe",
            "lb.key.fields": "Alanlar arasında gez",
            "lb.key.tab": "Sonraki düğme ya da kutu; Boşluk ya da Enter düğmeye basar",
            "lb.key.option": "Alandan seçenek seç (Evet 1, Hayır 2; tek yanıtlı alan sonraki alana geçer; şekil etiketi çizimi açar ya da seçili şeklin etiketini değiştirir)",
            "lb.key.unsure": "Emin değilim",
            "lb.key.none": "Burada yok ya da hiçbiri",
            "lb.key.tool": "Kutu, çizgi, çokgen çiz",
            "lb.key.remove": "Seçili noktayı ya da şekli sil",
            "lb.key.alt": "Noktayı sil",
            "lb.key.undo": "Geri al, Shift ile yinele",
            "lb.key.enlarge": "Görseli büyüt ve geri dön",
            "lb.key.zoom": "Yakınlaştır, uzaklaştır, sığdır",
            "lb.key.pan": "Görseli kaydır (çizim aracı yokken düz sürükleme de olur)",
            "lb.key.discard": "Öğeyi at",
            "lb.key.escape": "Çizimi, aracı, seçimi, büyütmeyi bırak",
            "lb.key.help": "Bu liste",
            "lb.wheel": "Tekerlek",
            "lb.drag": "sürükle",
            "lb.click": "tıkla",
            "lb.middle": "Orta tuş",
        },
    });

    const SVG = "http://www.w3.org/2000/svg";
    const FILTERS = [
        "queue",
        "auto",
        "done",
        "differs",
        "discarded",
    ];
    const SHAPE_KEYS = {
        b: "box",
        l: "line",
        p: "polygon",
    };
    // Readable on dark surfaces and on photographs; chosen by the option's place, and the name is written too.
    const PALETTE = [
        "#4da3ff",
        "#ff9f43",
        "#5fd068",
        "#ff6b9d",
        "#ffd93d",
        "#b388ff",
        "#4dd0e1",
        "#ff6b6b",
    ];
    const COMPARE = {
        blind: "#4da3ff",
        model: "#ff9f43",
    };
    // Corner and edge handles of a box as fractions of its width and height.
    const HANDLES = [
        [0, 0, "nwse-resize"],
        [0.5, 0, "ns-resize"],
        [1, 0, "nesw-resize"],
        [1, 0.5, "ew-resize"],
        [1, 1, "nwse-resize"],
        [0.5, 1, "ns-resize"],
        [0, 1, "nesw-resize"],
        [0, 0.5, "ew-resize"],
    ];
    const POLL_MS = 3000;
    const HANDLE_REACH = 8;
    const EDGE_REACH = 6;
    const DRAG_THRESHOLD = 3;
    const MIN_BOX = 3;
    const DOUBLE_CLICK_MS = 400;
    const MAX_SCALE = 16;
    /** The padding and gaps of the stage and the height of a caption, as label.css sets them. */
    const STAGE_GAP = 8;
    const CAPTION_HEIGHT = 34;
    const CRISP_SCALE = 3;
    const PRELOAD_AHEAD = 2;
    const IMAGE_CACHE = 12;
    const TOAST_MS = 8000;
    /** Nobody judges a picture this fast, so an Enter that comes sooner without any input is a double press. */
    const HOLD_MS = 300;
    /** Keys closer together than this belong to one burst; at a normal pace a new item starts after a longer gap. */
    const BURST_MS = 400;
    /** The keys that put something into a field, on whichever field type. */
    const ANSWER_KEY = /^([0-9unblp.,-]|Delete|Backspace)$/;
    const GUIDE_KEY = "ac.label.guideClosed";

    const main = document.getElementById("main");
    const state = {
        tasks: null,
        summary: null,
        view: "boot",
        filter: "queue",
        list: [],
        index: -1,
        item: null,
        work: null,
        memory: new Map(),
        images: new Map(),
        pictures: [],
        nodes: {},
        field: 0,
        tool: null,
        drawing: null,
        selected: null,
        drag: null,
        lastClick: null,
        enlarged: null,
        hover: null,
        space: false,
        correcting: new Set(),
        missing: new Set(),
        withheld: false,
        busy: false,
        /** From leaving one screen until the next is built: what is on screen no longer counts. */
        loading: true,
        /** When the shown item was built, and when it was painted with all its pictures. */
        mountedAt: Infinity,
        readyAt: Infinity,
        /** Whether the user entered anything since the item appeared. */
        touched: false,
        /** The last ignored key: `at` its time, `owed` whether the Enter that belongs to it is still to come. */
        skip: null,
        request: 0,
        stalled: false,
        hash: "",
    };
    let pollTimer = null;
    let toastTimer = null;
    let toastTask = null;

    // ---- Server ----------------------------------------------------------------------------------------

    class ApiError extends Error {
        constructor(status, message) {
            super(message);
            this.status = status;
        }
    }

    /** GET without a body, else a JSON POST. Status 0 means the server did not answer at all. */
    async function api(path, body) {
        let response;
        try {
            response = await fetch(path, body === undefined ? {
                cache: "no-store",
            } : {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                },
                body: JSON.stringify(body),
            });
        } catch (error) {
            setOffline(true);
            throw new ApiError(0, error.message);
        }
        setOffline(false);
        const data = await response.json();
        if (!response.ok) {
            throw new ApiError(response.status, data.error || `HTTP ${response.status}`);
        }

        return data;
    }

    function setOffline(offline) {
        const banner = document.getElementById("offline");
        banner.textContent = offline ? t("lb.offline") : "";
        banner.hidden = !offline;
    }

    /**
     * Runs `work` and shows a refusal in the status line; anything that is not an ApiError is a bug and
     * propagates. An unreachable server is left to the banner, so the poll never overwrites "Not saved".
     */
    async function reporting(work, key = "lb.failed") {
        try {
            await work();

            return true;
        } catch (error) {
            if (!(error instanceof ApiError)) {
                throw error;
            }
            if (error.status !== 0) {
                setStatus(t(key, {
                    error: error.message,
                }), true);
            }

            return false;
        }
    }

    function taskId() {
        return state.summary.task.id;
    }

    function itemPath(id) {
        return `/api/item?${new URLSearchParams({
            task: taskId(),
            id,
        })}`;
    }

    function queuePath(filter) {
        return `/api/queue?${new URLSearchParams({
            task: taskId(),
            filter,
        })}`;
    }

    // ---- Values ----------------------------------------------------------------------------------------

    function isShapeField(field) {
        return field.type === "box" || field.type === "line" || field.type === "polygon";
    }

    function isShapeList(value) {
        return Array.isArray(value) && value.length > 0 && typeof value[0] === "object";
    }

    /** A shape as the server takes it from a human: no confidence, no page-only flags. */
    function wireShape({ label, box, points }) {
        return box ? {
            label,
            box,
        } : {
            label,
            points,
        };
    }

    function wireValue(value) {
        return isShapeList(value) ? value.map(wireShape) : value;
    }

    function canonical(value) {
        if (value === undefined) {
            return "undefined";
        }
        if (Array.isArray(value) && !isShapeList(value)) {
            return JSON.stringify([...value].sort());
        }

        return JSON.stringify(wireValue(value));
    }

    /** What the page preselects for one field; a blind or unlabelled field has nothing. */
    function initialValue(view) {
        if (view.status === "blind" || view.status === "unlabelled") {
            return undefined;
        }
        if (!isShapeList(view.value)) {
            return structuredClone(view.value);
        }

        return view.value.map((shape) => ({
            ...structuredClone(wireShape(shape)),
            suggested: view.status !== "human",
        }));
    }

    function valueText(field, value) {
        if (value === null) {
            return t("lb.unsure");
        }
        if (field.type === "boolean") {
            return value ? t("lb.yes") : t("lb.no");
        }
        if (field.type === "number") {
            return `${numberText(value)}${field.unit ? ` ${field.unit}` : ""}`;
        }
        if (field.type === "choice") {
            return value;
        }
        if (field.type === "multi") {
            return value.length ? value.join(", ") : t("lb.none");
        }

        return value.length ? value.map((shape) => shape.label).join(", ") : t("lb.nothing");
    }

    function numberText(value) {
        const text = String(value);

        return document.documentElement.lang === "tr" ? text.replace(".", ",") : text;
    }

    /** The draft value of typed number text, with the reason it cannot be saved when there is one. */
    function parseNumber(field, text) {
        if (text.trim() === "") {
            return {
                value: undefined,
            };
        }
        const value = Number(text.trim().replace(",", "."));
        if (!Number.isFinite(value)) {
            return {
                value: undefined,
                problem: t("lb.badNumber"),
            };
        }
        const outside = value < (field.min ?? -Infinity) || value > (field.max ?? Infinity);

        return outside ? {
            value: undefined,
            problem: t("lb.outOfRange"),
        } : {
            value,
        };
    }

    function percent(share) {
        return new Intl.NumberFormat(document.documentElement.lang, {
            style: "percent",
            maximumFractionDigits: 0,
        }).format(share);
    }

    // ---- The draft of the shown item -------------------------------------------------------------------

    /**
     * The working copy of an item: what was preselected, what the user has now, and its undo history. It is
     * remembered while the page is open and dropped once the stored item no longer matches what it was made from.
     */
    function workFor(item) {
        const key = `${taskId()}/${item.id}`;
        const fresh = freshWork(item);
        const kept = state.memory.get(key);
        if (kept && kept.base === fresh.base) {
            return kept;
        }
        state.memory.set(key, fresh);

        return fresh;
    }

    function freshWork(item) {
        const fields = state.summary.task.fields;
        const initial = Object.fromEntries(fields.map((field) => [field.id, initialValue(item.fields[field.id])]));
        const base = JSON.stringify([
            item.blind,
            fields.map((field) => [item.fields[field.id].status, canonical(initial[field.id])]),
        ]);
        const work = {
            base,
            initial,
            draft: structuredClone(initial),
            texts: {},
            history: [],
            cursor: 0,
            /** The fields whose stored answer changed elsewhere while this draft was made. */
            elsewhere: [],
        };
        work.history.push(snapshot(work));

        return work;
    }

    /**
     * Carries the draft of the shown item over to `item`, its newer stored state: what the user entered or tried
     * to save (`values`) stays, the rest follows the store, and one undo step leads to the stored answers.
     */
    function rebaseWork(item, values) {
        const old = state.work;
        const work = freshWork(item);
        for (const { id } of state.summary.task.fields) {
            if (Object.hasOwn(values, id) || canonical(old.draft[id]) !== canonical(old.initial[id])) {
                work.draft[id] = structuredClone(old.draft[id]);
                if (old.texts[id] !== undefined) {
                    work.texts[id] = old.texts[id];
                }
            }
            if (item.fields[id].seq !== state.item.fields[id].seq) {
                work.elsewhere.push(id);
            }
        }
        work.history.push(snapshot(work));
        work.cursor = 1;
        state.memory.set(`${taskId()}/${item.id}`, work);

        return work;
    }

    function forget(id) {
        state.memory.delete(`${taskId()}/${id}`);
    }

    function snapshot(work) {
        return structuredClone({
            draft: work.draft,
            texts: work.texts,
        });
    }

    function sameDraft(a, b) {
        return state.summary.task.fields.every((field) => canonical(a.draft[field.id]) === canonical(b.draft[field.id]));
    }

    /** Makes the current draft an undo step, unless nothing the user can see changed. */
    function commit() {
        const work = state.work;
        const next = snapshot(work);
        state.touched = true;
        if (sameDraft(work.history[work.cursor], next)) {
            work.history[work.cursor] = next;

            return;
        }
        work.history.length = work.cursor + 1;
        work.history.push(next);
        work.cursor += 1;
    }

    function stepHistory(delta) {
        const work = state.work;
        const next = work.cursor + delta;
        if (next < 0 || next >= work.history.length) {
            return;
        }
        work.cursor = next;
        Object.assign(work, structuredClone(work.history[next]));
        state.selected = null;
        state.drawing = null;
        state.missing.clear();
        renderPanel();
        drawAll();
    }

    /** The values Enter would send, and the fields that stop it. */
    function pendingAnswer() {
        const values = {};
        const missing = [];
        const invalid = [];
        for (const field of state.summary.task.fields) {
            const view = state.item.fields[field.id];
            const value = state.work.draft[field.id];
            if (value === undefined) {
                const text = state.work.texts[field.id] ?? "";
                (text.trim() === "" ? missing : invalid).push(field);
                continue;
            }
            const open = view.status === "uncertain" || view.status === "unlabelled";
            if (state.item.blind || open || canonical(value) !== canonical(state.work.initial[field.id])) {
                values[field.id] = wireValue(value);
            }
        }

        return {
            values,
            missing,
            invalid,
        };
    }

    function setValue(field, value) {
        state.work.draft[field.id] = value;
        delete state.work.texts[field.id];
        if (isShapeField(field)) {
            if (state.selected?.field === field) {
                state.selected = null;
            }
            stopTool(field);
            state.correcting.add(field.id);
        }
        commit();
        fieldChanged(field);
    }

    function toggleOption(field, option) {
        const current = Array.isArray(state.work.draft[field.id]) ? state.work.draft[field.id] : [];
        const next = field.options.filter((candidate) => (
            candidate === option ? !current.includes(option) : current.includes(candidate)
        ));
        setValue(field, next.length ? next : undefined);
    }

    function fieldChanged(field) {
        state.missing.delete(field.id);
        setAlert("");
        renderField(field);
        renderFoot();
        drawAll();
    }

    // ---- Routing ---------------------------------------------------------------------------------------

    function readHash() {
        const params = new URLSearchParams(location.hash.slice(1));
        const filter = params.get("filter");

        return {
            task: params.get("task"),
            filter: FILTERS.includes(filter) ? filter : "queue",
            id: params.get("id"),
        };
    }

    function writeHash(id, push) {
        const params = new URLSearchParams({
            task: taskId(),
            filter: state.filter,
        });
        if (id) {
            params.set("id", id);
        }
        state.hash = `#${params}`;
        history[push ? "pushState" : "replaceState"](null, "", state.hash);
    }

    async function route() {
        state.stalled = !await reporting(async () => {
            state.hash = location.hash;
            const { task, filter, id } = readHash();
            state.tasks = await api("/api/tasks");
            const ids = state.tasks.tasks.map((entry) => entry.id);
            const chosen = ids.includes(task) ? task : ids.length === 1 ? ids[0] : null;
            if (chosen === null) {
                showTaskList();
                return;
            }
            await openTask(chosen, filter, id);
        });
    }

    async function openTask(task, filter, id) {
        state.summary = await api(`/api/task?${new URLSearchParams({
            task,
        })}`);
        if (toastTask !== task) {
            hideToast();
        }
        UI.setLang(state.summary.task.lang);
        setStatus("");
        await openList(filter, id);
    }

    async function openList(filter, id) {
        const data = await api(queuePath(filter));
        state.filter = filter;
        state.list = data.items;
        state.withheld = Boolean(data.withheld);
        const target = state.withheld ? undefined : id || data.items[0]?.id;
        state.index = data.items.findIndex((entry) => entry.id === target);
        if (target) {
            await showItem(target);
        } else {
            await showEnd();
        }
    }

    // ---- Task list -------------------------------------------------------------------------------------

    function showTaskList() {
        leaveItem();
        hideToast();
        state.view = "list";
        state.loading = false;
        main.inert = false;
        state.summary = null;
        UI.setLang(state.tasks.tasks[0]?.lang);
        renderHeader();
        main.className = "lb-main lb-scroll";
        main.replaceChildren(h("div", {
            class: "rv-wrap",
        }, h("div", {
            class: "rv-grid lb-tasks",
        }, state.tasks.tasks.map(taskCard))));
    }

    function taskCard(task) {
        const total = task.sample.answered + task.sample.pending;

        return h("button", {
            type: "button",
            class: "rv-card",
            onclick: () => reporting(async () => {
                state.summary = {
                    task: {
                        id: task.id,
                    },
                };
                state.filter = "queue";
                writeHash(null, true);
                await openTask(task.id, "queue", null);
            }),
        }, h("span", {
            class: "rv-card-body",
        }, h("b", {
            text: task.title,
        }), h("span", {
            class: "lb-bar",
        }, h("span", {
            style: {
                width: `${task.items ? Math.round(100 * task.settled / task.items) : 0}%`,
            },
        })), h("span", {
            text: t("lb.taskProgress", {
                settled: task.settled,
                items: task.items,
            }),
        }), h("span", {
            text: t("lb.taskQueue", {
                n: task.queue,
            }),
        }), h("span", {
            text: total ? t("lb.taskSample", {
                answered: task.sample.answered,
                total,
            }) : t("lb.taskNoSample"),
        }), h("span", {
            class: "rv-mono rv-muted",
            text: task.run ? t("lb.taskRun", {
                run: task.run,
            }) : t("lb.taskNoRun"),
        })));
    }

    // ---- Items -----------------------------------------------------------------------------------------

    /** Drops everything tied to the shown item; its draft stays in `state.memory`. */
    function leaveItem() {
        // Blurred first, so that a typed number still becomes part of the draft it belongs to.
        if (main.contains(document.activeElement)) {
            document.activeElement.blur();
        }
        main.inert = true;
        state.loading = true;
        state.mountedAt = Infinity;
        state.readyAt = Infinity;
        state.touched = false;
        state.request += 1;
        state.pictures.forEach((view) => view.observer.disconnect());
        state.pictures = [];
        state.item = null;
        state.work = null;
        state.tool = null;
        state.drawing = null;
        state.selected = null;
        state.drag = null;
        state.enlarged = null;
        state.hover = null;
        state.correcting = new Set();
        state.missing = new Set();
        state.nodes = {};
    }

    async function showItem(id) {
        leaveItem();
        const request = state.request;
        writeHash(id, false);
        const shown = await reporting(async () => {
            const item = await api(itemPath(id));
            if (request !== state.request) {
                return;
            }
            mountItem(item);
            preload();
        });
        if (!shown && request === state.request) {
            state.stalled = true;
        }
    }

    /** Shows `item`, starting on field `at` or else on the first one that needs an answer. */
    function mountItem(item, at = null) {
        state.view = "item";
        state.loading = false;
        main.inert = false;
        state.item = item;
        state.work = workFor(item);
        const fields = state.summary.task.fields;
        const open = fields.findIndex((field) => ["uncertain", "unlabelled", "blind"]
            .includes(item.fields[field.id].status));
        state.field = at ?? Math.max(0, open);
        renderHeader();
        buildWorkspace();
        if (state.skip) {
            explainSkip();
        }
        state.mountedAt = performance.now();
        awaitReady();
    }

    async function awaitReady() {
        const request = state.request;
        await Promise.all(state.pictures.map((view) => view.settled));
        // The second frame starts once the first one, which holds the pictures, was painted.
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        if (request === state.request) {
            state.readyAt = performance.now();
        }
    }

    /** Whether the user can have seen the item when `event` began, so that it may save or discard it. */
    function isReady(event) {
        return event.timeStamp >= state.readyAt + (state.touched ? 0 : HOLD_MS);
    }

    function whenReady(event, act) {
        if (isReady(event)) {
            act();
        } else {
            setAlert(t("lb.tooEarly"));
        }
    }

    async function move(delta) {
        if (state.busy) {
            return;
        }
        if (state.view === "end") {
            if (delta < 0 && state.list.length) {
                state.index = state.list.length - 1;
                await showItem(state.list[state.index].id);
            }
            return;
        }
        const next = state.index + delta;
        if (next < 0) {
            return;
        }
        if (next < state.list.length) {
            state.index = next;
            await showItem(state.list[next].id);
            return;
        }
        await reachEnd();
    }

    /** Past the last item the queue is fetched again; the other lists do not shrink, so they just end. */
    async function reachEnd() {
        leaveItem();
        const request = state.request;
        state.stalled = !await reporting(async () => {
            if (state.filter === "queue") {
                const data = await api(queuePath("queue"));
                if (request !== state.request) {
                    return;
                }
                if (data.items.length) {
                    state.list = data.items;
                    state.index = 0;
                    await showItem(data.items[0].id);
                    return;
                }
            }
            await showEnd();
        });
    }

    async function showEnd() {
        leaveItem();
        const request = state.request;
        const [summary, tasks] = await Promise.all([
            api(`/api/task?${new URLSearchParams({
                task: taskId(),
            })}`),
            api("/api/tasks"),
        ]);
        if (request !== state.request) {
            return;
        }
        state.summary = summary;
        state.tasks = tasks;
        state.view = "end";
        state.loading = false;
        main.inert = false;
        writeHash(null, false);
        renderHeader();
        renderEnd();
    }

    function renderEnd() {
        const { counts } = state.summary;
        const { sample } = state.tasks.tasks.find((task) => task.id === taskId());
        const total = sample.answered + sample.pending;
        const queue = state.filter === "queue";
        const title = state.withheld ? t("lb.withheldTitle") : queue ? t("lb.queueDone")
            : state.list.length ? t("lb.listEnd") : t("lb.listEmpty");
        main.className = "lb-main lb-scroll";
        main.replaceChildren(h("div", {
            class: "rv-center",
        }, h("h2", {
            text: title,
        }), state.withheld ? h("p", {
            text: t("lb.withheld"),
        }) : null, queue && counts.queue === 0 ? [
            h("p", {
                text: t("lb.queueDoneNumbers", {
                    settled: counts.settled,
                    items: counts.items,
                    answered: counts.done,
                    discarded: counts.discarded,
                }),
            }),
            total ? h("p", {
                text: t("lb.queueDoneSample", {
                    answered: sample.answered,
                    total,
                }),
            }) : null,
            h("p", {
                class: "rv-muted",
                text: t("lb.queueDoneNext"),
            }),
        ] : null, h("div", {
            class: "lb-end-actions",
        }, queue && counts.queue === 0 ? h("button", {
            type: "button",
            class: "rv-button rv-button--primary",
            onclick: finish,
        }, t("lb.finish")) : null, queue && counts.queue ? h("button", {
            type: "button",
            class: "rv-button rv-button--primary",
            onclick: () => reporting(() => openList("queue", null)),
        }, t("lb.continue", {
            n: counts.queue,
        })) : null, queue ? null : h("button", {
            type: "button",
            class: "rv-button",
            onclick: () => reporting(() => openList("queue", null)),
        }, t("lb.backToQueue")))));
    }

    /** Fetches the pictures of the next items; the rest of their data is dropped, never shown early. */
    function preload() {
        const ahead = state.list.slice(state.index + 1, state.index + 1 + PRELOAD_AHEAD);
        for (const entry of ahead) {
            api(itemPath(entry.id)).then((item) => {
                Object.values(item.images).forEach((picture) => cacheImage(picture.url));
            }, (error) => {
                console.warn("preload failed", error.message);
            });
        }
    }

    // The server answers no-store, so the loaded element itself is kept and later moved into the page.
    function cacheImage(url) {
        if (state.images.has(url)) {
            return;
        }
        const image = new Image();
        image.src = url;
        state.images.set(url, image);
        if (state.images.size > IMAGE_CACHE) {
            state.images.delete(state.images.keys().next().value);
        }
    }

    function takeImage(url) {
        const image = state.images.get(url) || new Image();
        state.images.delete(url);
        if (!image.getAttribute("src")) {
            image.src = url;
        }

        return image;
    }

    // ---- Header ----------------------------------------------------------------------------------------

    function renderHeader() {
        const list = state.view === "list";
        const title = list ? t("lb.tasksTitle") : state.summary.task.title;
        document.title = t("lb.page", {
            title,
        });
        document.getElementById("title").textContent = title;
        document.getElementById("eyebrow").textContent = list ? state.tasks.root : positionText();
        const back = document.getElementById("tasks-link");
        back.textContent = t("lb.allTasks");
        back.hidden = list || state.tasks.tasks.length < 2;
        const finishButton = document.getElementById("finish");
        finishButton.textContent = t("lb.finish");
        finishButton.title = t("lb.finishTitle");
        finishButton.hidden = list;
        const help = document.getElementById("help-button");
        help.setAttribute("aria-label", t("lb.help"));
        help.title = t("lb.help");
        renderCounts();
    }

    function positionText() {
        if (!state.item) {
            return "";
        }
        const params = {
            n: state.index + 1,
            total: state.list.length,
            id: state.item.id,
        };

        return state.index < 0 ? t("lb.positionOutside", params) : t("lb.position", params);
    }

    function renderCounts() {
        const filters = document.getElementById("filters");
        const count = document.getElementById("count");
        if (state.view === "list") {
            filters.replaceChildren();
            count.textContent = "";
            return;
        }
        const { counts } = state.summary;
        filters.setAttribute("aria-label", t("lb.filters"));
        filters.replaceChildren(...FILTERS.map((filter) => h("button", {
            "type": "button",
            "class": filter === state.filter ? "rv-filter is-on" : "rv-filter",
            "aria-pressed": filter === state.filter ? "true" : "false",
            "onclick": () => reporting(() => openList(filter, null)),
        }, t(`lb.filter.${filter}`), h("span", {
            class: "rv-mono",
            // The server withholds the "differs" count while blind items wait.
            text: counts[filter] === null ? "…" : String(counts[filter]),
        }))));
        count.textContent = t("lb.settled", {
            settled: counts.settled,
            items: counts.items,
        });
    }

    function setStatus(text, failed) {
        const node = document.getElementById("save");
        node.textContent = text;
        node.title = text;
        node.classList.toggle("is-error", Boolean(failed));
    }

    // ---- Workspace -------------------------------------------------------------------------------------

    function buildWorkspace() {
        const stage = h("section", {
            class: "lb-stage",
        });
        const body = h("div", {
            class: "lb-panel-body",
        });
        const foot = h("div", {
            class: "lb-panel-foot",
        });
        state.nodes = {
            body,
            foot,
            alert: h("p", {
                class: "lb-alert",
                role: "alert",
                hidden: true,
            }),
            note: h("input", {
                "type": "text",
                "class": "lb-note-input",
                "placeholder": t("lb.notePlaceholder"),
                "aria-label": t("lb.notePlaceholder"),
                "hidden": true,
            }),
        };
        const names = state.summary.task.images;
        state.pictures = names.map((name) => pictureView(name, state.item.images[name], names.length > 1));
        stage.append(...state.pictures.map((view) => view.figure));
        const arranger = new ResizeObserver(() => arrange(stage));
        arranger.observe(stage);
        main.className = "lb-main";
        main.replaceChildren(stage, h("aside", {
            class: "lb-panel",
        }, body, foot));
        state.pictures.forEach((view) => view.observer.observe(view.box));
        renderPanel();
    }

    function renderPanel() {
        const { task } = state.summary;
        const item = state.item;
        const guide = h("details", {
            class: "lb-guide",
            open: localStorage.getItem(GUIDE_KEY) === null,
        }, h("summary", {
            text: t("lb.guide"),
        }), h("div", {
            text: task.guide,
        }));
        guide.addEventListener("toggle", () => {
            if (guide.open) {
                localStorage.removeItem(GUIDE_KEY);
            } else {
                localStorage.setItem(GUIDE_KEY, "1");
            }
        });
        const compared = state.filter === "differs"
            && task.fields.some((field) => isShapeField(field) && item.fields[field.id].differs);
        state.nodes.fields = task.fields.map(fieldNode);
        state.nodes.body.replaceChildren(...[
            item.blind ? h("div", {
                class: "lb-note-box",
            }, h("div", {
                class: "rv-eyebrow",
                text: t("lb.blindTitle"),
            }), h("p", {
                text: t("lb.blind"),
            })) : null,
            item.discarded ? h("div", {
                class: "lb-note-box is-discarded",
                text: t("lb.discardedBanner"),
            }) : null,
            compared ? h("p", {
                class: "lb-legend",
            }, h("span", {
                text: t("lb.legendYou"),
            }), h("span", {
                text: t("lb.legendModel"),
            })) : null,
            task.guide ? guide : null,
            ...state.nodes.fields,
        ].filter(Boolean));
        renderFoot();
        // Where Tab starts from; a number input is not focused, or the letter keys would end up in it.
        state.nodes.fields[state.field].focus({
            preventScroll: true,
        });
    }

    function renderFoot() {
        const item = state.item;
        const answer = item.discarded ? null : pendingAnswer();
        const complete = answer && !answer.missing.length && !answer.invalid.length;
        const nothing = complete && !Object.keys(answer.values).length;
        const key = (label) => h("kbd", {
            text: label,
        });
        const primary = item.discarded ? h("button", {
            type: "button",
            class: "rv-button rv-button--primary lb-save",
            onclick: restore,
        }, t("lb.restore")) : h("button", {
            type: "button",
            class: "rv-button rv-button--primary lb-save",
            onclick: (event) => whenReady(event, save),
        }, nothing ? t("lb.nextOnly") : t("lb.save"), key("Enter"));
        state.nodes.foot.replaceChildren(state.nodes.alert, primary, h("div", {
            class: "lb-nav",
        }, h("button", {
            type: "button",
            class: "rv-button rv-button--quiet",
            disabled: state.index <= 0,
            onclick: () => move(-1),
        }, key("←"), t("previous")), h("button", {
            type: "button",
            class: "rv-button rv-button--quiet",
            onclick: () => move(1),
        }, t("next"), key("→")), item.discarded ? null : h("button", {
            type: "button",
            class: "rv-button rv-button--quiet",
            onclick: (event) => whenReady(event, discard),
        }, t("lb.discard"), key("D")), item.discarded ? null : h("button", {
            "type": "button",
            "class": "rv-button rv-button--quiet",
            "aria-expanded": state.nodes.note.hidden ? "false" : "true",
            "onclick": (event) => {
                const { note } = state.nodes;
                note.hidden = !note.hidden;
                event.currentTarget.setAttribute("aria-expanded", String(!note.hidden));
                if (!note.hidden) {
                    note.focus();
                }
            },
        }, `+ ${t("lb.note")}`)), state.nodes.note);
    }

    function setAlert(text) {
        const { alert } = state.nodes;
        if (alert) {
            alert.textContent = text;
            alert.hidden = !text;
        }
    }

    // ---- Fields ----------------------------------------------------------------------------------------

    function fieldNode(field, index) {
        const view = state.item.fields[field.id];
        const flagged = view.status === "uncertain" || view.status === "unlabelled";
        const classes = [
            "lb-field",
            index === state.field ? "is-current" : "",
            flagged ? "is-flagged" : "",
            state.missing.has(field.id) ? "is-missing" : "",
        ];
        const differs = state.filter === "differs" ? view.differs : undefined;

        return h("section", {
            "class": classes.filter(Boolean).join(" "),
            "tabindex": "-1",
            "aria-label": field.label,
            "onpointerdown": () => setField(index),
            "onfocusin": () => setField(index),
        }, h("h3", {
            text: field.label,
        }), state.work.elsewhere.includes(field.id) ? elsewhereMark(field, view) : fieldMark(view),
        differs ? compareBlock(field, differs) : null, fieldControls(field, view));
    }

    /** Replaces one field's node, leaving the others and the panel's scroll where they are. */
    function renderField(field) {
        const index = state.summary.task.fields.indexOf(field);
        const old = state.nodes.fields[index];
        const active = document.activeElement;
        const focused = old.contains(active);
        const at = controlsOf(old).indexOf(active);
        const node = fieldNode(field, index);
        state.nodes.fields[index] = node;
        old.replaceWith(node);
        if (focused) {
            (focusTwin(field, active, controlsOf(node)[at]) ?? node).focus({
                preventScroll: true,
            });
        }
    }

    function controlsOf(node) {
        return [...node.querySelectorAll("button, input")];
    }

    /**
     * `twin`, the control now in the place of the focused `active`, when the user goes on from there: the options
     * of a multi field and the shape rows. After any other option the field is answered and takes the focus.
     */
    function focusTwin(field, active, twin) {
        const isOption = active.matches(".lb-opt");

        return twin && twin.matches(".lb-opt") === isOption && (!isOption || field.type === "multi") ? twin : null;
    }

    function elsewhereMark(field, view) {
        return h("div", {
            class: "lb-mark",
        }, h("span", {
            class: "rv-chip rv-chip--redo",
            text: t("lb.elsewhere"),
        }), view.value === undefined ? null : h("span", {
            text: t("lb.storedNow", {
                value: valueText(field, view.value),
            }),
        }));
    }

    function fieldMark(view) {
        const chip = (text, kind) => h("span", {
            class: `rv-chip ${kind}`,
            text,
        });
        if (view.status === "uncertain") {
            return h("div", {
                class: "lb-mark",
            }, chip(t("lb.doubt"), "rv-chip--redo"), h("span", {
                text: t("lb.confidence", {
                    percent: percent(view.confidence),
                }),
            }), view.value === null ? h("span", {
                text: t("lb.modelUnsure"),
            }) : null);
        }
        if (view.status === "unlabelled") {
            return h("div", {
                class: "lb-mark",
            }, chip(t("lb.noSuggestion"), "rv-chip--planned"));
        }
        if (view.status === "auto") {
            return h("div", {
                class: "lb-mark",
            }, h("span", {
                text: t("lb.fromModel"),
                title: t("lb.confidence", {
                    percent: percent(view.confidence),
                }),
            }));
        }

        return view.status === "human" ? h("div", {
            class: "lb-mark",
            text: t("lb.yours"),
        }) : null;
    }

    function compareBlock(field, differs) {
        const side = (label, value) => h("div", null, h("small", {
            text: label,
        }), valueText(field, value));

        return h("div", null, h("div", {
            class: "lb-compare",
        }, side(t("lb.compareYou"), differs.blind), side(t("lb.compareModel"), differs.model)));
    }

    function fieldControls(field, view) {
        if (field.type === "number") {
            return numberControls(field, view);
        }
        if (isShapeField(field)) {
            return shapeControls(field);
        }
        const value = state.work.draft[field.id];
        const suggested = isSuggestion(field, view);
        const option = (label, on, onclick, key) => optionButton(label, on, onclick, key, suggested && on);
        const unsure = option(t("lb.unsure"), value === null, () => setValue(field, null), "U");

        if (field.type === "boolean") {
            return h("div", {
                class: "lb-opts",
            }, option(t("lb.yes"), value === true, () => setValue(field, true), "1"),
            option(t("lb.no"), value === false, () => setValue(field, false), "2"), unsure);
        }
        const multi = field.type === "multi";

        return h("div", {
            class: "lb-opts",
        }, field.options.map((name, index) => option(
            name,
            multi ? Array.isArray(value) && value.includes(name) : value === name,
            () => (multi ? toggleOption(field, name) : setValue(field, name)),
            index < 9 ? String(index + 1) : null,
        )), multi ? option(t("lb.none"), Array.isArray(value) && !value.length, () => setValue(field, []), "N")
            : null, unsure);
    }

    /** Whether the field still shows the model's answer untouched. */
    function isSuggestion(field, view) {
        return (view.status === "auto" || view.status === "uncertain")
            && canonical(state.work.draft[field.id]) === canonical(state.work.initial[field.id]);
    }

    function optionButton(label, on, onclick, key, suggested, swatch) {
        return h("button", {
            "type": "button",
            "class": `rv-toggle lb-opt${on ? " is-on" : ""}${suggested ? " is-suggested" : ""}`,
            "aria-pressed": on ? "true" : "false",
            "disabled": state.item.discarded,
            onclick,
        }, swatch ? h("span", {
            class: "lb-swatch",
            style: {
                background: swatch,
            },
        }) : null, h("span", {
            text: label,
        }), key ? h("kbd", {
            text: key,
        }) : null);
    }

    function numberControls(field, view) {
        const value = state.work.draft[field.id];
        const text = state.work.texts[field.id] ?? (typeof value === "number" ? numberText(value) : "");
        const range = field.min !== undefined && field.max !== undefined ? "lb.range"
            : field.min !== undefined ? "lb.min" : field.max !== undefined ? "lb.max" : null;
        const hint = h("p", {
            class: "lb-hint",
        });
        const showHint = () => {
            const problem = parseNumber(field, input.value).problem;
            const limits = range ? t(range, {
                min: numberText(field.min),
                max: numberText(field.max),
            }) : "";
            hint.textContent = problem ? `${problem}. ${limits}` : limits;
            hint.classList.toggle("rv-error", Boolean(problem));
            input.classList.toggle("is-invalid", Boolean(problem));
        };
        const unsure = optionButton(
            t("lb.unsure"),
            value === null,
            () => setValue(field, null),
            "U",
            value === null && isSuggestion(field, view),
        );
        const input = h("input", {
            "type": "text",
            "class": `lb-number${value !== null && isSuggestion(field, view) ? " is-suggested" : ""}`,
            "inputmode": "decimal",
            "autocomplete": "off",
            "aria-label": field.label,
            "disabled": state.item.discarded,
            "value": text,
            "onfocus": () => setField(state.summary.task.fields.indexOf(field)),
            "oninput": () => {
                state.touched = true;
                state.work.texts[field.id] = input.value;
                state.work.draft[field.id] = parseNumber(field, input.value).value;
                state.missing.delete(field.id);
                setAlert("");
                input.closest(".lb-field").classList.remove("is-missing");
                input.classList.remove("is-suggested");
                unsure.classList.remove("is-on", "is-suggested");
                unsure.setAttribute("aria-pressed", "false");
                showHint();
                renderFoot();
            },
            "onchange": commit,
        });
        showHint();

        return h("div", null, h("div", {
            class: "lb-opts",
        }, input, field.unit ? h("span", {
            text: field.unit,
        }) : null, unsure), hint);
    }

    function colorOf(field, label) {
        return PALETTE[Math.max(0, field.options.indexOf(label)) % PALETTE.length];
    }

    function isComparing(field) {
        return state.filter === "differs" && Boolean(state.item.fields[field.id].differs)
            && !state.correcting.has(field.id);
    }

    function shapeControls(field) {
        const value = state.work.draft[field.id];
        const view = state.item.fields[field.id];
        const compared = state.filter === "differs" && view.differs;
        const correct = compared ? h("button", {
            type: "button",
            class: "rv-toggle lb-opt",
            onclick: () => {
                if (state.correcting.has(field.id)) {
                    state.correcting.delete(field.id);
                    stopTool(field);
                    state.selected = null;
                } else {
                    state.correcting.add(field.id);
                }
                renderField(field);
                drawAll();
            },
        }, state.correcting.has(field.id) ? t("lb.compare") : t("lb.correct")) : null;
        if (isComparing(field)) {
            return h("div", {
                class: "lb-opts",
            }, correct);
        }
        const typeKey = Object.keys(SHAPE_KEYS).find((key) => SHAPE_KEYS[key] === field.type).toUpperCase();
        const tools = field.options.map((label, index) => optionButton(
            label,
            (state.tool?.field === field ? state.tool.label : relabelTarget(field)?.label) === label,
            () => pickLabel(field, label),
            index < 9 ? String(index + 1) : null,
            false,
            colorOf(field, label),
        ));
        const shapes = Array.isArray(value) ? value : [];
        const hint = state.tool?.field === field ? t(`lb.drawHint.${field.type}`, {
            picture: state.pictures.length > 1 ? field.image : t("lb.thePicture"),
        }) : "";

        return h("div", null, h("div", {
            class: "lb-opts",
        }, tools, h("kbd", {
            text: typeKey,
        })), shapes.length ? h("ul", {
            class: "lb-shapes",
        }, shapes.map((shape, index) => shapeRow(field, shape, index))) : null, hint ? h("p", {
            class: "lb-hint",
            text: hint,
        }) : null, h("div", {
            class: "lb-opts",
        }, optionButton(
            t("lb.nothing"),
            Array.isArray(value) && !value.length,
            () => setValue(field, []),
            "N",
            isSuggestion(field, view) && Array.isArray(value) && !value.length,
        ), optionButton(
            t("lb.unsure"),
            value === null,
            () => setValue(field, null),
            "U",
            isSuggestion(field, view) && value === null,
        ), correct));
    }

    function shapeRow(field, shape, index) {
        const params = {
            label: shape.label,
            n: index + 1,
        };
        const selected = state.selected?.field === field && state.selected.index === index;

        return h("li", {
            class: selected ? "is-selected" : null,
        }, h("button", {
            "type": "button",
            "aria-pressed": selected ? "true" : "false",
            "disabled": state.item.discarded,
            "onclick": () => {
                select(field, index);
                drawAll();
            },
        }, h("span", {
            class: "lb-swatch",
            style: {
                background: colorOf(field, shape.label),
            },
        }), h("span", {
            text: t("lb.shape", params),
        }), shape.suggested ? h("span", {
            class: "rv-muted",
            text: t("lb.suggestion"),
        }) : null), h("button", {
            "type": "button",
            "aria-label": t("lb.deleteShape", params),
            "title": t("lb.deleteShape", params),
            "disabled": state.item.discarded,
            "onclick": () => deleteShape(field, index),
        }, "×"));
    }

    function setField(index) {
        if (index === state.field) {
            return;
        }
        state.field = index;
        state.nodes.fields.forEach((node, i) => node.classList.toggle("is-current", i === index));
    }

    /**
     * Keyboard movement between fields: the field takes the focus, a number field hands it to its input, whose
     * text is selected so that typing replaces the suggestion instead of extending it.
     */
    function focusField(index) {
        const field = state.summary.task.fields[index];
        if (state.tool && state.tool.field !== field) {
            stopTool(state.tool.field);
        }
        setField(index);
        const node = state.nodes.fields[index];
        const input = node.querySelector("input:not(:disabled)");
        (input || node).focus({
            preventScroll: true,
        });
        input?.select();
        node.scrollIntoView({
            block: "nearest",
        });
        if (isShapeField(field) && state.enlarged && state.enlarged !== field.image) {
            enlarge(field.image);
        }
    }

    function currentField() {
        return state.summary.task.fields[state.field];
    }

    // ---- Tools and shapes ------------------------------------------------------------------------------

    /** The selected shape of `field` while no drawing tool is active: a label then renames it. */
    function relabelTarget(field) {
        return !state.tool && state.selected?.field === field ? selectedShape() : null;
    }

    function pickLabel(field, label) {
        const shape = relabelTarget(field);
        if (!shape || shape.label === label) {
            toggleTool(field, label);
            return;
        }
        shape.label = label;
        commit();
        fieldChanged(field);
    }

    function toggleTool(field, label) {
        if (state.tool?.field === field && state.tool.label === label) {
            stopTool(field);
            return;
        }
        activateTool(field, label);
    }

    function activateTool(field, label) {
        const previous = state.tool?.field;
        state.tool = {
            field,
            label,
        };
        state.drawing = null;
        state.selected = null;
        state.correcting.add(field.id);
        if (state.enlarged && state.enlarged !== field.image) {
            enlarge(field.image);
        }
        setField(state.summary.task.fields.indexOf(field));
        if (previous && previous !== field) {
            renderField(previous);
        }
        renderField(field);
        drawAll();
    }

    /** Ends the drawing tool when it belongs to `field`, dropping an unfinished drawing. */
    function stopTool(field) {
        if (state.tool?.field !== field) {
            return;
        }
        state.tool = null;
        state.drawing = null;
        renderField(field);
        drawAll();
    }

    function toolKey(type) {
        const fields = state.summary.task.fields.filter((field) => field.type === type);
        const field = fields.includes(currentField()) ? currentField() : fields[0];
        if (!field) {
            return;
        }
        if (state.tool?.field === field) {
            stopTool(field);
            return;
        }
        activateTool(field, field.options[0]);
    }

    function select(field, index, point = null) {
        const previous = state.selected?.field;
        state.selected = {
            field,
            index,
            point,
        };
        state.work.draft[field.id][index].suggested = false;
        setField(state.summary.task.fields.indexOf(field));
        if (previous && previous !== field) {
            renderField(previous);
        }
        renderField(field);
    }

    function deselect() {
        const field = state.selected?.field;
        state.selected = null;
        if (field) {
            renderField(field);
            drawAll();
        }
    }

    function selectedShape() {
        const selected = state.selected;

        return selected ? state.work.draft[selected.field.id][selected.index] : null;
    }

    function addShape(field, shape) {
        const current = Array.isArray(state.work.draft[field.id]) ? state.work.draft[field.id] : [];
        state.work.draft[field.id] = [...current, {
            ...shape,
            suggested: false,
        }];
        state.selected = {
            field,
            index: current.length,
            point: null,
        };
        commit();
        fieldChanged(field);
    }

    function deleteShape(field, index) {
        const rest = state.work.draft[field.id].filter((shape, i) => i !== index);
        // An emptied list is no answer: "nothing here" has to be said on purpose.
        state.work.draft[field.id] = rest.length ? rest : undefined;
        state.selected = null;
        commit();
        fieldChanged(field);
    }

    function removePoint(field, index, point) {
        const shape = state.work.draft[field.id][index];
        if (shape.points.length <= (field.type === "polygon" ? 3 : 2)) {
            setAlert(t(`lb.tooFew.${field.type}`));
            return;
        }
        shape.points.splice(point, 1);
        state.selected.point = null;
        commit();
        fieldChanged(field);
    }

    function removeSelected() {
        if (state.drawing) {
            state.drawing.points.pop();
            if (!state.drawing.points.length) {
                state.drawing = null;
            }
            drawAll();
            return;
        }
        const selected = state.selected;
        if (!selected) {
            return;
        }
        if (selected.point === null) {
            deleteShape(selected.field, selected.index);
        } else {
            removePoint(selected.field, selected.index, selected.point);
        }
    }

    // ---- Pictures --------------------------------------------------------------------------------------

    function pictureView(name, picture, several) {
        const image = takeImage(picture.url);
        image.alt = name;
        image.draggable = false;
        const svg = document.createElementNS(SVG, "svg");
        const box = h("div", {
            class: "lb-viewport",
        }, image, svg);
        const toggle = h("button", {
            type: "button",
            onclick: () => enlarge(state.enlarged ? null : name),
        });
        const figure = h("figure", {
            class: "lb-figure",
        }, several ? h("figcaption", {
            class: "lb-caption",
        }, h("span", {
            text: name,
        }), toggle) : null, box);
        const view = {
            name,
            picture,
            figure,
            box,
            image,
            svg,
            toggle,
            zoom: 1,
            x: 0,
            y: 0,
            scale: 0,
        };
        view.observer = new ResizeObserver(() => layout(view));
        const failed = () => box.append(h("div", {
            class: "lb-picture-error",
            text: t("lb.pictureFailed", {
                picture: name,
            }),
        }));
        if (image.complete && !image.naturalWidth) {
            failed();
        } else {
            image.addEventListener("error", failed);
        }
        // Resolves on a picture that cannot be decoded too: the message above then stands in its place.
        view.settled = Promise.allSettled([image.decode()]);
        labelToggle(view);
        box.addEventListener("pointerdown", (event) => pointerDown(view, event));
        box.addEventListener("pointermove", (event) => pointerMove(view, event));
        box.addEventListener("pointerup", (event) => pointerUp(view, event));
        box.addEventListener("pointercancel", () => {
            state.drag = null;
            drawAll();
        });
        box.addEventListener("pointerenter", () => {
            state.hover = view;
        });
        box.addEventListener("pointerleave", () => {
            state.hover = null;
        });
        box.addEventListener("wheel", (event) => wheel(view, event), {
            passive: false,
        });

        return view;
    }

    function labelToggle(view) {
        view.toggle.replaceChildren(state.enlarged ? t("lb.shrink") : t("lb.enlarge"), h("kbd", {
            text: "F",
        }));
    }

    function enlarge(name) {
        if (state.pictures.length < 2) {
            return;
        }
        state.enlarged = name;
        for (const view of state.pictures) {
            view.figure.hidden = name !== null && view.name !== name;
            labelToggle(view);
        }
        arrange(state.pictures[0].figure.parentElement);
    }

    function enlargeKey() {
        if (state.enlarged) {
            enlarge(null);
            return;
        }
        const field = currentField();
        const fallback = isShapeField(field) ? field.image : state.pictures[0].name;
        enlarge(state.hover?.name ?? fallback);
    }

    /** Sets the pictures out in as many columns as show the smallest one largest. */
    function arrange(stage) {
        const shown = state.pictures.filter((view) => !view.figure.hidden);
        const scaleAt = (columns) => {
            const rows = Math.ceil(shown.length / columns);
            const width = (stage.clientWidth - STAGE_GAP * (columns + 1)) / columns;
            const height = (stage.clientHeight - STAGE_GAP * (rows + 1)) / rows - CAPTION_HEIGHT;

            return Math.min(...shown.map(({ picture }) => Math.min(width / picture.width, height / picture.height)));
        };
        const columns = shown.map((_, index) => index + 1);
        const best = Math.max(...columns.map(scaleAt));
        stage.style.setProperty("--columns", String(columns.findLast((count) => scaleAt(count) === best)));
    }

    /** Places the picture at its zoom: centred while it fits, else no gap inside the viewport. */
    function layout(view) {
        const width = view.box.clientWidth;
        const height = view.box.clientHeight;
        if (!width || !height) {
            return;
        }
        const fit = Math.min(width / view.picture.width, height / view.picture.height);
        view.fit = fit;
        view.scale = fit * view.zoom;
        const shownWidth = view.picture.width * view.scale;
        const shownHeight = view.picture.height * view.scale;
        view.x = shownWidth <= width ? (width - shownWidth) / 2 : clamp(view.x, width - shownWidth, 0);
        view.y = shownHeight <= height ? (height - shownHeight) / 2 : clamp(view.y, height - shownHeight, 0);
        Object.assign(view.image.style, {
            left: `${view.x}px`,
            top: `${view.y}px`,
            width: `${shownWidth}px`,
            height: `${shownHeight}px`,
        });
        view.image.classList.toggle("is-crisp", view.scale > CRISP_SCALE);
        draw(view);
    }

    function clamp(value, low, high) {
        return Math.min(high, Math.max(low, value));
    }

    /** Zooms by `factor` keeping the picture point under (px, py) where it is. */
    function zoomAt(view, factor, px, py) {
        if (!view.scale) {
            return;
        }
        const before = view.scale;
        view.zoom = clamp(view.zoom * factor, 1, Math.max(MAX_SCALE / view.fit, 4));
        const ratio = view.fit * view.zoom / before;
        view.x = px - (px - view.x) * ratio;
        view.y = py - (py - view.y) * ratio;
        layout(view);
    }

    function wheel(view, event) {
        event.preventDefault();
        const [px, py] = local(view, event);
        const pixels = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY;
        // A trackpad pinch arrives as a ctrl wheel with much smaller steps than a mouse wheel.
        zoomAt(view, Math.exp(-pixels * (event.ctrlKey ? 0.01 : 0.002)), px, py);
    }

    /** `+`, `-` and `0` act on the picture under the pointer, else on every visible one. */
    function zoomKey(factor) {
        const views = state.hover ? [state.hover] : state.pictures.filter((view) => !view.figure.hidden);
        for (const view of views) {
            if (factor === null) {
                view.zoom = 1;
                layout(view);
            } else {
                zoomAt(view, factor, view.box.clientWidth / 2, view.box.clientHeight / 2);
            }
        }
    }

    /** The position of `event` inside the viewport's border, where the picture and the svg are laid out. */
    function local(view, event) {
        const rect = view.box.getBoundingClientRect();

        return [
            event.clientX - rect.left - view.box.clientLeft,
            event.clientY - rect.top - view.box.clientTop,
        ];
    }

    function toScreen(view, [x, y]) {
        return [
            view.x + x * view.picture.width * view.scale,
            view.y + y * view.picture.height * view.scale,
        ];
    }

    function round6(value) {
        return Math.round(value * 1e6) / 1e6;
    }

    /** The picture fraction under a viewport position, kept inside the picture. */
    function toFraction(view, [px, py]) {
        return [
            round6(clamp((px - view.x) / (view.picture.width * view.scale), 0, 1)),
            round6(clamp((py - view.y) / (view.picture.height * view.scale), 0, 1)),
        ];
    }

    function boxFrom([left, top], [right, bottom]) {
        const x = Math.min(left, right);
        const y = Math.min(top, bottom);

        return [
            x,
            y,
            round6(Math.abs(right - left)),
            round6(Math.abs(bottom - top)),
        ];
    }

    // ---- Drawing engine --------------------------------------------------------------------------------

    /** The corners or points of a shape in viewport pixels. */
    function outline(view, shape) {
        if (shape.points) {
            return shape.points.map((point) => toScreen(view, point));
        }
        const [x, y, width, height] = shape.box;

        return [
            [x, y],
            [x + width, y],
            [x + width, y + height],
            [x, y + height],
        ].map((point) => toScreen(view, point));
    }

    function isClosed(field) {
        return field.type !== "line";
    }

    /** The editable shapes on this picture, the selected one last so that it is drawn on top. */
    function shapesOn(view) {
        const entries = [];
        for (const field of state.summary.task.fields) {
            const value = state.work.draft[field.id];
            if (field.image !== view.name || !isShapeField(field) || isComparing(field) || !isShapeList(value)) {
                continue;
            }
            value.forEach((shape, index) => entries.push({
                field,
                shape,
                index,
            }));
        }

        return entries.sort((a, b) => Number(isSelected(a)) - Number(isSelected(b)));
    }

    function isSelected(entry) {
        return state.selected?.field === entry.field && state.selected.index === entry.index;
    }

    function distance([ax, ay], [bx, by]) {
        return Math.hypot(ax - bx, ay - by);
    }

    function segmentDistance(point, [ax, ay], [bx, by]) {
        const [px, py] = point;
        const length = (bx - ax) ** 2 + (by - ay) ** 2;
        const along = length ? clamp(((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / length, 0, 1) : 0;

        return distance(point, [ax + along * (bx - ax), ay + along * (by - ay)]);
    }

    function isInside([px, py], corners) {
        let inside = false;
        corners.forEach(([ax, ay], index) => {
            const [bx, by] = corners[(index + 1) % corners.length];
            if ((ay > py) !== (by > py) && px < ax + (py - ay) / (by - ay) * (bx - ax)) {
                inside = !inside;
            }
        });

        return inside;
    }

    /** The segment index of the outline within reach of `point`, or -1. */
    function edgeAt(point, corners, closed) {
        const segments = closed ? corners.length : corners.length - 1;
        for (let index = 0; index < segments; index++) {
            if (segmentDistance(point, corners[index], corners[(index + 1) % corners.length]) <= EDGE_REACH) {
                return index;
            }
        }

        return -1;
    }

    /** What is under `point`: a handle or point first, then an edge, then a shape's inside. */
    function hitTest(view, point) {
        const entries = shapesOn(view).reverse().map((entry) => ({
            entry,
            corners: outline(view, entry.shape),
        }));
        for (const { entry, corners } of entries) {
            if (entry.shape.points) {
                const found = corners.findIndex((corner) => distance(point, corner) <= HANDLE_REACH);
                if (found >= 0) {
                    return {
                        kind: "point",
                        entry,
                        point: found,
                    };
                }
            } else if (isSelected(entry)) {
                const [[left, top], , [right, bottom]] = corners;
                const handle = HANDLES.findIndex(([hx, hy]) => distance(point, [
                    left + (right - left) * hx,
                    top + (bottom - top) * hy,
                ]) <= HANDLE_REACH);
                if (handle >= 0) {
                    return {
                        kind: "handle",
                        entry,
                        handle,
                    };
                }
            }
        }
        for (const { entry, corners } of entries) {
            const segment = edgeAt(point, corners, isClosed(entry.field));
            if (segment >= 0) {
                return {
                    kind: "edge",
                    entry,
                    segment,
                };
            }
        }
        const inside = entries.find(({ entry, corners }) => isClosed(entry.field) && isInside(point, corners));

        return inside ? {
            kind: "body",
            entry: inside.entry,
        } : null;
    }

    function toolOn(view) {
        return state.tool && state.tool.field.image === view.name && !state.item.discarded ? state.tool : null;
    }

    function startDrag(view, event, drag) {
        view.box.setPointerCapture(event.pointerId);
        state.drag = {
            ...drag,
            view,
            moved: false,
            originX: view.x,
            originY: view.y,
        };
    }

    function pointerDown(view, event) {
        if (!state.item || event.target.closest("button")) {
            return;
        }
        // Keeps the middle button from starting autoscroll and a drag from selecting page text.
        event.preventDefault();
        document.activeElement?.blur();
        const start = local(view, event);
        if (event.button === 1 || (event.button === 0 && state.space)) {
            startDrag(view, event, {
                kind: "pan",
                start,
                click: false,
            });
            return;
        }
        if (event.button !== 0) {
            return;
        }
        if (state.drawing) {
            if (state.drawing.view === view) {
                addPoint(view, start);
            }
            return;
        }
        const hit = state.item.discarded ? null : hitTest(view, start);
        const tool = toolOn(view);
        if (hit && !isFreeGround(hit)) {
            grab(view, event, hit, start);
            return;
        }
        if (!tool) {
            startDrag(view, event, {
                kind: "pan",
                start,
                click: true,
                entry: hit?.entry,
            });
        } else if (tool.field.type === "box") {
            startDrag(view, event, {
                kind: "box",
                start,
                end: start,
                tool,
            });
        } else {
            startDrawing(view, tool, start);
        }
    }

    /**
     * The inside of a shape that is not selected: a click selects it, but a drag pans (or draws), so looking
     * around a zoomed picture never moves a shape, and shapes can be drawn inside shapes.
     */
    function isFreeGround(hit) {
        return hit.kind === "body" && !isSelected(hit.entry);
    }

    function grab(view, event, hit, start) {
        const { field, index } = hit.entry;
        const wasSelected = isSelected(hit.entry);
        if (hit.kind === "point" && event.altKey) {
            select(field, index);
            removePoint(field, index, hit.point);
            return;
        }
        select(field, index, hit.kind === "point" ? hit.point : null);
        const shape = selectedShape();
        let drag = {
            kind: "move",
            origin: structuredClone(shape),
        };
        if (hit.kind === "handle") {
            drag = {
                kind: "resize",
                handle: hit.handle,
                origin: structuredClone(shape),
            };
        } else if (hit.kind === "point") {
            drag = {
                kind: "point",
                point: hit.point,
            };
        } else if (hit.kind === "edge" && wasSelected && shape.points) {
            shape.points.splice(hit.segment + 1, 0, toFraction(view, start));
            state.selected.point = hit.segment + 1;
            drag = {
                kind: "point",
                point: hit.segment + 1,
                inserted: true,
            };
        }
        startDrag(view, event, {
            ...drag,
            start,
        });
        drawAll();
    }

    function pointerMove(view, event) {
        if (!state.item) {
            return;
        }
        const point = local(view, event);
        const drag = state.drag;
        if (!drag) {
            if (state.drawing?.view === view) {
                state.drawing.cursor = point;
                draw(view);
            }
            view.box.style.cursor = cursorAt(view, point);
            return;
        }
        if (!drag.moved && distance(point, drag.start) < DRAG_THRESHOLD) {
            return;
        }
        drag.moved = true;
        if (drag.kind === "pan") {
            view.x = drag.originX + point[0] - drag.start[0];
            view.y = drag.originY + point[1] - drag.start[1];
            view.box.style.cursor = "grabbing";
            layout(view);
            return;
        }
        if (drag.kind === "box") {
            drag.end = point;
        } else if (drag.kind === "point") {
            selectedShape().points[drag.point] = toFraction(view, point);
        } else if (drag.kind === "resize") {
            resizeBox(view, drag, point);
        } else {
            moveShape(view, drag, point);
        }
        draw(view);
    }

    function resizeBox(view, drag, point) {
        const [hx, hy] = HANDLES[drag.handle];
        const [x, y, width, height] = drag.origin.box;
        const [fx, fy] = toFraction(view, point);
        const smallest = [
            MIN_BOX / (view.picture.width * view.scale),
            MIN_BOX / (view.picture.height * view.scale),
        ];
        const edges = (low, high, handle, at, least) => {
            const moved = handle === 0 ? [at, high] : handle === 1 ? [low, at] : [low, high];
            const [from, to] = moved.sort((a, b) => a - b);
            const end = Math.min(1, Math.max(to, from + least));

            return [
                round6(Math.min(from, end - least)),
                round6(end),
            ];
        };
        const [left, right] = edges(x, x + width, hx, fx, smallest[0]);
        const [top, bottom] = edges(y, y + height, hy, fy, smallest[1]);
        selectedShape().box = boxFrom([left, top], [right, bottom]);
    }

    function moveShape(view, drag, point) {
        const corners = drag.origin.points ?? [
            [drag.origin.box[0], drag.origin.box[1]],
            [drag.origin.box[0] + drag.origin.box[2], drag.origin.box[1] + drag.origin.box[3]],
        ];
        const delta = [0, 1].map((axis) => {
            const size = axis === 0 ? view.picture.width : view.picture.height;
            const values = corners.map((corner) => corner[axis]);

            return clamp(
                (point[axis] - drag.start[axis]) / (size * view.scale),
                -Math.min(...values),
                1 - Math.max(...values),
            );
        });
        const shifted = ([x, y]) => [
            round6(x + delta[0]),
            round6(y + delta[1]),
        ];
        const shape = selectedShape();
        if (shape.points) {
            shape.points = drag.origin.points.map(shifted);
        } else {
            const [x, y] = shifted(drag.origin.box);
            shape.box = [x, y, drag.origin.box[2], drag.origin.box[3]];
        }
    }

    function pointerUp(view, event) {
        const drag = state.drag;
        if (!drag || drag.view !== view) {
            return;
        }
        state.drag = null;
        view.box.style.cursor = cursorAt(view, local(view, event));
        if (drag.kind === "pan") {
            if (!drag.moved && drag.entry) {
                select(drag.entry.field, drag.entry.index);
                drawAll();
            } else if (!drag.moved && drag.click) {
                clickEmpty(view);
            }
            return;
        }
        if (drag.kind === "box") {
            const [x1, y1] = drag.start;
            const [x2, y2] = local(view, event);
            if (Math.abs(x2 - x1) < MIN_BOX || Math.abs(y2 - y1) < MIN_BOX) {
                deselect();
                draw(view);
                return;
            }
            addShape(drag.tool.field, {
                label: drag.tool.label,
                box: boxFrom(toFraction(view, drag.start), toFraction(view, [x2, y2])),
            });
            return;
        }
        if (drag.moved || drag.inserted) {
            commit();
            fieldChanged(state.selected.field);
        }
    }

    function clickEmpty(view) {
        if (state.selected) {
            deselect();
        } else if (state.pictures.length > 1) {
            enlarge(state.enlarged ? null : view.name);
        }
    }

    function cursorAt(view, point) {
        if (state.space) {
            return "grab";
        }
        if (state.drawing) {
            return "crosshair";
        }
        const hit = state.item.discarded ? null : hitTest(view, point);
        if (hit && !isFreeGround(hit)) {
            if (hit.kind === "handle") {
                return HANDLES[hit.handle][2];
            }

            return hit.kind === "point" ? "pointer" : "move";
        }
        if (toolOn(view)) {
            return "crosshair";
        }

        return hit ? "pointer" : "grab";
    }

    function startDrawing(view, tool, point) {
        state.drawing = {
            view,
            field: tool.field,
            label: tool.label,
            points: [],
            cursor: point,
        };
        state.selected = null;
        renderField(tool.field);
        addPoint(view, point);
    }

    function addPoint(view, point) {
        const drawing = state.drawing;
        const now = performance.now();
        const double = state.lastClick && now - state.lastClick.at < DOUBLE_CLICK_MS
            && distance(point, state.lastClick.point) < EDGE_REACH;
        state.lastClick = {
            at: now,
            point,
        };
        if (double && drawing.points.length > 1) {
            finishDrawing();
            return;
        }
        const corners = drawing.points.map((fraction) => toScreen(view, fraction));
        if (drawing.field.type === "polygon" && corners.length >= 3
            && distance(point, corners[0]) <= HANDLE_REACH) {
            finishDrawing();
            return;
        }
        const last = corners[corners.length - 1];
        if (!last || distance(point, last) >= DRAG_THRESHOLD) {
            drawing.points.push(toFraction(view, point));
        }
        draw(view);
    }

    function finishDrawing() {
        const { field, label, points } = state.drawing;
        if (points.length < (field.type === "polygon" ? 3 : 2)) {
            setAlert(t(`lb.tooFew.${field.type}`));
            return;
        }
        state.drawing = null;
        state.lastClick = null;
        addShape(field, {
            label,
            points,
        });
    }

    function svgNode(tag, attributes, text) {
        const node = document.createElementNS(SVG, tag);
        for (const [key, value] of Object.entries(attributes)) {
            node.setAttribute(key, String(value));
        }
        if (text !== undefined) {
            node.textContent = text;
        }

        return node;
    }

    function pathData(corners, closed) {
        const points = corners.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(" L ");

        return `M ${points}${closed ? " Z" : ""}`;
    }

    /** A dark underlay keeps every colour readable over a light photograph. */
    function strokeNodes(corners, closed, color, dashed) {
        const d = pathData(corners, closed);

        return [
            svgNode("path", {
                d,
                "fill": "none",
                "stroke": "rgba(0, 0, 0, 0.65)",
                "stroke-width": 5,
                "stroke-linejoin": "round",
            }),
            svgNode("path", {
                d,
                "fill": closed ? color : "none",
                "fill-opacity": 0.08,
                "stroke": color,
                "stroke-width": 2,
                "stroke-linejoin": "round",
                "stroke-dasharray": dashed ? "7 5" : "none",
            }),
        ];
    }

    /** Above the corner, or inside it for a corner at the top edge; an anchor panned out of view takes it along. */
    function labelNode([x, y], color, label, below) {
        return svgNode("text", {
            x: x + 2,
            y: below || (y >= 0 && y < 18) ? y + 16 : y - 6,
            fill: color,
        }, label);
    }

    function handleNode([x, y], active) {
        return svgNode("rect", {
            "x": x - 4.5,
            "y": y - 4.5,
            "width": 9,
            "height": 9,
            "rx": 2,
            "fill": active ? "#fff" : "#15191f",
            "stroke": "#fff",
            "stroke-width": 1.5,
        });
    }

    function shapeNodes(view, entry) {
        const { field, shape } = entry;
        const corners = outline(view, shape);
        const color = colorOf(field, shape.label);
        const selected = isSelected(entry);
        const nodes = [
            ...strokeNodes(corners, isClosed(field), color, shape.suggested),
            labelNode(corners[0], color, shape.label, false),
        ];
        if (!selected) {
            return nodes;
        }
        if (shape.points) {
            return [
                ...nodes,
                ...corners.map((corner, index) => handleNode(corner, state.selected.point === index)),
            ];
        }
        const [[left, top], , [right, bottom]] = corners;

        return [
            ...nodes,
            ...HANDLES.map(([hx, hy]) => handleNode([left + (right - left) * hx, top + (bottom - top) * hy], false)),
        ];
    }

    /** The blind answer and the model's side by side on the picture, in the two legend colours. */
    function compareNodes(view) {
        const nodes = [];
        for (const field of state.summary.task.fields) {
            if (field.image !== view.name || !isShapeField(field) || !isComparing(field)) {
                continue;
            }
            const { blind, model } = state.item.fields[field.id].differs;
            for (const [shapes, color, dashed] of [[blind, COMPARE.blind, false], [model, COMPARE.model, true]]) {
                for (const shape of shapes ?? []) {
                    const corners = outline(view, shape);
                    // The model's name sits under the corner, so two near-equal shapes stay readable.
                    nodes.push(
                        ...strokeNodes(corners, isClosed(field), color, dashed),
                        labelNode(corners[0], color, shape.label, dashed),
                    );
                }
            }
        }

        return nodes;
    }

    function drawingNodes(view) {
        const { drag, drawing } = state;
        if (drag?.kind === "box" && drag.view === view && drag.moved) {
            const [x1, y1] = drag.start;
            const [x2, y2] = drag.end;
            const corners = [[x1, y1], [x2, y1], [x2, y2], [x1, y2]].map((point) => (
                toScreen(view, toFraction(view, point))
            ));

            return strokeNodes(corners, true, colorOf(drag.tool.field, drag.tool.label), false);
        }
        if (drawing?.view !== view) {
            return [];
        }
        const corners = drawing.points.map((point) => toScreen(view, point));
        const color = colorOf(drawing.field, drawing.label);

        return [
            ...strokeNodes([...corners, drawing.cursor], false, color, false),
            labelNode(corners[0], color, drawing.label, false),
            ...corners.map((corner, index) => handleNode(corner, index === 0)),
        ];
    }

    function draw(view) {
        if (!state.item || !view.scale) {
            return;
        }
        view.svg.replaceChildren(
            ...compareNodes(view),
            ...shapesOn(view).flatMap((entry) => shapeNodes(view, entry)),
            ...drawingNodes(view),
        );
    }

    function drawAll() {
        state.pictures.forEach(draw);
    }

    // ---- Actions ---------------------------------------------------------------------------------------

    async function save() {
        const item = state.item;
        if (!item || state.busy) {
            return;
        }
        if (state.drawing) {
            finishDrawing();
            return;
        }
        if (item.discarded) {
            await move(1);
            return;
        }
        commit();
        const { values, missing, invalid } = pendingAnswer();
        if (missing.length || invalid.length) {
            refuse(invalid.length ? "lb.invalid" : "lb.missing", invalid.length ? invalid : missing);
            return;
        }
        if (!Object.keys(values).length) {
            await move(1);
            return;
        }
        await change("/api/answer", {
            id: item.id,
            values,
            blind: item.blind,
            seen: Object.fromEntries(Object.keys(values).map((id) => [id, item.fields[id].seq])),
        }, () => {
            forget(item.id);
            return move(1);
        });
    }

    function refuse(key, fields) {
        state.missing = new Set(fields.map((field) => field.id));
        state.nodes.fields.forEach((node, index) => node.classList.toggle(
            "is-missing",
            state.missing.has(state.summary.task.fields[index].id),
        ));
        setAlert(t(key, {
            fields: fields.map((field) => field.label).join(", "),
        }));
        focusField(state.summary.task.fields.indexOf(fields[0]));
    }

    /**
     * One write. `after` runs once it is stored, unless the user has gone elsewhere meanwhile; a refusal keeps
     * the input on screen.
     */
    async function change(path, body, after) {
        const request = state.request;
        const write = {
            task: taskId(),
            ...body,
        };
        let next = after;
        state.busy = true;
        try {
            setAlert("");
            setStatus(t("saving"));
            const result = await api(path, write);
            showSaved();
            if (state.summary?.task.id === write.task) {
                state.summary.counts = result.counts;
                state.summary.rev = result.rev;
                renderCounts();
            }
        } catch (error) {
            if (!(error instanceof ApiError)) {
                throw error;
            }
            next = await writeFailed(error, write, request, after);
        } finally {
            state.busy = false;
        }
        if (next && request === state.request) {
            await next();
        }
    }

    function showSaved() {
        setStatus(t("saved", {
            time: UI.formatClock(new Date()),
        }));
    }

    /** Reports a failed write; what it returns, if anything, is still to be done once the page is free again. */
    async function writeFailed(error, write, request, after) {
        const message = t("saveFailed", {
            error: error.message,
        });
        setStatus(message, true);
        if (request !== state.request) {
            return null;
        }
        setAlert(message);
        if (error.status !== 409) {
            return null;
        }
        let next = null;
        await reporting(async () => {
            const item = await api(itemPath(write.id));
            if (request === state.request) {
                next = () => settleConflict(item, write.values, after);
            }
        }, "saveFailed");

        return next;
    }

    /** Goes on from an answer refused because the stored `item` is no longer the one shown. */
    async function settleConflict(item, values, after) {
        const isStored = Object.entries(values).every(([id, value]) => (
            item.fields[id].status === "human" && canonical(item.fields[id].value) === canonical(value)
        ));
        if (isStored) {
            // Such as a repeated save whose first reply got lost.
            showSaved();
            await after();
            return;
        }
        setStatus("");
        if (item.blind !== state.item.blind) {
            // The draft was made for another question: with or without the suggestion in view.
            forget(item.id);
            leaveItem();
            mountItem(item);
            setAlert(t("lb.conflict"));
            return;
        }
        const { fields } = state.summary.task;
        const { elsewhere } = rebaseWork(item, values);
        const changed = fields.filter((field) => elsewhere.includes(field.id));
        leaveItem();
        mountItem(item, fields.indexOf(changed[0]));
        setAlert(t("lb.elsewhereAlert", {
            fields: changed.map((field) => field.label).join(", "),
        }));
    }

    async function discard() {
        const item = state.item;
        if (!item || state.busy || item.discarded) {
            return;
        }
        const note = state.nodes.note.value.trim();
        const task = taskId();
        await change("/api/discard", {
            id: item.id,
            note: note || undefined,
        }, () => {
            toast(t("lb.discardedToast", {
                id: item.id,
            }), () => change("/api/restore", {
                task,
                id: item.id,
            }, () => returnTo(item.id)));
            return move(1);
        });
    }

    async function restore() {
        const item = state.item;
        if (!item || state.busy || !item.discarded) {
            return;
        }
        const task = taskId();
        await change("/api/restore", {
            id: item.id,
        }, () => {
            toast(t("lb.restoredToast", {
                id: item.id,
            }), () => change("/api/discard", {
                task,
                id: item.id,
            }, () => returnTo(item.id)));
            return returnTo(item.id);
        });
    }

    async function returnTo(id) {
        const index = state.list.findIndex((entry) => entry.id === id);
        state.index = index;
        await showItem(id);
    }

    async function finish() {
        await reporting(async () => {
            const { rev } = await api("/api/send", {
                task: taskId(),
            });
            state.summary.rev = rev;
            setStatus(t("lb.finished"));
            toast(t("lb.finished"));
        }, "saveFailed");
    }

    function hideToast() {
        clearTimeout(toastTimer);
        toastTask = null;
        document.getElementById("toast").hidden = true;
    }

    /** Shows `text` until its time is up or the task it speaks about is left. */
    function toast(text, undo) {
        const node = document.getElementById("toast");
        node.replaceChildren(h("span", {
            text,
        }), ...(undo ? [h("button", {
            type: "button",
            class: "rv-button",
            onclick: () => {
                if (!state.busy) {
                    hideToast();
                    undo();
                }
            },
        }, t("lb.undo"))] : []));
        node.hidden = false;
        toastTask = taskId();
        clearTimeout(toastTimer);
        toastTimer = setTimeout(hideToast, TOAST_MS);
    }

    // ---- Keys ------------------------------------------------------------------------------------------

    function showHelp() {
        const dialog = document.getElementById("help");
        if (dialog.open) {
            dialog.close();
            return;
        }
        const rows = [
            [["Enter"], "lb.key.save"],
            [["←", "→"], "lb.key.move"],
            [["↑", "↓"], "lb.key.fields"],
            [["Tab"], "lb.key.tab"],
            [["1 … 9"], "lb.key.option"],
            [["U"], "lb.key.unsure"],
            [["N"], "lb.key.none"],
            [["B", "L", "P"], "lb.key.tool"],
            [["Delete", "⌫"], "lb.key.remove"],
            [[`Alt + ${t("lb.click")}`], "lb.key.alt"],
            [["⌘/Ctrl + Z"], "lb.key.undo"],
            [["F"], "lb.key.enlarge"],
            [[t("lb.wheel"), "+", "-", "0"], "lb.key.zoom"],
            [[`Space + ${t("lb.drag")}`, t("lb.middle")], "lb.key.pan"],
            [["D"], "lb.key.discard"],
            [["Esc"], "lb.key.escape"],
            [["?"], "lb.key.help"],
        ];
        dialog.replaceChildren(h("h2", {
            text: t("lb.helpTitle"),
        }), h("dl", null, rows.map(([keys, key]) => [
            h("dt", null, keys.map((name) => h("kbd", {
                text: name,
            }))),
            h("dd", {
                text: t(key),
            }),
        ])), h("button", {
            type: "button",
            class: "rv-button",
            onclick: () => dialog.close(),
        }, t("close")));
        dialog.showModal();
    }

    function escapeKey() {
        if (state.drawing) {
            state.drawing = null;
            drawAll();
        } else if (state.tool) {
            stopTool(state.tool.field);
        } else if (state.selected) {
            deselect();
        } else if (state.enlarged) {
            enlarge(null);
        }
    }

    function pickOption(number) {
        const field = currentField();
        if (field.type === "boolean") {
            if (number <= 2) {
                setValue(field, number === 1);
            }
            return;
        }
        const option = field.options?.[number - 1];
        if (option === undefined) {
            return;
        }
        if (field.type === "choice") {
            setValue(field, option);
        } else if (field.type === "multi") {
            toggleOption(field, option);
        } else if (!isComparing(field)) {
            pickLabel(field, option);
        }
    }

    /**
     * The keys that change the item; none of them apply to a discarded one. A key that answers a yes/no or choice
     * field moves on to the next field: whoever types "1 3" for two fields must not overwrite the first with the 3.
     */
    function editKey(key) {
        const field = currentField();
        const answersInOneKey = field.type === "boolean" || field.type === "choice";
        if (/^[1-9]$/.test(key)) {
            pickOption(Number(key));
            if (answersInOneKey && Number(key) <= (field.options?.length ?? 2)) {
                fieldStep(1);
            }
        } else if (key === "u") {
            setValue(field, null);
            if (answersInOneKey) {
                fieldStep(1);
            }
        } else if (key === "n" && (field.type === "multi" || isShapeField(field))) {
            setValue(field, []);
        } else if (Object.hasOwn(SHAPE_KEYS, key)) {
            toolKey(SHAPE_KEYS[key]);
        } else if (key === "Delete" || key === "Backspace") {
            removeSelected();
        }
    }

    function typingKey(event) {
        const target = event.target;
        if (event.key === "Escape") {
            event.preventDefault();
            target.blur();
        } else if (event.key === "Enter" && !event.isComposing && !event.repeat) {
            event.preventDefault();
            if (target === state.nodes.note) {
                discard();
            } else {
                save();
            }
        } else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && target !== state.nodes.note) {
            event.preventDefault();
            fieldStep(event.key === "ArrowUp" ? -1 : 1);
        }
    }

    /** Whether `key` starts a number in `field`; `0` and `-` zoom on every other field. */
    function isNumberKey(field, key) {
        return field.type === "number" && (/^[0-9.,]$/.test(key) || (key === "-" && (field.min ?? -1) < 0));
    }

    // ---- Keys that come too early ----------------------------------------------------------------------

    /**
     * Whether a key that enters, saves or discards something must be ignored, which this also records and
     * explains. A key pressed while an item loads was not aimed at what appears next, so it is ignored together
     * with everything up to its Enter: a remaining half would store an answer nobody gave. Enter and D wait until
     * the item was there to be looked at, and what is typed right after a refused one is ignored with it.
     */
    function isTooEarly(event) {
        const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
        const typing = event.target.matches("input");
        const isEnter = key === "Enter" && !event.target.closest("button, a, summary");
        const ends = isEnter || (key === "d" && !typing);
        const answers = ANSWER_KEY.test(key) && event.target !== state.nodes.note;
        const loading = state.loading || (state.busy && state.item !== null);
        if (!loading && (!state.item || key === "Escape" || key === "ArrowLeft" || key === "ArrowRight")) {
            if (state.skip) {
                state.skip = null;
                setAlert("");
            }
            return false;
        }
        if (!ends && !answers) {
            return false;
        }
        const { skip } = state;
        const early = loading || event.timeStamp < state.mountedAt
            || (skip !== null && (skip.owed || event.timeStamp - skip.at < BURST_MS));
        const refused = ends && !(isEnter && state.drawing) && !isReady(event);
        if (event.repeat) {
            return early;
        }
        if (early || refused) {
            state.skip = {
                at: event.timeStamp,
                owed: answers,
            };
            if (!loading) {
                explainSkip();
            }
            return true;
        }
        state.skip = null;

        return false;
    }

    function explainSkip() {
        setAlert(t(state.skip.owed ? "lb.keysIgnored" : "lb.tooEarly"));
    }

    function fieldStep(delta) {
        const next = state.field + delta;
        if (next >= 0 && next < state.nodes.fields.length) {
            focusField(next);
        }
    }

    function itemKey(event) {
        const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
        const onControl = event.target.closest("button, a, summary");
        if (key === "Enter") {
            // A focused button keeps its own Enter, but a held one must not press it on item after item.
            if (event.repeat || !onControl) {
                event.preventDefault();
            }
            if (!event.repeat && !onControl) {
                save();
            }
        } else if (!onControl && !state.item.discarded && isNumberKey(currentField(), key)) {
            if (event.repeat) {
                event.preventDefault();
            } else {
                // The browser then types the key into the input, over the selected text.
                focusField(state.field);
            }
        } else if (key === " ") {
            if (!onControl) {
                event.preventDefault();
                state.space = true;
            }
        } else if (key === "ArrowLeft" || key === "ArrowRight") {
            event.preventDefault();
            move(key === "ArrowLeft" ? -1 : 1);
        } else if (key === "ArrowUp" || key === "ArrowDown") {
            event.preventDefault();
            fieldStep(key === "ArrowUp" ? -1 : 1);
        } else if (key === "Escape") {
            escapeKey();
        } else if (key === "+" || key === "=") {
            zoomKey(1.4);
        } else if (key === "-" || key === "_") {
            zoomKey(1 / 1.4);
        } else if (key === "0") {
            zoomKey(null);
        } else if (key === "f") {
            enlargeKey();
        } else if (key === "d") {
            if (!event.repeat) {
                discard();
            }
        } else if (!state.item.discarded && (!event.repeat || key === "Delete" || key === "Backspace")) {
            editKey(key);
        }
    }

    document.addEventListener("keydown", (event) => {
        const dialog = document.getElementById("help");
        if (dialog.open) {
            if (event.key === "?") {
                dialog.close();
            }
            return;
        }
        if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing && isTooEarly(event)) {
            event.preventDefault();
            return;
        }
        if (event.target.matches("input, textarea")) {
            if (state.item) {
                typingKey(event);
            }
            return;
        }
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
            if (state.item && !state.item.discarded) {
                event.preventDefault();
                stepHistory(event.shiftKey ? 1 : -1);
            }
            return;
        }
        if (event.metaKey || event.ctrlKey || event.altKey) {
            return;
        }
        if (event.key === "?") {
            showHelp();
        } else if (state.item) {
            itemKey(event);
        } else if (state.view === "end" && event.key === "ArrowLeft") {
            move(-1);
        }
    });

    document.addEventListener("keyup", (event) => {
        if (event.key === " ") {
            state.space = false;
        }
    });
    window.addEventListener("blur", () => {
        state.space = false;
    });

    // A mouse click leaves no focus behind, so Space and Enter keep their page meaning afterwards.
    document.addEventListener("click", (event) => {
        if (event.detail > 0) {
            document.activeElement?.closest("button")?.blur();
        }
    });

    // Whoever takes the mouse has seen the screen, so keys count again.
    document.addEventListener("pointerdown", () => {
        state.skip = null;
    }, true);

    // ---- Sync ------------------------------------------------------------------------------------------

    async function refreshCounts() {
        if (state.view === "list") {
            const tasks = await api("/api/tasks");
            if (JSON.stringify(tasks) !== JSON.stringify(state.tasks)) {
                state.tasks = tasks;
                showTaskList();
            }
            return;
        }
        const request = state.request;
        const summary = await api(`/api/task?${new URLSearchParams({
            task: taskId(),
        })}`);
        if (request !== state.request || state.busy || summary.rev === state.summary.rev) {
            return;
        }
        // Only the numbers move: the item being edited is never replaced under the user.
        state.summary = {
            ...state.summary,
            counts: summary.counts,
            rev: summary.rev,
        };
        renderCounts();
        if (state.view === "end" && state.withheld && summary.counts.differs !== null) {
            await openList("differs", null);
        } else if (state.view === "end") {
            renderEnd();
        }
    }

    async function poll() {
        clearTimeout(pollTimer);
        if (!document.hidden) {
            if (state.stalled) {
                const id = readHash().id;
                state.stalled = false;
                if (state.summary && id && !state.item) {
                    await showItem(id);
                } else {
                    await route();
                }
            } else if (state.view !== "boot" && !state.busy) {
                await reporting(refreshCounts);
            }
        }
        clearTimeout(pollTimer);
        pollTimer = setTimeout(poll, POLL_MS);
    }

    document.getElementById("finish").addEventListener("click", finish);
    document.getElementById("help-button").addEventListener("click", showHelp);
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) {
            poll();
        }
    });
    window.addEventListener("hashchange", () => {
        if (location.hash !== state.hash) {
            route();
        }
    });

    route().finally(() => {
        pollTimer = setTimeout(poll, POLL_MS);
    });
})();
