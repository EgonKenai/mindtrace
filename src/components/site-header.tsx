import Link from "next/link";

import { SiteNavigation } from "@/components/site-navigation";
import type { AppLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/messages";

export async function SiteHeader({
  locale,
  publicDemo = false,
}: {
  locale: AppLocale;
  publicDemo?: boolean;
}) {
  const user = publicDemo
    ? null
    : await (await import("@/server/auth/session")).getSessionUser();
  const zhCN = getMessages(locale);
  const prefix = `/${locale}`;

  return (
    <header className="site-header">
      <div className="site-header-inner">
        <Link className="brand-link" href={prefix}>
          <span>{zhCN.brand.name}</span>
          <small>{zhCN.brand.shortDescription}</small>
        </Link>
        <SiteNavigation
          authenticated={Boolean(user)}
          copy={zhCN.navigation}
          locale={locale}
        />
      </div>
    </header>
  );
}
