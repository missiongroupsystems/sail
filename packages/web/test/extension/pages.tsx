import type { ExtensionPages } from "../../src/extensions/types";
import Page from "./Page";
import TilePrices from "./TilePrices";

const pages: ExtensionPages = { open: Page, managers: Page, "admins/only": Page, "finance/only": Page, "tile-prices": TilePrices };
export default pages;
