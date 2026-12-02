import type { Extensions } from "../../src/extensions/types";
import guest from "./guest";
import Mark from "./Mark";

/**
 * A second downstream build: a brand with a client mark and no icon of its own, so both apps show its initial
 * (SAIL_EXTENSIONS=test/extension-initial).
 */
const extensions: Extensions = { brand: { ...guest.brand!, mark: Mark } };
export default extensions;
