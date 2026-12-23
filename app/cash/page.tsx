import { redirect } from "next/navigation";
import { CashWorkspace } from "@/components/cash/cash-workspace";
import { getCurrentUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function CashPage() {
  const { user } = await getCurrentUser({ touchActivity: false });
  if (!user) redirect("/sign-in?next=/cash");

  const canView =
    user.permissions.has("cash.session") ||
    user.permissions.has("cash.paid_out") ||
    user.permissions.has("expense.manage") ||
    user.permissions.has("report.view_financial");
  if (!canView) redirect("/not-authorized");

  return (
    <CashWorkspace
      canSession={user.permissions.has("cash.session")}
      canPaidOut={user.permissions.has("cash.paid_out")}
      canManageExpenses={user.permissions.has("expense.manage")}
      canViewReport={user.permissions.has("report.view_financial")}
    />
  );
}
