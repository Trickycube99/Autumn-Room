"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Maximize2,
  Minimize2,
  RefreshCw,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from "lucide-react";
import { ChannelBadge } from "@/components/orders/order-badges";
import { useConnection } from "@/components/pwa/connection-provider";
import { Button } from "@/components/ui/button";
import { getOfflineWriteError } from "@/lib/connectivity";
import { formatIstDateTime, formatIstTime } from "@/lib/ist";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import type { KdsTicketDTO, KdsTicketsResponseDTO } from "@/server/services/kds";

type KdsConnectionState = "CONNECTING" | "LIVE" | "POLLING" | "DISCONNECTED";

const SOUND_STORAGE_KEY = "autumn-room-kds-sound-v1";
const POLL_INTERVAL_MS = 5_000;

function playNewOrderChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
  } catch {
    // Ignore autoplay errors; visual alert is always shown.
  }
}

function formatPrepTimer(prepStartedAt: string | null, nowMs: number): string {
  if (!prepStartedAt) return "00:00";
  const started = new Date(prepStartedAt).getTime();
  const secs = Math.max(0, Math.floor((nowMs - started) / 1000));
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export function KdsBoardClient({ initialData }: { initialData: KdsTicketsResponseDTO }) {
  const { markSynced, reportOffline, reportReconnecting, registerReconnectListener } =
    useConnection();
  const [data, setData] = useState<KdsTicketsResponseDTO>(initialData);
  const [connectionState, setConnectionState] = useState<KdsConnectionState>("CONNECTING");
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [newOrderNotice, setNewOrderNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [reconnectToken, setReconnectToken] = useState(0);

  const seenIdsRef = useRef<Set<string>>(new Set(initialData.tickets.map((t) => t.id)));
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;
  const refetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load sound preference from localStorage (default OFF per KDS-05)
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(SOUND_STORAGE_KEY);
      if (saved === "true") {
        setSoundEnabled(true);
      }
    } catch {
      // Ignore storage access errors
    }
  }, []);

  // Live prep timer tick (every second)
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Track browser fullscreen state
  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const fetchTickets = useCallback(
    async (isManualReconnect = false) => {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setConnectionState("DISCONNECTED");
        reportOffline();
        return;
      }

      try {
        const response = await fetch("/api/kds/tickets", { cache: "no-store" });
        if (!response.ok) {
          if (response.status >= 500 || response.status === 0) {
            setConnectionState("DISCONNECTED");
            reportOffline();
          }
          return;
        }
        const payload = (await response.json()) as KdsTicketsResponseDTO;
        const incomingIds = new Set(payload.tickets.map((t) => t.id));
        const arrived = payload.tickets.filter((t) => !seenIdsRef.current.has(t.id));
        if (arrived.length > 0) {
          setNewOrderNotice(
            `${arrived.length} new order${arrived.length === 1 ? "" : "s"}: ${arrived.map((t) => t.orderNumber).join(", ")}`,
          );
          if (soundEnabledRef.current) {
            playNewOrderChime();
          }
        }
        seenIdsRef.current = incomingIds;
        setData(payload);
        setErrorMsg(null);
        markSynced(payload.syncedAt);
        setConnectionState((prev) =>
          isManualReconnect || prev === "DISCONNECTED" ? "POLLING" : prev,
        );
      } catch {
        setConnectionState("DISCONNECTED");
        reportOffline();
      }
    },
    [markSynced, reportOffline],
  );

  // Register KDS refresh with global ConnectionProvider reconnect flow (WP-18)
  useEffect(() => {
    markSynced(initialData.syncedAt);
    return registerReconnectListener(() => fetchTickets(true));
  }, [initialData.syncedAt, markSynced, registerReconnectListener, fetchTickets]);

  // Browser online/offline detection (KDS-06)
  useEffect(() => {
    const handleOffline = () => {
      setConnectionState("DISCONNECTED");
      reportOffline();
    };
    const handleOnline = () => {
      reportReconnecting();
      void fetchTickets(true);
      setReconnectToken((t) => t + 1);
    };
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setConnectionState("DISCONNECTED");
      reportOffline();
    }
    return () => {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, [fetchTickets, reportOffline, reportReconnecting]);

  // Supabase Realtime subscription on `orders` (refetch trigger only)
  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !data.businessId || (typeof navigator !== "undefined" && !navigator.onLine)) {
      setConnectionState((prev) => (prev === "DISCONNECTED" ? "DISCONNECTED" : "POLLING"));
      return;
    }

    let disposed = false;
    setConnectionState((prev) => (prev === "DISCONNECTED" ? "DISCONNECTED" : "CONNECTING"));

    const fallbackTimer = setTimeout(() => {
      if (!disposed) {
        setConnectionState((prev) => (prev === "CONNECTING" ? "POLLING" : prev));
      }
    }, 3500);

    let channel: ReturnType<typeof supabase.channel> | null = null;

    void (async () => {
      try {
        // Authenticate Realtime socket with the user's Supabase JWT so RLS
        // `orders_select_own_business` permits events for this business only (WP-19).
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (disposed) return;
        if (session?.access_token) {
          await supabase.realtime.setAuth(session.access_token);
        }
      } catch {
        // Continue; polling fallback remains active if Realtime cannot authenticate
      }
      if (disposed) return;

      channel = supabase
        .channel(`kds-tickets-${data.businessId}-${reconnectToken}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "orders",
            filter: `business_id=eq.${data.businessId}`,
          },
          () => {
            if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
            refetchTimerRef.current = setTimeout(() => {
              if (!disposed) void fetchTickets();
            }, 120);
          },
        )
        .subscribe((status) => {
          if (disposed) return;
          if (status === "SUBSCRIBED") {
            clearTimeout(fallbackTimer);
            setConnectionState("LIVE");
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            clearTimeout(fallbackTimer);
            setConnectionState((prev) => (prev === "DISCONNECTED" ? "DISCONNECTED" : "POLLING"));
          }
        });
    })();

    return () => {
      disposed = true;
      clearTimeout(fallbackTimer);
      if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
      if (channel) {
        void supabase.removeChannel(channel);
      }
    };
  }, [data.businessId, reconnectToken, fetchTickets]);

  // 5-second polling fallback whenever not LIVE (KDS-06)
  useEffect(() => {
    if (connectionState === "LIVE") return;
    const interval = window.setInterval(() => {
      void fetchTickets();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [connectionState, fetchTickets]);

  function toggleSound() {
    setSoundEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SOUND_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }

  async function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen may be blocked by browser policy in automated contexts
    }
  }

  async function handleTransition(ticket: KdsTicketDTO, to: "ACCEPTED" | "PREPARING" | "READY") {
    const offlineError = getOfflineWriteError();
    if (offlineError) {
      setConnectionState("DISCONNECTED");
      reportOffline();
      setErrorMsg(offlineError);
      return;
    }
    setBusyId(ticket.id);
    setErrorMsg(null);
    try {
      const response = await fetch(`/api/orders/${ticket.id}/transition`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to, expectedVersion: ticket.version }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        setErrorMsg(body?.message ?? "Could not update ticket.");
        return;
      }
      await fetchTickets();
    } catch {
      setConnectionState("DISCONNECTED");
      setErrorMsg("Network disconnected — cannot update ticket right now.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleItemPrepared(ticketId: string, itemId: string, nextPrepared: boolean) {
    setBusyId(itemId);
    setErrorMsg(null);
    try {
      const response = await fetch(`/api/kds/orders/${ticketId}/items/${itemId}/prepare`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prepared: nextPrepared }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        setErrorMsg(body?.message ?? "Could not update item status.");
        return;
      }
      await fetchTickets();
    } catch {
      setConnectionState("DISCONNECTED");
      setErrorMsg("Network disconnected — cannot update item status.");
    } finally {
      setBusyId(null);
    }
  }

  // DEC-24: ACCEPTED tickets stay in the NEW column with an explicit "Accepted" badge.
  const columns = useMemo(
    () => ({
      newCol: data.tickets.filter((t) => t.status === "NEW" || t.status === "ACCEPTED"),
      preparingCol: data.tickets.filter((t) => t.status === "PREPARING"),
      readyCol: data.tickets.filter((t) => t.status === "READY"),
    }),
    [data.tickets],
  );

  function renderTicketCard(ticket: KdsTicketDTO) {
    const isAccepted = ticket.status === "ACCEPTED";
    const isPreparing = ticket.status === "PREPARING";
    const isReady = ticket.status === "READY";
    const liveElapsedSecs = ticket.prepStartedAt
      ? Math.max(0, Math.floor((nowMs - new Date(ticket.prepStartedAt).getTime()) / 1000))
      : 0;
    const isOverdue =
      ticket.isOverdue ||
      (isPreparing &&
        ticket.prepStartedAt !== null &&
        Math.floor(liveElapsedSecs / 60) > ticket.targetMinutes);

    return (
      <article
        key={ticket.id}
        data-testid={`kds-ticket-${ticket.orderNumber}`}
        className={`flex flex-col gap-3 rounded-lg border-2 p-3.5 ${
          isOverdue
            ? "border-destructive bg-destructive/10"
            : isAccepted
              ? "border-amber-500/60 bg-amber-500/5"
              : "border-border bg-card"
        }`}
      >
        {/* Ticket header */}
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xl font-bold">{ticket.orderNumber}</span>
              <ChannelBadge channel={ticket.channel} />
              {isAccepted ? (
                <span className="rounded border border-amber-600/40 bg-amber-500/15 px-2 py-0.5 text-xs font-bold uppercase text-amber-800 dark:text-amber-300">
                  Accepted
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{ticket.fulfilment}</span>
              {ticket.aggregatorRef ? (
                <span className="font-mono font-semibold text-foreground">
                  Ref: {ticket.aggregatorRef}
                </span>
              ) : null}
              <span>Age: {ticket.ageMinutes}m</span>
            </div>
          </div>

          <div className="text-right">
            {isPreparing ? (
              <p
                className={`font-mono text-lg font-bold ${isOverdue ? "text-destructive" : "text-foreground"}`}
              >
                {formatPrepTimer(ticket.prepStartedAt, nowMs)}
              </p>
            ) : null}
            <p className="text-[11px] text-muted-foreground">Target {ticket.targetMinutes}m</p>
            {isOverdue ? (
              <span
                data-testid="kds-overdue-label"
                className="mt-1 inline-flex items-center gap-1 rounded bg-destructive px-2 py-0.5 text-xs font-bold uppercase text-white"
              >
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                OVERDUE
              </span>
            ) : null}
          </div>
        </div>

        {ticket.promisedAt ? (
          <p className="rounded bg-secondary px-2 py-1 text-xs font-medium">
            Promised: {formatIstDateTime(ticket.promisedAt)}
          </p>
        ) : null}

        {/* Items */}
        <ul className="divide-y divide-border/70">
          {ticket.items.map((item) => {
            const prepared = item.itemStatus === "PREPARED";
            return (
              <li key={item.id} className="space-y-1 py-2 first:pt-0 last:pb-0">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 text-sm">
                    <p className={`font-semibold ${prepared ? "line-through opacity-70" : ""}`}>
                      <span className="mr-1.5 font-mono text-base font-bold">{item.quantity}×</span>
                      {item.productName}
                      {item.variantName ? (
                        <span className="ml-1 font-normal text-muted-foreground">
                          ({item.variantName})
                        </span>
                      ) : null}
                    </p>
                    {item.modifiers.length > 0 ? (
                      <ul className="mt-0.5 space-y-0.5 pl-5">
                        {item.modifiers.map((mod) => (
                          <li
                            key={mod.id}
                            className="inline-block mr-1.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-xs font-semibold text-amber-900 dark:text-amber-200"
                          >
                            {mod.kind}: {mod.name}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {item.notes ? (
                      <p className="mt-0.5 pl-5 text-xs italic text-foreground">
                        Note: {item.notes}
                      </p>
                    ) : null}
                  </div>

                  {isPreparing && item.requiresItemCompletion ? (
                    <Button
                      type="button"
                      size="sm"
                      variant={prepared ? "secondary" : "outline"}
                      className="min-h-12 shrink-0 px-3"
                      disabled={busyId === item.id}
                      onClick={() => void handleToggleItemPrepared(ticket.id, item.id, !prepared)}
                    >
                      <CheckCircle2 className="mr-1 h-4 w-4" aria-hidden="true" />
                      {prepared ? "Prepared" : "Mark prepared"}
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>

        {ticket.notes ? (
          <p className="rounded border border-border bg-secondary/50 px-2.5 py-1.5 text-xs">
            <span className="font-semibold">Order note:</span> {ticket.notes}
          </p>
        ) : null}

        {/* Touch-friendly actions (>= 48 px tall per KDS-07) */}
        <div className="mt-auto space-y-1 pt-1">
          {ticket.status === "NEW" ? (
            <Button
              type="button"
              className="min-h-12 w-full text-base font-semibold"
              disabled={busyId === ticket.id}
              onClick={() => void handleTransition(ticket, "ACCEPTED")}
            >
              Accept
            </Button>
          ) : isAccepted ? (
            <Button
              type="button"
              className="min-h-12 w-full text-base font-semibold"
              disabled={busyId === ticket.id}
              onClick={() => void handleTransition(ticket, "PREPARING")}
            >
              Start preparing
            </Button>
          ) : isPreparing ? (
            <>
              <Button
                type="button"
                className="min-h-12 w-full text-base font-semibold"
                disabled={busyId === ticket.id || ticket.pendingRequiredCount > 0}
                onClick={() => void handleTransition(ticket, "READY")}
              >
                Mark ready
              </Button>
              {ticket.pendingRequiredCount > 0 ? (
                <p className="text-center text-xs text-muted-foreground">
                  {ticket.pendingRequiredCount} required item
                  {ticket.pendingRequiredCount === 1 ? "" : "s"} remaining
                </p>
              ) : null}
            </>
          ) : isReady ? (
            <p className="rounded bg-emerald-600/15 py-2 text-center text-sm font-semibold text-emerald-800 dark:text-emerald-300">
              Ready for dispatch
            </p>
          ) : null}
        </div>
      </article>
    );
  }

  return (
    <div className="flex min-h-screen flex-col gap-4 bg-background p-4">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex flex-wrap items-center gap-3">
          <Link href="/" className="text-xs text-muted-foreground hover:underline">
            &larr; Home
          </Link>
          <h1 className="text-2xl font-bold tracking-tight">Kitchen Display (KDS)</h1>
          {newOrderNotice ? (
            <button
              type="button"
              data-testid="kds-new-order-alert"
              onClick={() => setNewOrderNotice(null)}
              className="inline-flex items-center gap-1.5 rounded-full border border-primary/50 bg-primary/15 px-3 py-1 text-xs font-bold text-primary"
            >
              <Bell className="h-3.5 w-3.5" aria-hidden="true" />
              {newOrderNotice}
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            data-testid="kds-connection-status"
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${
              connectionState === "LIVE"
                ? "border-emerald-600/40 bg-emerald-600/10 text-emerald-800 dark:text-emerald-300"
                : connectionState === "DISCONNECTED"
                  ? "border-destructive/50 bg-destructive/15 text-destructive"
                  : "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300"
            }`}
          >
            {connectionState === "LIVE" ? (
              <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {connectionState === "LIVE"
              ? "Connected"
              : connectionState === "DISCONNECTED"
                ? "Disconnected"
                : connectionState === "POLLING"
                  ? "Polling (5s)"
                  : "Connecting..."}
          </span>

          <span className="text-xs text-muted-foreground" data-testid="kds-last-sync">
            Last sync: {formatIstTime(data.syncedAt)}
          </span>

          <Button
            type="button"
            variant="outline"
            className="min-h-12"
            onClick={() => {
              void fetchTickets(true);
              setReconnectToken((t) => t + 1);
            }}
          >
            <RefreshCw className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Reconnect
          </Button>

          <Button
            type="button"
            variant="outline"
            className="min-h-12"
            aria-pressed={soundEnabled}
            onClick={toggleSound}
          >
            {soundEnabled ? (
              <Volume2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
            ) : (
              <VolumeX className="mr-1.5 h-4 w-4" aria-hidden="true" />
            )}
            Sound: {soundEnabled ? "On" : "Off"}
          </Button>

          <Button type="button" variant="outline" className="min-h-12" onClick={toggleFullscreen}>
            {isFullscreen ? (
              <Minimize2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
            ) : (
              <Maximize2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
            )}
            {isFullscreen ? "Exit full screen" : "Full screen"}
          </Button>
        </div>
      </header>

      {errorMsg ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {errorMsg}
        </p>
      ) : null}

      {/* Three columns: NEW (includes ACCEPTED w/ badge), PREPARING, READY */}
      <main className="grid flex-1 grid-cols-1 gap-4 lg:grid-cols-3">
        <section
          aria-label="NEW column"
          data-testid="kds-column-NEW"
          className="flex flex-col gap-3 rounded-lg border border-border bg-secondary/30 p-3"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold uppercase tracking-wide">NEW / ACCEPTED</h2>
            <span className="rounded-full bg-primary/15 px-2 py-0.5 font-mono text-xs font-bold text-primary">
              {columns.newCol.length}
            </span>
          </div>
          {columns.newCol.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">No new tickets.</p>
          ) : (
            columns.newCol.map(renderTicketCard)
          )}
        </section>

        <section
          aria-label="PREPARING column"
          data-testid="kds-column-PREPARING"
          className="flex flex-col gap-3 rounded-lg border border-border bg-secondary/30 p-3"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold uppercase tracking-wide">PREPARING</h2>
            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-mono text-xs font-bold text-amber-800 dark:text-amber-300">
              {columns.preparingCol.length}
            </span>
          </div>
          {columns.preparingCol.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              No tickets in preparation.
            </p>
          ) : (
            columns.preparingCol.map(renderTicketCard)
          )}
        </section>

        <section
          aria-label="READY column"
          data-testid="kds-column-READY"
          className="flex flex-col gap-3 rounded-lg border border-border bg-secondary/30 p-3"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold uppercase tracking-wide">READY</h2>
            <span className="rounded-full bg-emerald-600/15 px-2 py-0.5 font-mono text-xs font-bold text-emerald-800 dark:text-emerald-300">
              {columns.readyCol.length}
            </span>
          </div>
          {columns.readyCol.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">No ready tickets.</p>
          ) : (
            columns.readyCol.map(renderTicketCard)
          )}
        </section>
      </main>
    </div>
  );
}
