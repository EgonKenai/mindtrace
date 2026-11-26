import { ChinaJournalPage } from "@/features/china-journal/page";
export default async function Page({
  params,
}: {
  params: Promise<{ entryId: string }>;
}) {
  return <ChinaJournalPage mode="detail" entryId={(await params).entryId} />;
}
