import { Star } from "lucide-react";
import type { Extensions } from "../../src/extensions/types";

/** The brand's icon: a blue square, as a data URL so both apps serve it without a file (an absolute URL, as types.ts allows). */
export const HARBOUR_ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA1MTIgNTEyIj48cmVjdCB3aWR0aD0iNTEyIiBoZWlnaHQ9IjUxMiIgcng9IjExMiIgZmlsbD0iIzFkNGU4OSIvPjwvc3ZnPg==";

/** A downstream build's extensions, for the web unit tests and builds (SAIL_EXTENSIONS=test/extension). */
const extensions: Extensions = {
  nav: [
    { href: "/x/open", label: "Open", icon: Star },
    { href: "/x/managers", label: "Managers", icon: Star },
    // Found by its page despite the trailing slash and query.
    { href: "/x/admins/only/?tab=week", label: "Admins", icon: Star },
  ],
  pages: {
    open: { minRole: "server" },
    managers: { minRole: "manager" },
    "admins/only": { minRole: "admin" },
    // No rail section: reached by a link only, and still gated.
    "finance/only": { minRole: "finance" },
    // Tiles with long prices, measured by tests/tile-prices.extension.spec.ts.
    "tile-prices": { minRole: "server" },
  },
  brand: { name: "Harbour", mark: ({ size }) => <svg width={size} height={size} />, icon: HARBOUR_ICON },
};
export default extensions;
