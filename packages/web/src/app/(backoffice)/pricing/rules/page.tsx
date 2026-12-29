import { req } from "@/lib/api";
import { orSignIn, requireApi } from "@/lib/api.server";
import { RulesView } from "./RulesView";
import { SharedByAllBrands } from "@/components/backoffice/SharedByAllBrands";

export const metadata = { title: "Pricing rules" };

export default async function RulesPage() {
  const api = await requireApi();
  const [rules, outlets, brands, categories, groups] = await orSignIn(
    Promise.all([req(api.GET("/v1/pricing-rules")), /* Archived ones too: a rule can still name one. */ req(api.GET("/v1/outlets", { params: { query: { include_archived: "true" } } })), req(api.GET("/v1/brands", { params: { query: { include_archived: "true" } } })), req(api.GET("/v1/categories")), req(api.GET("/v1/customer-groups"))]),
  );
  return (
    <>
      <SharedByAllBrands />
      <RulesView initialVersions={rules.data} outlets={outlets.data} brands={brands.data} categories={categories.data} groups={groups.data} />
    </>
  );
}
