import { redirect } from "next/navigation";
import { PurchasingWorkspace } from "@/components/purchasing/purchasing-workspace";
import { getCurrentUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function PurchasingPage() {
  const { user } = await getCurrentUser({ touchActivity: false });
  if (!user) {
    redirect("/sign-in?next=/purchasing");
  }
  const canView =
    user.permissions.has("purchase.manage") ||
    user.permissions.has("purchase.receive") ||
    user.permissions.has("inventory.view");
  if (!canView) {
    redirect("/not-authorized");
  }

  return (
    <PurchasingWorkspace
      canManage={user.permissions.has("purchase.manage")}
      canReceive={user.permissions.has("purchase.receive")}
      canViewCost={user.permissions.has("inventory.view_cost")}
    />
  );
}
