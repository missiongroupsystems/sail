/**
 * Paints the station's own theme from the first frame. The root layout puts the back office's choice (its cookie) on
 * <html>; a POS or kitchen display in the same browser would show that for a frame until `useThemeScheduler` runs.
 * This runs before first paint and reads the POS store (`sail.pos.theme`, state/ui.ts): Service sets it, anything else
 * starts on Day (Auto is then left to the scheduler).
 */
const SCRIPT = `try{var s=JSON.parse(localStorage.getItem("sail.pos.theme")||"null");if(s&&s.state&&s.state.mode==="service")document.documentElement.dataset.theme="service";else delete document.documentElement.dataset.theme}catch(e){delete document.documentElement.dataset.theme}`;

export function StationThemeScript() {
  return <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />;
}
