import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The app's own "@/" imports (tsconfig paths) and React's automatic JSX (tsconfig keeps JSX for Next), so a test can
// render a component.
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  esbuild: { jsx: "automatic" },
});
