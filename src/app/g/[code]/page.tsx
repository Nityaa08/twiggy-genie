import GroupPage from "@/components/GroupPage";

export const dynamic = "force-dynamic";
export const metadata = { title: "Group order · Twiggy" };

export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  return <GroupPage code={(await params).code} />;
}
