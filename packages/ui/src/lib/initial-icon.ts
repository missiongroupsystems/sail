/**
 * A neutral icon with the name's first letter: the browser-tab and home-screen icon of a downstream brand that names no
 * icon of its own, in the web app and the guest app alike (as the web app's collapsed rail shows a brand without a mark).
 */
export function initialIcon(name: string): string {
  const letter = (Array.from(name.trim())[0] ?? "?").toUpperCase().replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="112" fill="#0d0d0d"/><text x="256" y="256" dy="0.35em" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="300" font-weight="600" fill="#ffffff">${letter}</text></svg>`;
}
