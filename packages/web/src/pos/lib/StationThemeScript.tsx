/**
 * Paints the station's own theme from the first frame. The root layout puts the back office's choice (its cookie) on
 * <html>; a POS or kitchen display in the same browser would show that for a frame until `useThemeScheduler` runs.
 * This reads the POS store (`sail.pos.theme`, state/ui.ts) on /pos and /kds: Service sets it, anything else starts on
 * Day (Auto is then left to the scheduler). A customer display (/customer) wears its brand, so it always starts on Day.
 * It sits in the root layout's <head>, not in the (pos) and (kds) layouts: there it ran after <body> had begun, and the
 * browser could paint the back office's theme first (the parser yields mid-document, or holds the script until the
 * stylesheet before it has loaded). In <head> it runs before there is any body to paint.
 */
const SCRIPT = `if(/^\\/(pos|kds|customer)(\\/|$)/.test(location.pathname))try{var s=JSON.parse(localStorage.getItem("sail.pos.theme")||"null");if(s&&s.state&&s.state.mode==="service"&&!/^\\/customer/.test(location.pathname))document.documentElement.dataset.theme="service";else delete document.documentElement.dataset.theme}catch(e){delete document.documentElement.dataset.theme}`;

export function StationThemeScript() {
  return <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />;
}
