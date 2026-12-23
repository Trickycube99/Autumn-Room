import { redirect } from "next/navigation";
import { DashboardClient } from "@/components/reports/dashboard-client";
import { getCurrentUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const { user } = await getCurrentUser({ touchActivity: false });
  if (!user) {
    redirect("/sign-in?next=/dashboard");
  }
  if (!user.permissions.has("report.view")) {
    redirect("/not-authorized");
  }

  return <DashboardClient canViewFinancial={user.permissions.has("report.view_financial")} />;
}
