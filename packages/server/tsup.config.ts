import { copyFileSync } from "node:fs";
import { defineConfig } from "tsup";

export default defineConfig(({ outDir = "dist" }) => ({
  // The card-terminal simulator is built too, so an image can run it next to the API for a demo (examples/preview).
  entry: { index: "src/index.ts", migrate: "src/db/migrate-cli.ts", "payment-simulator": "scripts/payment-simulator.ts" },
  format: ["esm"],
  target: "node22",
  platform: "node",
  sourcemap: true,
  clean: true,
  splitting: false,
  // Bundle the workspace package so the image needs no TypeScript at runtime.
  noExternal: ["@sail/shared"],
  // The PDFs' CJK face is a file the bundle reads when a document needs it (src/lib/pdf-text.ts), with its licence.
  onSuccess: async () => {
    for (const f of ["pdf-cjk-font.ttf.br", "pdf-cjk-font.LICENSE"]) copyFileSync(`src/lib/${f}`, `${outDir}/${f}`);
  },
}));
