import type { Metadata } from "next";
import { headers } from "next/headers";
import type { ReactNode } from "react";

import { defaultLocale, isSupportedLocale } from "@/i18n/config";

import "./globals.css";

const defaultTitle = "MindTrace";
const defaultDescription =
  "A private mood, stress, and sleep journal with AI-assisted reflection.";

export const metadata: Metadata = {
  title: {
    default: defaultTitle,
    template: `%s | ${defaultTitle}`,
  },
  description: defaultDescription,
  openGraph: {
    title: defaultTitle,
    description: defaultDescription,
    type: "website",
  },
  twitter: {
    card: "summary",
    title: defaultTitle,
    description: defaultDescription,
  },
};

export default async function RootLayout({
  children,
}: {
  children: ReactNode;
}) {
  const requestHeaders = await headers();
  const requestLocale = requestHeaders.get("x-mindtrace-locale") ?? "";
  const documentLocale = isSupportedLocale(requestLocale)
    ? requestLocale
    : defaultLocale;

  return (
    <html lang={documentLocale}>
      <body>{children}</body>
    </html>
  );
}
