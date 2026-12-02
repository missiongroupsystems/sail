import guest from "@sail/extensions/guest";
import { initialIcon } from "@sail/ui/initial-icon";
import { brandIcon, INITIAL_ICON_PATH } from "@/lib/icons";

export const dynamic = "force-static";

/** The icon of a downstream brand that names none of its own: its initial (lib/icons.ts). Stock Sail serves nothing here. */
export function GET(): Response {
  if (!guest.brand || brandIcon(guest.brand) !== INITIAL_ICON_PATH) return new Response(null, { status: 404 });
  return new Response(initialIcon(guest.brand.name), { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=3600" } });
}
