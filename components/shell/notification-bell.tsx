"use client";

import * as React from "react";
import Link from "next/link";
import { Bell, BellRing, Check, CheckCheck, Inbox, X } from "lucide-react";
import { cn } from "@/components/ui/cn";
import { formatDateTime } from "@/features/job-discovery/types";
import {
  notificationHref,
  type NotificationKind,
} from "./notification-links";

export type { NotificationKind };

interface NotificationItem {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  severity: "info" | "action" | "warning";
  resourceType: string | null;
  resourceId: string | null;
  readAt: string | null;
  dismissedAt: string | null;
  createdAt: string;
}

interface NotificationPayload {
  items: NotificationItem[];
  unreadCounts: Partial<Record<NotificationKind, number>>;
  unreadTotal: number;
}

const POLL_INTERVAL_MS = 45_000;
const DESKTOP_STORAGE_KEY = "pjc.desktop-alerts";

const KIND_ORDER: NotificationKind[] = [
  "new_job_match",
  "due_followup",
  "interview_scheduled",
  "offer_deadline",
  "stale_application",
  "source_failure",
  "digest",
];

const KIND_LABELS: Record<NotificationKind, string> = {
  new_job_match: "New matches",
  due_followup: "Follow-ups due",
  stale_application: "Stale applications",
  interview_scheduled: "Interviews",
  offer_deadline: "Offer deadlines",
  source_failure: "Source health",
  digest: "Digest",
};

function isNotificationKind(value: unknown): value is NotificationKind {
  return (
    typeof value === "string" &&
    (KIND_ORDER as readonly string[]).includes(value)
  );
}

function normalizeItem(raw: unknown): NotificationItem | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.id !== "string" || typeof rec.title !== "string") return null;
  if (!isNotificationKind(rec.kind)) return null;
  const severity =
    rec.severity === "action" || rec.severity === "warning"
      ? rec.severity
      : "info";
  return {
    id: rec.id,
    kind: rec.kind,
    title: rec.title,
    body: typeof rec.body === "string" ? rec.body : "",
    severity,
    resourceType: typeof rec.resourceType === "string" ? rec.resourceType : null,
    resourceId: typeof rec.resourceId === "string" ? rec.resourceId : null,
    readAt: typeof rec.readAt === "string" ? rec.readAt : null,
    dismissedAt: typeof rec.dismissedAt === "string" ? rec.dismissedAt : null,
    createdAt: typeof rec.createdAt === "string" ? rec.createdAt : "",
  };
}

async function requestNotifications(
  refresh: boolean,
  signal?: AbortSignal
): Promise<NotificationPayload> {
  // Refreshing evaluates due notifications (a write), so it is a POST that
  // passes the mutation origin guard instead of a state-changing GET.
  const response = await fetch("/api/notifications", {
    method: refresh ? "POST" : "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw new Error(`Failed to load notifications (HTTP ${response.status}).`);
  }
  const data: unknown = await response.json();
  const root =
    data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const rawItems = Array.isArray(root.notifications) ? root.notifications : [];
  const items = rawItems
    .map(normalizeItem)
    .filter((item): item is NotificationItem => item !== null);
  const unreadCounts =
    root.unreadCounts && typeof root.unreadCounts === "object"
      ? (root.unreadCounts as Partial<Record<NotificationKind, number>>)
      : {};
  return {
    items,
    unreadCounts,
    unreadTotal:
      typeof root.unreadTotal === "number" ? root.unreadTotal : 0,
  };
}

function severityClass(severity: NotificationItem["severity"]): string {
  switch (severity) {
    case "warning":
      return "bg-[var(--warning)]";
    case "action":
      return "bg-[var(--accent)]";
    case "info":
    default:
      return "bg-[var(--text-tertiary)]";
  }
}

/**
 * Top-bar notification bell: polls the local notifications API, groups items
 * by kind, supports read/dismiss, and offers opt-in desktop alerts.
 */
export function NotificationBell() {
  const [open, setOpen] = React.useState(false);
  const [items, setItems] = React.useState<NotificationItem[]>([]);
  const [unreadCounts, setUnreadCounts] = React.useState<
    Partial<Record<NotificationKind, number>>
  >({});
  const [unreadTotal, setUnreadTotal] = React.useState(0);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [markingAll, setMarkingAll] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [desktopEnabled, setDesktopEnabled] = React.useState(false);
  const [desktopAvailable, setDesktopAvailable] = React.useState(false);

  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const previousUnreadRef = React.useRef(0);
  const initialLoadRef = React.useRef(true);
  const loadRequestIdRef = React.useRef(0);
  const loadAbortRef = React.useRef<AbortController | null>(null);
  const mutationVersionRef = React.useRef(0);

  const applyPayload = React.useCallback((payload: NotificationPayload) => {
    setItems(payload.items);
    setUnreadCounts(payload.unreadCounts);
    setUnreadTotal(payload.unreadTotal);
    setError(null);
  }, []);

  const load = React.useCallback(
    async (refresh: boolean) => {
      loadAbortRef.current?.abort();
      const controller = new AbortController();
      loadAbortRef.current = controller;
      const requestId = ++loadRequestIdRef.current;
      const mutationVersion = mutationVersionRef.current;
      try {
        const payload = await requestNotifications(refresh, controller.signal);
        // Discard responses superseded by a newer load or by a mutation that
        // started after this request; they would resurrect stale read/dismissed
        // state.
        if (
          controller.signal.aborted ||
          requestId !== loadRequestIdRef.current ||
          mutationVersion !== mutationVersionRef.current
        ) {
          return;
        }
        applyPayload(payload);
        if (
          desktopEnabled &&
          !initialLoadRef.current &&
          payload.unreadTotal > previousUnreadRef.current
        ) {
          const newest = payload.items.find((item) => !item.readAt);
          if (newest && typeof Notification !== "undefined") {
            try {
              new Notification(newest.title, {
                body: newest.body,
                tag: newest.id,
              });
            } catch {
              // Some platforms reject constructor calls; ignore.
            }
          }
        }
        previousUnreadRef.current = payload.unreadTotal;
        initialLoadRef.current = false;
      } catch (err) {
        if (controller.signal.aborted || requestId !== loadRequestIdRef.current) {
          return;
        }
        setError(
          err instanceof Error ? err.message : "Could not load notifications."
        );
        initialLoadRef.current = false;
      } finally {
        if (loadAbortRef.current === controller) {
          loadAbortRef.current = null;
        }
      }
    },
    [applyPayload, desktopEnabled]
  );

  React.useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active || typeof window === "undefined") return;
      const supported = typeof Notification !== "undefined";
      setDesktopAvailable(supported);
      if (!supported) return;
      const stored =
        window.localStorage.getItem(DESKTOP_STORAGE_KEY) === "true";
      setDesktopEnabled(stored && Notification.permission === "granted");
    });
    return () => {
      active = false;
    };
  }, []);

  React.useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void load(true);
    });
    const timer = window.setInterval(() => {
      void load(true);
    }, POLL_INTERVAL_MS);

    const onFocus = () => void load(true);
    const onVisibility = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [load]);

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const handleToggle = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next) void load(true);
      return next;
    });
  };

  const handleMarkAllRead = async () => {
    mutationVersionRef.current += 1;
    setMarkingAll(true);
    try {
      const response = await fetch("/api/notifications", {
        method: "PATCH",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      await load(false);
    } catch {
      setError("Could not mark all notifications read.");
    } finally {
      setMarkingAll(false);
    }
  };

  const handleMarkRead = async (id: string) => {
    mutationVersionRef.current += 1;
    setBusyId(id);
    try {
      const response = await fetch(
        `/api/notifications/${encodeURIComponent(id)}`,
        {
          method: "PATCH",
          headers: { Accept: "application/json" },
        }
      );
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      await load(false);
    } catch {
      setError("Could not mark notification read.");
    } finally {
      setBusyId(null);
    }
  };

  const handleDismiss = async (id: string) => {
    mutationVersionRef.current += 1;
    setBusyId(id);
    try {
      const response = await fetch(
        `/api/notifications/${encodeURIComponent(id)}`,
        {
          method: "DELETE",
          headers: { Accept: "application/json" },
        }
      );
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      setItems((prev) => prev.filter((item) => item.id !== id));
      await load(false);
    } catch {
      setError("Could not dismiss notification.");
    } finally {
      setBusyId(null);
    }
  };

  const handleEnableDesktop = async () => {
    if (typeof Notification === "undefined") return;
    try {
      const permission = await Notification.requestPermission();
      const granted = permission === "granted";
      setDesktopEnabled(granted);
      if (typeof window !== "undefined") {
        window.localStorage.setItem(DESKTOP_STORAGE_KEY, String(granted));
      }
    } catch {
      setDesktopEnabled(false);
    }
  };

  const grouped = React.useMemo(() => {
    const map = new Map<NotificationKind, NotificationItem[]>();
    for (const kind of KIND_ORDER) map.set(kind, []);
    for (const item of items) {
      const list = map.get(item.kind);
      if (list) list.push(item);
    }
    return KIND_ORDER.map((kind) => ({
      kind,
      label: KIND_LABELS[kind],
      items: map.get(kind) ?? [],
    })).filter((group) => group.items.length > 0);
  }, [items]);

  const badgeText = unreadTotal > 99 ? "99+" : String(unreadTotal);
  const showDesktopCta =
    desktopAvailable &&
    !desktopEnabled &&
    typeof Notification !== "undefined" &&
    Notification.permission !== "denied";

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={handleToggle}
        aria-label={
          unreadTotal > 0
            ? `Notifications (${unreadTotal} unread)`
            : "Notifications"
        }
        aria-haspopup="true"
        aria-expanded={open}
        title="Notifications"
        className={cn(
          "relative inline-flex h-8 w-8 items-center justify-center rounded-[4px] border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]",
          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
        )}
      >
        <Bell className="h-4 w-4" aria-hidden="true" />
        {unreadTotal > 0 ? (
          <span className="absolute -right-1.5 -top-1.5 inline-flex min-w-[16px] items-center justify-center rounded-full border border-[var(--surface-raised)] bg-[var(--danger)] px-1 font-data text-[10px] font-semibold leading-4 text-white">
            {badgeText}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="Notifications"
          className="absolute right-0 z-50 mt-2 w-[360px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-[8px] border border-[var(--border)] bg-[var(--surface-raised)] shadow-[0_10px_30px_rgba(34,35,31,0.14)]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2">
            <div className="flex items-center gap-2">
              <BellRing className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
              <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                Notifications
              </span>
              {unreadTotal > 0 ? (
                <span className="rounded-[4px] bg-[var(--accent-soft)] px-1.5 py-0.5 font-data text-[11px] font-medium text-[var(--accent)]">
                  {unreadTotal} unread
                </span>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => void handleMarkAllRead()}
              disabled={markingAll || unreadTotal === 0}
              className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Mark all read
            </button>
          </div>

          {showDesktopCta ? (
            <div className="border-b border-[var(--border)] bg-[var(--surface)] px-3 py-2">
              <button
                type="button"
                onClick={() => void handleEnableDesktop()}
                className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--accent)] hover:underline"
              >
                <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                Enable desktop alerts
              </button>
            </div>
          ) : null}

          {error ? (
            <div className="border-b border-[#E4B8B4] bg-[#F8EAE8] px-3 py-2 text-[11px] text-[var(--danger)]">
              {error}
            </div>
          ) : null}

          <div className="max-h-[420px] overflow-y-auto">
            {grouped.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
                <Inbox
                  className="h-6 w-6 text-[var(--text-tertiary)]"
                  aria-hidden="true"
                />
                <p className="text-[12px] font-medium text-[var(--text-primary)]">
                  You&apos;re all caught up
                </p>
                <p className="max-w-[240px] text-[11px] text-[var(--text-secondary)]">
                  New high-match jobs, due follow-ups, interviews, and offer
                  deadlines will appear here.
                </p>
              </div>
            ) : (
              grouped.map((group) => (
                <div key={group.kind}>
                  <div className="sticky top-0 z-10 flex items-center justify-between bg-[var(--surface-muted)] px-3 py-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
                      {group.label}
                    </span>
                    <span className="font-data text-[10px] text-[var(--text-tertiary)]">
                      {group.items.length}
                    </span>
                  </div>
                  <ul className="divide-y divide-[var(--border)]">
                    {group.items.map((item) => {
                      const unread = !item.readAt;
                      return (
                        <li
                          key={item.id}
                          className={cn(
                            "group flex items-start gap-2 px-3 py-2.5",
                            unread ? "bg-[var(--accent-soft)]/40" : ""
                          )}
                        >
                          <span
                            aria-hidden="true"
                            className={cn(
                              "mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full",
                              unread
                                ? severityClass(item.severity)
                                : "bg-[var(--border)]"
                            )}
                          />
                          <div className="min-w-0 flex-1">
                            <Link
                              href={notificationHref(item)}
                              onClick={() => {
                                setOpen(false);
                                if (unread) void handleMarkRead(item.id);
                              }}
                              className="block truncate text-[12px] font-medium text-[var(--text-primary)] hover:text-[var(--accent)] hover:underline"
                            >
                              {item.title}
                            </Link>
                            {item.body ? (
                              <p className="mt-0.5 line-clamp-2 text-[11px] text-[var(--text-secondary)]">
                                {item.body}
                              </p>
                            ) : null}
                            <p className="mt-0.5 font-data text-[10px] text-[var(--text-tertiary)]">
                              {formatDateTime(item.createdAt)}
                            </p>
                          </div>
                          <div className="flex shrink-0 flex-col items-center gap-1">
                            {unread ? (
                              <button
                                type="button"
                                onClick={() => void handleMarkRead(item.id)}
                                disabled={busyId === item.id}
                                aria-label={`Mark "${item.title}" read`}
                                title="Mark read"
                                className="inline-flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--accent)] disabled:opacity-50"
                              >
                                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => void handleDismiss(item.id)}
                              disabled={busyId === item.id}
                              aria-label={`Dismiss "${item.title}"`}
                              title="Dismiss"
                              className="inline-flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--danger)] disabled:opacity-50"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))
            )}
          </div>

          <div className="border-t border-[var(--border)] px-3 py-1.5 text-[10px] text-[var(--text-tertiary)]">
            {Object.values(unreadCounts).some((value) => (value ?? 0) > 0)
              ? "Unread items refresh every 45 seconds."
              : "No unread notifications. Polling every 45 seconds."}
          </div>
        </div>
      ) : null}
    </div>
  );
}
