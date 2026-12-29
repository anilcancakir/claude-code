import hubPage from "./review-ui/hub.html" with { type: "text" };
import reviewPage from "./review-ui/review.html" with { type: "text" };
import commonScript from "./review-ui/common.js" with { type: "text" };
import demoScript from "./review-ui/demo.js" with { type: "text" };
import appStyles from "./review-ui/app.css" with { type: "text" };

const HTML_TYPE: string = "text/html; charset=utf-8";

/** Static review UI keyed by request path; the server answers these paths before anything else. */
export const REVIEW_UI_ASSETS: ReadonlyMap<string, { readonly body: string; readonly type: string }> = new Map([
    // bun-types declares every *.html import as an HTMLBundle; the text attribute makes it a string at runtime.
    [
        "/",
        {
            body: hubPage as unknown as string,
            type: HTML_TYPE,
        },
    ],
    [
        "/review",
        {
            body: reviewPage as unknown as string,
            type: HTML_TYPE,
        },
    ],
    [
        "/ui/common.js",
        {
            body: commonScript,
            type: "text/javascript; charset=utf-8",
        },
    ],
    [
        "/ui/demo.js",
        {
            body: demoScript,
            type: "text/javascript; charset=utf-8",
        },
    ],
    [
        "/ui/app.css",
        {
            body: appStyles,
            type: "text/css; charset=utf-8",
        },
    ],
    // Both pages load data.js first; served live it defines nothing, so the page talks to the API. A static
    // export writes its own data.js that sets window.REVIEW_STATIC instead.
    [
        "/data.js",
        {
            body: "",
            type: "text/javascript; charset=utf-8",
        },
    ],
]);
