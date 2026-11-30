# Patches

`pnpm` applies these to the installed packages (`pnpm.patchedDependencies` in the root `package.json`).

## `next@15.5.29.patch`

- **Google font loader** (`dist/compiled/@next/font/dist/google/loader.js`): Google can answer with extensionless
  `/l/font?kit=…` URLs; the loader takes WOFF2 for those, as Next.js 16 does.
- **React's `useId` during hydration** (`dist/compiled/react-dom*/cjs/react-dom-*.js`): the React that Next 15.5
  bundles (19.2.0 canary) clears a fiber's `Forked` flag when it resets the fiber to replay it after a suspension. A
  lazy element from the streamed server payload that suspends while hydrating and is replayed then loses its place in
  the `useId` tree, so every id under it differs from the server HTML ("A tree hydrated but some attributes of the
  server rendered HTML didn't match", react-aria ids). React fixed this by adding `Forked` to `StaticMask`
  (`packages/react-reconciler/src/ReactFiberFlags.js`; react-dom 19.3 has it). The patch makes the same change to the
  inlined mask: `StaticMask` `65011712` → `66060288` and `StaticMask | Placement` `65011714` → `66060290` (`Forked` is
  `1048576` in this build). Drop it when Next bundles a React with the fix.
- **React's hydration cursor on a replayed element** (the same files, `replayBeginWork`, `case 5`): when a host
  element suspends on its children while hydrating (a lazy element from the streamed server payload whose chunk has
  not run yet) and is replayed once they resolve, this React claims the element again from a cursor already on its
  first child. The back office's `<main>` holds the layout router, whose props name `app/(backoffice)/error.tsx`, a
  chunk of its own; when that chunk runs while React waits on `<main>`, React finds the page's `<header>` where it
  expects `<main>` ("Hydration failed because the server rendered HTML didn't match the client", or "Minified React
  error #418" with `HTML` in a production build) and renders the whole page again on the client. It depends on the
  order the page's chunks arrive in, so it struck at random. The patch adds the reset React 19.3 makes there (the
  installed react-dom 19.3.1 has it, word for word): the cursor goes back to the element itself before it is claimed
  again. `packages/e2e/tests/hydration-replay.spec.ts` runs that chunk at that moment; `react-patch.spec.ts` checks
  the patched code is installed. Drop it with the first change.
