import { del, get, set } from "idb-keyval";

export const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DRAFT_SAVE_INTERVAL_MS = 3_000; // 3 seconds

export type DraftFormName =
  | "new-order"
  | "customer-create"
  | "product-editor"
  | "settings-workspace"
  | "staff-user-create";

export interface StoredDraft<T> {
  version: 1;
  formName: DraftFormName;
  userId: string;
  savedAt: number;
  data: T;
}

/**
 * Shared IndexedDB draft key format (WP-18), scoped per form and user.
 * Reuses the WP-06 `idb-keyval` mechanism — never creates a second draft store.
 */
export function getDraftKey(formName: DraftFormName, userId: string): string {
  const safeUser = userId.trim() || "anonymous";
  return `autumn-room-draft-v1:${safeUser}:${formName}`;
}

export function isDraftExpired(savedAt: number, now = Date.now()): boolean {
  return now - savedAt > DRAFT_MAX_AGE_MS;
}

export async function saveFormDraft<T>(
  formName: DraftFormName,
  userId: string,
  data: T,
  now = Date.now(),
): Promise<void> {
  const payload: StoredDraft<T> = {
    version: 1,
    formName,
    userId: userId.trim() || "anonymous",
    savedAt: now,
    data,
  };
  await set(getDraftKey(formName, userId), payload);
}

export async function loadFormDraft<T>(
  formName: DraftFormName,
  userId: string,
  now = Date.now(),
): Promise<StoredDraft<T> | null> {
  const key = getDraftKey(formName, userId);
  const raw = await get<StoredDraft<T> | undefined>(key);
  if (!raw || raw.version !== 1 || typeof raw.savedAt !== "number" || !raw.data) {
    return null;
  }
  if (isDraftExpired(raw.savedAt, now)) {
    await del(key);
    return null;
  }
  return raw;
}

export async function clearFormDraft(formName: DraftFormName, userId: string): Promise<void> {
  await del(getDraftKey(formName, userId));
}
