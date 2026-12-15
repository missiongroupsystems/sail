export const dynamic = "force-static";

/** The home-screen icon: the three-point sail on charcoal. */
export function GET(): Response {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="112" fill="#0d0d0d"/><path d="M118 392 236.5 149.6V392Z" fill="#ffffff"/><path d="M275.5 149.6 394 392H275.5Z" fill="#ffffff"/></svg>`;
  return new Response(svg, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" } });
}
