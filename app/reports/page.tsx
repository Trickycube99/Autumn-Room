import { redirect } from "next/navigation";
import { ReportsClient } from "@/components/reports/reports-client";
import { getCurrentUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function ReportsPage() {
  const { user } = await getCurrentUser({ touchActivity: false });
  if (!user) {
    redirect("/sign-in?next=/reports");
  }
  if (!user.permissions.has("report.view")) {
    redirect("/not-authorized");
  }

  return (
    <ReportsClient
      canViewFinancial={user.permissions.has("report.view_financial")}
      canViewCost={user.permissions.has("inventory.view_cost")}
      canExport={user.permissions.has("export.run")}
    />
  );
}
