"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { RefreshCw, Wifi, WifiOff } from "lucide-react";
import type { GlobalConnectionState } from "@/lib/connectivity";
import { formatIstTime } from "@/lib/ist";

type ReconnectListener = () => void | Promise<void>;

interface ConnectionContextValue {
  status: GlobalConnectionState;
  lastSyncedAt: string | null;
  reportOnline: () => void;
  reportReconnecting: () => void;
  reportOffline: () => void;
  markSynced: (iso?: string) => void;
  registerReconnectListener: (fn: ReconnectListener) => () => void;
}

const ConnectionContext = createContext<ConnectionContextValue | null>(null);

export function useConnection() {
  const ctx = useContext(ConnectionContext);
  if (!ctx) {
    return {
      status: "ONLINE" as GlobalConnectionState,
      lastSyncedAt: null,
      reportOnline: () => undefined,
      reportReconnecting: () => undefined,
      reportOffline: () => undefined,
      markSynced: () => undefined,
      registerReconnectListener: () => () => undefined,
    };
  }
  return ctx;
}

export function ConnectionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<GlobalConnectionState>("ONLINE");
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const listenersRef = useRef<Set<ReconnectListener>>(new Set());

  const reportOnline = useCallback(() => {
    setStatus("ONLINE");
  }, []);

  const reportReconnecting = useCallback(() => {
    setStatus("RECONNECTING");
  }, []);

  const reportOffline = useCallback(() => {
    setStatus("OFFLINE");
  }, []);

  const markSynced = useCallback((iso?: string) => {
    setLastSyncedAt(iso ?? new Date().toISOString());
    setStatus("ONLINE");
  }, []);

  const registerReconnectListener = useCallback((fn: ReconnectListener) => {
    listenersRef.current.add(fn);
    return () => {
      listenersRef.current.delete(fn);
    };
  }, []);

  useEffect(() => {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setStatus("OFFLINE");
    }

    const handleOffline = () => {
      setStatus("OFFLINE");
    };

    const handleOnline = async () => {
      setStatus("RECONNECTING");
      const listeners = Array.from(listenersRef.current);
      if (listeners.length === 0) {
        setLastSyncedAt(new Date().toISOString());
        setStatus("ONLINE");
        return;
      }
      try {
        await Promise.allSettled(listeners.map((fn) => Promise.resolve(fn())));
      } finally {
        if (typeof navigator === "undefined" || navigator.onLine) {
          setLastSyncedAt(new Date().toISOString());
          setStatus("ONLINE");
        } else {
          setStatus("OFFLINE");
        }
      }
    };

    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, []);

  // Register production Serwist service worker (no-op in dev or unsupported browsers)
  useEffect(() => {
    if (
      process.env.NODE_ENV !== "production" ||
      typeof window === "undefined" ||
      !("serviceWorker" in navigator)
    ) {
      return;
    }
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Non-fatal; app remains usable without SW registration
    });
  }, []);

  const value = useMemo<ConnectionContextValue>(
    () => ({
      status,
      lastSyncedAt,
      reportOnline,
      reportReconnecting,
      reportOffline,
      markSynced,
      registerReconnectListener,
    }),
    [
      status,
      lastSyncedAt,
      reportOnline,
      reportReconnecting,
      reportOffline,
      markSynced,
      registerReconnectListener,
    ],
  );

  return (
    <ConnectionContext.Provider value={value}>
      <div
        role="status"
        aria-live="polite"
        data-testid="global-connection-bar"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-4 py-1.5 text-xs print:hidden sm:px-6"
      >
        <div className="flex items-center gap-2">
          <span
            data-testid="global-connection-state"
            data-state={status.toLowerCase()}
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold ${
              status === "ONLINE"
                ? "bg-emerald-50 text-emerald-800"
                : status === "RECONNECTING"
                  ? "bg-amber-100 text-amber-900"
                  : "bg-red-100 text-red-900"
            }`}
          >
            {status === "ONLINE" ? (
              <Wifi className="h-3 w-3" aria-hidden="true" />
            ) : status === "RECONNECTING" ? (
              <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : (
              <WifiOff className="h-3 w-3" aria-hidden="true" />
            )}
            {status === "ONLINE"
              ? "Online"
              : status === "RECONNECTING"
                ? "Reconnecting"
                : "Offline"}
          </span>
          {lastSyncedAt ? (
            <span className="text-muted-foreground" data-testid="global-last-sync">
              Synced {formatIstTime(lastSyncedAt)}
            </span>
          ) : null}
        </div>
        <Link href="/install" className="text-muted-foreground underline hover:text-foreground">
          Install app
        </Link>
      </div>
      {children}
    </ConnectionContext.Provider>
  );
}
