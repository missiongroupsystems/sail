/**
 * Paints the System theme from the first frame. The server cannot know whether the device is dark, so it marks <html>
 * with the choice and this sets Dark in <head>, before there is any body to paint. From then on the user menu follows
 * the device (`UserMenu`).
 */
const SCRIPT = `if(document.documentElement.dataset.themeChoice==="system"&&matchMedia("(prefers-color-scheme: dark)").matches)document.documentElement.dataset.theme="service"`;

export function SystemThemeScript() {
  return <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />;
}
