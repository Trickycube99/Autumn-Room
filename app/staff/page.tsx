import { redirect } from "next/navigation";
import { StaffWorkspace } from "@/components/staff/staff-workspace";
import { getCurrentUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function StaffPage() {
  const { user } = await getCurrentUser({ touchActivity: false });
  if (!user) redirect("/sign-in?next=/staff");
  const isOwner = user.permissions.has("staff.manage");
  if (!isOwner && user.roleKey !== "manager") {
    redirect("/not-authorized");
  }

  return (
    <StaffWorkspace
      isOwner={isOwner}
      currentUserId={user.id}
      canViewAudit={user.permissions.has("audit.view")}
    />
  );
}
