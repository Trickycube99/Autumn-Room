"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  clearFormDraft,
  DRAFT_SAVE_INTERVAL_MS,
  loadFormDraft,
  saveFormDraft,
  type DraftFormName,
  type StoredDraft,
} from "@/lib/draft-store";

export interface UseFormDraftOptions<T> {
  formName: DraftFormName;
  userId: string;
  currentData: T;
  hasContent: (data: T) => boolean;
  onRestore: (data: T) => void;
  disabled?: boolean;
}

/**
 * Shared client hook for WP-18 draft persistence (reuses WP-06 `idb-keyval` store).
 * - Auto-saves every 3 seconds when `hasContent(currentData)` is true.
 * - Never restores silently: exposes `pendingDraft` for `<DraftNotice />`.
 * - Expires drafts after 24 hours automatically on load.
 */
export function useFormDraft<T>({
  formName,
  userId,
  currentData,
  hasContent,
  onRestore,
  disabled = false,
}: UseFormDraftOptions<T>) {
  const [pendingDraft, setPendingDraft] = useState<StoredDraft<T> | null>(null);
  const loadedRef = useRef(false);
  const dataRef = useRef(currentData);
  dataRef.current = currentData;
  const hasContentRef = useRef(hasContent);
  hasContentRef.current = hasContent;
  const pendingRef = useRef<StoredDraft<T> | null>(null);
  pendingRef.current = pendingDraft;
  const onRestoreRef = useRef(onRestore);
  onRestoreRef.current = onRestore;

  useEffect(() => {
    if (disabled) return;
    let active = true;
    void loadFormDraft<T>(formName, userId)
      .then((stored) => {
        if (!active || !stored) return;
        if (!hasContentRef.current(stored.data)) {
          void clearFormDraft(formName, userId);
          return;
        }
        setPendingDraft(stored);
      })
      .finally(() => {
        loadedRef.current = true;
      });
    return () => {
      active = false;
    };
  }, [formName, userId, disabled]);

  useEffect(() => {
    if (disabled) return;
    const persist = () => {
      if (!loadedRef.current) return;
      if (pendingRef.current && !hasContentRef.current(dataRef.current)) return;
      if (hasContentRef.current(dataRef.current)) {
        void saveFormDraft(formName, userId, dataRef.current);
      }
    };
    const interval = window.setInterval(persist, DRAFT_SAVE_INTERVAL_MS);
    window.addEventListener("pagehide", persist);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("pagehide", persist);
    };
  }, [formName, userId, disabled]);

  const restore = useCallback(() => {
    if (!pendingRef.current) return;
    onRestoreRef.current(pendingRef.current.data);
    setPendingDraft(null);
  }, []);

  const discard = useCallback(async () => {
    await clearFormDraft(formName, userId);
    setPendingDraft(null);
  }, [formName, userId]);

  const clear = useCallback(async () => {
    await clearFormDraft(formName, userId);
    setPendingDraft(null);
  }, [formName, userId]);

  return { pendingDraft, restore, discard, clear };
}
