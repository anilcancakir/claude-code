// review-ui.ts imports these with `with { type: "text" }`, which Bun inlines as strings; bun-types has no
// declaration for a text-imported stylesheet or script, so the two are declared here.
declare module "*.css" {
    const text: string;
    export default text;
}

declare module "*/review-ui/common.js" {
    const text: string;
    export default text;
}
