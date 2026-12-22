import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { OrderDetailPageClient } from "@/components/orders/order-detail-page-client";
import { AppError } from "@/server/auth/errors";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getOrderDetail } from "@/server/services/order-queries";

export const dynamic = "force-dynamic";

const idSchema = z.string().uuid();

export default async function OrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { user } = await getCurrentUser();
  if (!user) {
    redirect("/sign-in");
  }

  const raw = await params;
  if (!idSchema.safeParse(raw.id).success) {
    notFound();
  }

  let order;
  try {
    order = await getOrderDetail(getDb(), user, raw.id);
  } catch (err) {
    if (err instanceof AppError && err.status === 404) {
      notFound();
    }
    throw err;
  }

  return <OrderDetailPageClient initialOrder={order} />;
}
