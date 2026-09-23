import { redirect } from "next/navigation";

import { getMarketConfig } from "@/config/market";

export default function RootPage() {
  redirect(`/${getMarketConfig().defaultLocale}`);
}
