import { redirect } from "next/navigation";
import { RecipesWorkspace } from "@/components/inventory/recipes-workspace";
import { getCurrentUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function RecipesPage() {
  const { user } = await getCurrentUser({ touchActivity: false });
  if (!user) {
    redirect("/sign-in?next=/recipes");
  }
  if (!user.permissions.has("inventory.view") && !user.permissions.has("recipe.manage")) {
    redirect("/not-authorized");
  }

  return (
    <RecipesWorkspace
      canManage={user.permissions.has("recipe.manage")}
      canViewCost={user.permissions.has("inventory.view_cost")}
    />
  );
}
