export type GlobalConnectionState = "ONLINE" | "RECONNECTING" | "OFFLINE";

export const OFFLINE_WRITE_ERROR_MESSAGE =
  "Not connected — changes were not submitted or queued. Your draft stays saved in this browser.";

export function isBrowserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/**
 * Checks connectivity before issuing a mutation request (WP-18 / D6).
 * Returns null when online, or a clear user-facing error message when offline.
 * Never queues writes for later replay.
 */
export function getOfflineWriteError(): string | null {
  return isBrowserOffline() ? OFFLINE_WRITE_ERROR_MESSAGE : null;
}
