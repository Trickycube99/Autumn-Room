import { redirect } from "next/navigation";
import { OrdersQueueClient } from "@/components/orders/orders-queue-client";
import { toIstDateString } from "@/lib/ist";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { listOrders } from "@/server/services/order-queries";

export const dynamic = "force-dynamic";

export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ orderId?: string }>;
}) {
  const { user } = await getCurrentUser();
  if (!user) {
    redirect("/sign-in");
  }

  const params = await searchParams;
  const todayIst = toIstDateString(new Date());
  const initialData = await listOrders(getDb(), user, {
    status: "ALL",
    channel: "ALL",
    dateFrom: todayIst,
    dateTo: todayIst,
  });

  return (
    <OrdersQueueClient
      initialData={initialData}
      initialDateIst={todayIst}
      canCreateOrder={user.permissions.has("order.create")}
      initialSelectedOrderId={params.orderId ?? null}
    />
  );
}
