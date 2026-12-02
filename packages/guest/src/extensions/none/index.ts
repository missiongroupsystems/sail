/**
 * What the guest app reads from a downstream build's extensions (SAIL_EXTENSIONS, next.config.ts): the brand's icon and
 * nothing else. The folder is the web app's (packages/web/src/extensions/types.ts); stock Sail uses this empty one.
 */
export type GuestExtensions = { brand?: { icon?: string } };

/** Stock Sail: nothing added. */
const extensions: GuestExtensions = {};
export default extensions;
