import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CustomerProfileClient } from "@/components/customers/customer-profile-client";
import { Button } from "@/components/ui/button";
import { AppError } from "@/server/auth/errors";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getCustomerProfile, listDeliveryAreas } from "@/server/services/customers";

export const dynamic = "force-dynamic";

export default async function CustomerDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { user, reason } = await getCurrentUser();
  if (!user) {
    redirect(reason ? `/sign-in?reason=${reason}` : "/sign-in");
  }

  const { id } = await params;
  const db = getDb();

  let profile;
  try {
    profile = await getCustomerProfile(db, user, id);
  } catch (err) {
    if (err instanceof AppError && err.status === 404) {
      notFound();
    }
    throw err;
  }

  const areas = await listDeliveryAreas(db, user.businessId);

  return (
    <main className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8 sm:px-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Autumn Room</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Customer profile</h1>
        </div>
        <Button asChild variant="outline">
          <Link href="/customers">All customers</Link>
        </Button>
      </header>

      <CustomerProfileClient
        initialCustomer={profile.customer}
        orderHistory={profile.orderHistory}
        customerNoticeText={profile.customerNoticeText}
        deliveryAreas={areas}
        canEdit={user.permissions.has("customer.edit")}
      />
    </main>
  );
}
