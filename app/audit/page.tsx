import { redirect } from "next/navigation";
import { AuditLogViewer } from "@/components/staff/audit-log-viewer";
import { getCurrentUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function AuditPage() {
  const { user } = await getCurrentUser({ touchActivity: false });
  if (!user) redirect("/sign-in?next=/audit");
  if (!user.permissions.has("audit.view")) redirect("/not-authorized");

  return <AuditLogViewer />;
}
