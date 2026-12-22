"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { OrderDetailDTO } from "@/server/services/order-queries";
import { OrderDetailPanel } from "./order-detail-panel";

export function OrderDetailPageClient({ initialOrder }: { initialOrder: OrderDetailDTO }) {
  const [order, setOrder] = useState<OrderDetailDTO>(initialOrder);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6">
      <div className="flex items-center justify-between gap-2">
        <Button asChild variant="outline" size="sm">
          <Link href="/orders">
            <ArrowLeft className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Back to orders
          </Link>
        </Button>
      </div>
      <div className="rounded-md border border-border bg-card p-4 sm:p-6">
        <OrderDetailPanel order={order} onOrderUpdated={setOrder} />
      </div>
    </main>
  );
}
