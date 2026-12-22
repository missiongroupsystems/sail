import type { NextConfig } from "next";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// A downstream build points SAIL_EXTENSIONS at its own folder (src/extensions/types.ts), relative to this folder or
// absolute; stock Sail adds nothing. postcss.config.mjs reads the same setting.
const extensions = resolve(dirname(fileURLToPath(import.meta.url)), process.env.SAIL_EXTENSIONS || "src/extensions/none");
// The modules are swapped by a webpack plugin (below), which Turbopack does not run: it would build stock Sail.
if (process.env.SAIL_EXTENSIONS && process.env.TURBOPACK) throw new Error("SAIL_EXTENSIONS needs the webpack build: run next without --turbopack");

const config: NextConfig = {
  reactStrictMode: true,
  // Both workspace packages export TypeScript source.
  transpilePackages: ["@sail/shared", "@sail/ui"],
  poweredByHeader: false,
  // Metadata in the head before the body for every request, as Next does for bots, instead of streamed into the
  // body: a streamed segment that arrives after React has rendered the metadata itself adds the icon and manifest
  // links a second time (packages/e2e/tests/head-links.extension.spec.ts). Every page's metadata is static, so the
  // head waits on nothing. The head is sent before any of the body for every request: a generateMetadata that waits on
  // the register would hold up the first byte of the page.
  htmlLimitedBots: /.*/,
  // A section the rail links to opens on its first tab. The server answers the address itself with the redirect, before
  // any render: a redirect() in the section's page reached the browser as a page that then replaced itself, a second
  // navigation that landed after any newer one, so a link pressed while the section loaded was undone.
  redirects: async () => [
    { source: "/menu", destination: "/menu/products", permanent: false },
    { source: "/pricing", destination: "/pricing/rules", permanent: false },
    { source: "/printing", destination: "/printing/printers", permanent: false },
    { source: "/settings", destination: "/settings/outlets", permanent: false },
  ],
  // forbidden(): a page the person's role may not read shows a refusal (app/(backoffice)/forbidden.tsx), not a 500.
  experimental: { authInterrupts: true },
  // The end-to-end run starts a second back office for first-run setup; it builds into its own directory.
  distDir: process.env.SAIL_WEB_DIST_DIR || ".next",
  // Development server only: keep every compiled page for an hour instead of the last five for a minute. A walk through
  // the back office's ~30 pages otherwise recompiled each page on every visit, which made each visit take seconds and
  // grew the server past 8 GB until it was killed (the end-to-end run's role walks, CI).
  onDemandEntries: { maxInactiveAge: 60 * 60 * 1000, pagesBufferLength: 100 },
  webpack: (webpackConfig, { webpack }) => {
    // @sail/shared imports its own modules as "./money.js" (ESM style, resolved by tsc to .ts);
    // webpack needs the same extension alias.
    webpackConfig.resolve ??= {};
    webpackConfig.resolve.extensionAlias = {
      ...webpackConfig.resolve.extensionAlias,
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
    };
    // Replaced before resolution: tsconfig's path for @sail/extensions (stock) would win over a resolve alias.
    webpackConfig.plugins.push(new webpack.NormalModuleReplacementPlugin(/^@sail\/extensions$/, `${extensions}/index`));
    webpackConfig.plugins.push(new webpack.NormalModuleReplacementPlugin(/^@sail\/extensions\/pages$/, `${extensions}/pages`));
    return webpackConfig;
  },
};

export default config;
