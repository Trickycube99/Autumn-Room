import Link from "next/link";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { CustomersWorkspace } from "@/components/customers/customers-workspace";
import { Button } from "@/components/ui/button";
import { canEditSetting } from "@/server/auth/policies";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { businessSettings } from "@/server/db/schema";
import { listDeliveryAreas, lookupCustomers } from "@/server/services/customers";

export const dynamic = "force-dynamic";

export default async function CustomersPage() {
  const { user, reason } = await getCurrentUser();
  if (!user) {
    redirect(reason ? `/sign-in?reason=${reason}` : "/sign-in");
  }

  const db = getDb();
  const [customerList, areaList, [settingsRow]] = await Promise.all([
    lookupCustomers(db, user),
    listDeliveryAreas(db, user.businessId),
    db
      .select({ customerNoticeText: businessSettings.customerNoticeText })
      .from(businessSettings)
      .where(eq(businessSettings.businessId, user.businessId))
      .limit(1),
  ]);

  return (
    <main className="mx-auto w-full max-w-4xl space-y-6 px-4 py-8 sm:px-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Autumn Room</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Customers</h1>
        </div>
        <Button asChild variant="outline">
          <Link href="/">Back home</Link>
        </Button>
      </header>

      <CustomersWorkspace
        initialCustomers={customerList}
        initialAreas={areaList}
        customerNoticeText={settingsRow?.customerNoticeText ?? null}
        canEditCustomer={user.permissions.has("customer.edit")}
        canManageAreas={canEditSetting(user, "operational")}
        userId={user.id}
      />
    </main>
  );
}
