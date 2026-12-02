import type { NextConfig } from "next";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// A downstream build points SAIL_EXTENSIONS at its own folder, as for the web app (packages/web/next.config.ts), relative
// to this folder or absolute; the guest app reads only its brand's icon (src/extensions/none). Stock Sail adds nothing.
const extensions = resolve(dirname(fileURLToPath(import.meta.url)), process.env.SAIL_EXTENSIONS || "src/extensions/none");
// The module is swapped by a webpack plugin (below), which Turbopack does not run: it would build stock Sail.
if (process.env.SAIL_EXTENSIONS && process.env.TURBOPACK) throw new Error("SAIL_EXTENSIONS needs the webpack build: run next without --turbopack");

const config: NextConfig = {
  reactStrictMode: true,
  // The ui and shared packages export TypeScript source.
  transpilePackages: ["@sail/shared", "@sail/ui"],
  poweredByHeader: false,
  // Metadata in the head before the body for every request, as Next does for bots, instead of streamed into the
  // body: a streamed segment that arrives after React has rendered the metadata itself adds the icon and manifest
  // links a second time (packages/e2e/tests/head-links.extension.spec.ts). Every page's metadata is static, so the
  // head waits on nothing.
  htmlLimitedBots: /.*/,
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
    return webpackConfig;
  },
};

export default config;
