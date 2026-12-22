import { del, get, set } from "idb-keyval";
import type { OrderChannel } from "./order-state";

export const ORDER_DRAFT_STORAGE_KEY = "autumn-room-new-order-draft-v1";
export const ORDER_DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

export type DirectOrderSource = OrderChannel;

export interface DraftCartLine {
  localId: string;
  productId: string;
  variantId: string | null;
  modifierIds: string[];
  quantity: number;
  notes: string;
}

export interface NewOrderDraftData {
  channel: DirectOrderSource;
  customerId: string | null;
  customerName: string;
  customerPhone: string;
  createCustomerIfMissing: boolean;
  fulfilment: "PICKUP" | "DELIVERY";
  deliveryAddress: string;
  deliveryAreaId: string;
  discountRupees: string;
  paymentState: "UNPAID" | "PARTIAL" | "PAID";
  paymentMethod: "CASH" | "UPI" | "CARD" | "ONLINE_AGGREGATOR" | "OTHER" | "";
  notes: string;
  cart: DraftCartLine[];
  aggregatorOrderRef?: string;
  aggregatorReportedTotalRupees?: string;
  commissionMode?: "PERCENT" | "AMOUNT";
  commissionInput?: string;
  settlementStatus?: "PENDING" | "SETTLED" | "DISPUTED";
}

export interface StoredOrderDraft {
  version: 1;
  savedAt: number;
  data: NewOrderDraftData;
}

export function isDraftExpired(savedAt: number, now = Date.now()): boolean {
  return now - savedAt > ORDER_DRAFT_MAX_AGE_MS;
}

export async function saveOrderDraft(data: NewOrderDraftData, now = Date.now()): Promise<void> {
  const payload: StoredOrderDraft = {
    version: 1,
    savedAt: now,
    data,
  };
  await set(ORDER_DRAFT_STORAGE_KEY, payload);
}

export async function loadOrderDraft(now = Date.now()): Promise<StoredOrderDraft | null> {
  const raw = await get<StoredOrderDraft | undefined>(ORDER_DRAFT_STORAGE_KEY);
  if (!raw || raw.version !== 1 || typeof raw.savedAt !== "number" || !raw.data) {
    return null;
  }
  if (isDraftExpired(raw.savedAt, now)) {
    await del(ORDER_DRAFT_STORAGE_KEY);
    return null;
  }
  return raw;
}

export async function clearOrderDraft(): Promise<void> {
  await del(ORDER_DRAFT_STORAGE_KEY);
}

export function hasDraftContent(data: NewOrderDraftData): boolean {
  return (
    data.cart.length > 0 ||
    data.customerName.trim().length > 0 ||
    data.customerPhone.trim().length > 0 ||
    data.deliveryAddress.trim().length > 0 ||
    data.notes.trim().length > 0 ||
    Boolean(data.aggregatorOrderRef?.trim())
  );
}
