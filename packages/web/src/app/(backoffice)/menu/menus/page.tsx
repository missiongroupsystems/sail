import { req } from "@/lib/api";
import { getScope, orSignIn, requireApi } from "@/lib/api.server";
import { MenusView } from "./MenusView";

export const metadata = { title: "Menus & sections" };

export default async function MenusPage() {
  const api = await requireApi();
  const scope = await getScope();
  const [menus, brands, categories] = await orSignIn(Promise.all([req(api.GET("/v1/menus", { params: { query: { include_archived: "true" } } })), req(api.GET("/v1/brands")), req(api.GET("/v1/categories"))]));
  return <MenusView initialMenus={menus.data} brands={brands.data} categories={categories.data} scope={scope} />;
}
