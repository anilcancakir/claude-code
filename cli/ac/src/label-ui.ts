import labelScript from "./label-ui/label.js" with { type: "text" };
import labelPage from "./label-ui/label.html" with { type: "text" };
import labelStyles from "./label-ui/label.css" with { type: "text" };
import appStyles from "./review-ui/app.css" with { type: "text" };
import commonScript from "./review-ui/common.js" with { type: "text" };

const SCRIPT_TYPE = "text/javascript; charset=utf-8";
const STYLE_TYPE = "text/css; charset=utf-8";

/** Static labelling UI keyed by request path; the server answers these paths before anything else. */
export const LABEL_UI_ASSETS: ReadonlyMap<string, { readonly body: string; readonly type: string }> = new Map([
    [
        "/",
        {
            // bun-types declares every *.html import as an HTMLBundle; the text attribute makes it a string.
            body: labelPage as unknown as string,
            type: "text/html; charset=utf-8",
        },
    ],
    // The tokens, component classes and helpers are the review hub's own files, so the pages stay siblings.
    [
        "/ui/common.js",
        {
            body: commonScript,
            type: SCRIPT_TYPE,
        },
    ],
    [
        "/ui/app.css",
        {
            body: appStyles,
            type: STYLE_TYPE,
        },
    ],
    [
        "/ui/label.js",
        {
            body: labelScript,
            type: SCRIPT_TYPE,
        },
    ],
    [
        "/ui/label.css",
        {
            body: labelStyles,
            type: STYLE_TYPE,
        },
    ],
]);
