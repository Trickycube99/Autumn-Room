import Link from "next/link";
import { redirect } from "next/navigation";
import { NewOrderClient } from "@/components/orders/new-order-client";
import { Button } from "@/components/ui/button";
import type { DirectOrderSource } from "@/lib/order-draft";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getOrderEntryCatalog } from "@/server/services/order-entry";

export const dynamic = "force-dynamic";

function parseInitialSource(raw: string | undefined, fallback: string): DirectOrderSource {
  const candidate = (raw ?? fallback).trim().toUpperCase();
  if (
    candidate === "PHONE" ||
    candidate === "WHATSAPP" ||
    candidate === "WALK_IN" ||
    candidate === "ZOMATO" ||
    candidate === "SWIGGY" ||
    candidate === "OTHER"
  ) {
    return candidate;
  }
  return "WALK_IN";
}

export default async function NewOrderPage({
  searchParams,
}: {
  searchParams: Promise<{ source?: string }>;
}) {
  const { user, reason } = await getCurrentUser();
  if (!user) {
    redirect(reason ? `/sign-in?reason=${reason}` : "/sign-in");
  }
  if (!user.permissions.has("order.create")) {
    redirect("/not-authorized");
  }

  const catalog = await getOrderEntryCatalog(getDb(), user);
  const params = await searchParams;
  const initialSource = parseInitialSource(params.source, catalog.settings.defaultSource);

  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Autumn Room</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">New order</h1>
        </div>
        <Button asChild variant="outline">
          <Link href="/">Back home</Link>
        </Button>
      </header>

      <NewOrderClient catalog={catalog} initialSource={initialSource} userId={user.id} />
    </main>
  );
}
