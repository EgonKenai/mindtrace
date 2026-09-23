"use client";

import { Fragment } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import {
  defaultLocale,
  localeLabels,
  supportedLocales,
  type AppLocale,
} from "@/i18n/config";

function switchLocale(pathname: string, locale: AppLocale): string {
  const segments = pathname.split("/").filter(Boolean);
  const currentLocale = segments[0];

  if (currentLocale && supportedLocales.includes(currentLocale as AppLocale)) {
    return `/${[locale, ...segments.slice(1)].join("/")}`;
  }

  return `/${locale}`;
}

export function LanguageSwitcher({ ariaLabel }: { ariaLabel: string }) {
  const pathname = usePathname() || `/${defaultLocale}`;
  const currentLocale = pathname.split("/").filter(Boolean)[0];

  return (
    <div aria-label={ariaLabel} className="language-switcher" role="group">
      {supportedLocales.map((locale, index) => (
        <Fragment key={locale}>
          {index > 0 ? <span aria-hidden="true"> / </span> : null}
          <Link
            aria-current={currentLocale === locale ? "page" : undefined}
            href={switchLocale(pathname, locale)}
          >
            {localeLabels[locale]}
          </Link>
        </Fragment>
      ))}
    </div>
  );
}
