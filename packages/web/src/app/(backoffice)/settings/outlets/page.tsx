import { req } from "@/lib/api";
import { orSignIn, requireApi } from "@/lib/api.server";
import { OutletsView } from "./OutletsView";

export const metadata = { title: "Outlets" };

export default async function OutletsPage() {
  const api = await requireApi();
  // The brands come with the outlets, so whether the table has a Brand column is known at its first paint.
  const [outlets, brands] = await orSignIn(Promise.all([req(api.GET("/v1/outlets", { params: { query: { include_archived: "true" } } })), req(api.GET("/v1/brands", { params: { query: { include_archived: "true" } } }))]));
  return <OutletsView initialOutlets={outlets.data} initialBrands={brands.data} />;
}
