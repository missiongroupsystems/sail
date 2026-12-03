import type { Principal } from "../auth/principal.js";

/**
 * A brand's logo as an agent is given it. A data URL's bytes would fill an agent's context, so an agent gets an
 * https address only; `has_logo` says whether there is a logo at all. Every other principal gets the logo as stored.
 */
export const logoFor = (p: Pick<Principal, "type">, url: string | null): string | null => (p.type === "agent" && !url?.startsWith("https://") ? null : url);
