import {
  clearFormDraft,
  DRAFT_MAX_AGE_MS,
  isDraftExpired as sharedIsDraftExpired,
  loadFormDraft,
  saveFormDraft,
  type StoredDraft,
} from "./draft-store";
import type { OrderChannel } from "./order-state";

export const ORDER_DRAFT_STORAGE_KEY = "autumn-room-new-order-draft-v1";
export const ORDER_DRAFT_MAX_AGE_MS = DRAFT_MAX_AGE_MS;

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

export type StoredOrderDraft = StoredDraft<NewOrderDraftData>;

export function isDraftExpired(savedAt: number, now = Date.now()): boolean {
  return sharedIsDraftExpired(savedAt, now);
}

export async function saveOrderDraft(
  data: NewOrderDraftData,
  userId = "anonymous",
  now = Date.now(),
): Promise<void> {
  await saveFormDraft("new-order", userId, data, now);
}

export async function loadOrderDraft(
  userId = "anonymous",
  now = Date.now(),
): Promise<StoredOrderDraft | null> {
  return loadFormDraft<NewOrderDraftData>("new-order", userId, now);
}

export async function clearOrderDraft(userId = "anonymous"): Promise<void> {
  await clearFormDraft("new-order", userId);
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
