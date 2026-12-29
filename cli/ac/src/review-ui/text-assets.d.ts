// review-ui.ts and label-ui.ts import these with `with { type: "text" }`, which Bun inlines as strings;
// bun-types has no declaration for a text-imported stylesheet or script, so they are declared here.
declare module "*.css" {
    const text: string;
    export default text;
}

declare module "*/review-ui/common.js" {
    const text: string;
    export default text;
}

declare module "*/review-ui/demo.js" {
    const text: string;
    export default text;
}

declare module "*/label-ui/label.js" {
    const text: string;
    export default text;
}
