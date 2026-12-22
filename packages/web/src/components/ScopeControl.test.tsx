import { mount, settle } from "../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Brand, Outlet } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { ScopeControl } from "./ScopeControl";
import { ScopeStateProvider, useScopeState } from "./ScopeState";

/** A link's scope is saved through the same queue as a choice: a choice made before it lands is the one that stays. */

const brands = [{ id: "b-1", name: "First" }, { id: "b-2", name: "Second" }] as unknown as Brand[];
const outlets = [
  { id: "x", name: "X", archived: false, brand_id: "b-2" },
  { id: "y", name: "Y", archived: false, brand_id: "b-2" },
] as unknown as Outlet[];
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };

test("a link's scope and a choice made before it is saved are saved one after the other, the choice last", async () => {
  // POST /api/prefs, answered by hand.
  const posts: { outletId: string; answer: () => void }[] = [];
  let inFlight = 0;
  let mostInFlight = 0;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const { scope } = JSON.parse(String(init?.body)) as { scope: Scope };
    inFlight += 1;
    mostInFlight = Math.max(mostInFlight, inFlight);
    await new Promise<void>((answer) => posts.push({ outletId: scope.outletId!, answer }));
    inFlight -= 1;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  let choose: ((next: Scope) => void) | undefined;
  function Chooser() {
    choose = useScopeState()?.choose;
    return null;
  }
  const linked: Scope = { brandId: "b-2", outletId: "x" };
  await mount(
    <AppRouterContext.Provider value={router as never}>
      <ScopeStateProvider scope={linked} chosenAt={0} followed>
        <ScopeControl merchantName="Demo" brands={brands} outlets={outlets} scope={linked} followed />
        <Chooser />
      </ScopeStateProvider>
    </AppRouterContext.Provider>,
  );
  await settle();
  assert.deepEqual(posts.map((p) => p.outletId), ["x"]);

  // Y is chosen while X's save is still on its way: it waits for X, so X can never land after it.
  choose!({ brandId: "b-2", outletId: "y" });
  await settle();
  assert.equal(mostInFlight, 1);
  posts[0]!.answer();
  await settle();
  assert.deepEqual(posts.map((p) => p.outletId), ["x", "y"]);
  posts[1]!.answer();
  await settle();
  assert.equal(mostInFlight, 1);
});

test("a link's scope that is not saved stays on screen, as the page is rendered for it; the refusal is shown", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ code: "unavailable", message: "Your brand and outlet choice was not saved for your next sign-in" }), { status: 503, headers: { "content-type": "application/json" } })) as typeof fetch;
  let state: ReturnType<typeof useScopeState> = null;
  function Watcher() {
    state = useScopeState();
    return null;
  }
  // The tab was on the first brand; a link took it to the second brand's outlet X.
  const before: Scope = { brandId: "b-1", outletId: null };
  const linked: Scope = { brandId: "b-2", outletId: "x" };
  const tree = (scope: Scope, followed: boolean) => (
    <AppRouterContext.Provider value={router as never}>
      <ScopeStateProvider scope={scope} chosenAt={0} followed={followed}>
        <ScopeControl merchantName="Demo" brands={brands} outlets={outlets} scope={scope} followed={followed} />
        <Watcher />
      </ScopeStateProvider>
    </AppRouterContext.Provider>
  );
  const view = await mount(tree(before, false));
  await view.rerender(tree(linked, true));
  await settle(20);
  assert.deepEqual(state!.scope, linked);
  assert.equal(state!.error?.status, 503);
});
