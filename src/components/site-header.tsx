import Link from "next/link";

import { SiteNavigation } from "@/components/site-navigation";
import type { AppLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/messages";
import { getSessionUser } from "@/server/auth/session";

export async function SiteHeader({ locale }: { locale: AppLocale }) {
  const user = await getSessionUser();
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
