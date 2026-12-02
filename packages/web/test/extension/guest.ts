import type { GuestExtensions } from "../../../guest/src/extensions/types";

/** The brand's icon: a blue square, as a data URL so both apps serve it without a file (an absolute URL, as types.ts allows). */
export const HARBOUR_ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA1MTIgNTEyIj48cmVjdCB3aWR0aD0iNTEyIiBoZWlnaHQ9IjUxMiIgcng9IjExMiIgZmlsbD0iIzFkNGU4OSIvPjwvc3ZnPg==";

/** What the guest app reads from this downstream build: the brand's name and icon, and nothing else (index reuses it). */
const guest: GuestExtensions = { brand: { name: "Harbour", icon: HARBOUR_ICON } };
export default guest;
