import { LocaleProvider } from "@sail/ui";
import type { ReactNode } from "react";
import { getTheme, linkedScope, orSignIn, requireApi, scopeLists } from "@/lib/api.server";
import { req } from "@/lib/api";
import { merchantLocale } from "@/lib/locale";
import { QueryProvider } from "@/lib/query";
import { SessionProvider } from "@/lib/session-context";
import { Shell } from "@/components/Shell";

/**
 * The back-office frame: scope picker and left navigation, user menu,
 * content. Everything here comes from the register through the session's token.
 */
export default async function BackofficeLayout({ children }: { children: ReactNode }) {
  const api = await requireApi();
  const [me, merchant, { brands, outlets }] = await orSignIn(
    Promise.all([req(api.GET("/v1/me")), req(api.GET("/v1/merchant")), scopeLists()]),
  );
  const [{ scope, followed, chosenAt }, theme] = await Promise.all([linkedScope(), getTheme()]);

  return (
    <QueryProvider>
      <SessionProvider value={{ me: me.data, merchant: merchant.data, scope, brands }}>
        <LocaleProvider settings={merchantLocale(merchant.data.settings)}>
          <Shell me={me.data} merchant={merchant.data} brands={brands} outlets={outlets} scope={scope} followed={followed} chosenAt={chosenAt} theme={theme}>
            {children}
          </Shell>
        </LocaleProvider>
      </SessionProvider>
    </QueryProvider>
  );
}
