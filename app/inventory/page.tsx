import { redirect } from "next/navigation";
import { InventoryWorkspace } from "@/components/inventory/inventory-workspace";
import { getCurrentUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function InventoryPage() {
  const { user } = await getCurrentUser({ touchActivity: false });
  if (!user) {
    redirect("/sign-in?next=/inventory");
  }
  if (!user.permissions.has("inventory.view")) {
    redirect("/not-authorized");
  }

  return (
    <InventoryWorkspace
      canAdjust={user.permissions.has("inventory.adjust")}
      canViewCost={user.permissions.has("inventory.view_cost")}
      canNegativeOverride={user.permissions.has("inventory.negative_override")}
    />
  );
}
