import type { NextConfig } from "next";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// A downstream build points SAIL_EXTENSIONS at its own folder (docs/extensions.md). A relative path is read from the web
// app's folder (packages/web), as the web app reads it, so one value builds both apps; an absolute path is kept. The
// guest app reads only the folder's `guest` module (src/extensions/types.ts). Stock Sail adds nothing.
const extensions = process.env.SAIL_EXTENSIONS ? resolve(here, "../web", process.env.SAIL_EXTENSIONS) : resolve(here, "src/extensions/none");
// The module is swapped by a webpack plugin (below), which Turbopack does not run: it would build stock Sail.
if (process.env.SAIL_EXTENSIONS && process.env.TURBOPACK) throw new Error("SAIL_EXTENSIONS needs the webpack build: run next without --turbopack");
// Without its own module a downstream brand would be shown as Sail's sail on customers' phones: stop the build instead.
if (process.env.SAIL_EXTENSIONS && ![".ts", ".tsx", ".js", ".jsx", ".mjs"].some((ext) => existsSync(`${extensions}/guest${ext}`))) {
  throw new Error(`SAIL_EXTENSIONS: ${extensions} has no guest module (guest.ts) with the brand for the guest app; see docs/extensions.md`);
}

const config: NextConfig = {
  reactStrictMode: true,
  // The ui and shared packages export TypeScript source.
  transpilePackages: ["@sail/shared", "@sail/ui"],
  poweredByHeader: false,
  // Metadata in the head before the body for every request, as Next does for bots, instead of streamed into the
  // body: a streamed segment that arrives after React has rendered the metadata itself adds the icon and manifest
  // links a second time (packages/e2e/tests/head-links.extension.spec.ts). Every page's metadata is static, so the
  // head waits on nothing. The head is sent before any of the body for every request: a generateMetadata that waits on
  // the register would hold up the first byte of the page.
  htmlLimitedBots: /.*/,
  // The extension end-to-end run builds the guest app with the test extension into its own directory, as the web app's.
  distDir: process.env.SAIL_GUEST_DIST_DIR || ".next",
  webpack: (webpackConfig, { webpack }) => {
    // @sail/shared imports its own modules as "./money.js" (ESM style, resolved by tsc to .ts);
    // webpack needs the same extension alias.
    webpackConfig.resolve ??= {};
    webpackConfig.resolve.extensionAlias = {
      ...webpackConfig.resolve.extensionAlias,
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
    };
    // Replaced before resolution: tsconfig's path for @sail/extensions/guest (stock) would win over a resolve alias.
    webpackConfig.plugins.push(new webpack.NormalModuleReplacementPlugin(/^@sail\/extensions\/guest$/, `${extensions}/guest`));
    // "@/" is the guest app's own src, not the web app's: a downstream module that imports through it stops the build.
    webpackConfig.plugins.push(new webpack.NormalModuleReplacementPlugin(/^@\//, (resource: { request: string; context: string }) => {
      const from = relative(extensions, resource.context);
      if (process.env.SAIL_EXTENSIONS && !from.startsWith("..") && !isAbsolute(from)) {
        throw new Error(`${resource.context}: a downstream module cannot import "${resource.request}" in the guest app ("@/" is the guest app's own src); import by relative path or from a package (docs/extensions.md)`);
      }
    }));
    return webpackConfig;
  },
};

export default config;
