"use client";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { useActionToast } from "@/components/notifications/ActionFeedback";
import Pagination from "@/components/shared/Pagination";
import AdminSelect from "@/components/admin/AdminSelect";
import { smsKinds } from "@/lib/sms/types";
import { getZurichDateKeyFromIso } from "@/lib/appointments/date-utils";
type Event = {
  at: string;
  status?: string;
  attempt?: number;
  error?: string;
  action?: string;
  actor?: string;
  eligible?: boolean;
};
type Message = {
  id: string;
  appointment_id: string | null;
  customer_id: string | null;
  customer_name: string;
  phone: string | null;
  is_registered: boolean;
  actor_name: string;
  created_by: string | null;
  kind: string;
  locale: string;
  status: string;
  start_at: string | null;
  series_summary?: { action: string };
  created_at: string;
  scheduled_at: string;
  dispatch_at: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  processed_at: string | null;
  attempts: number;
  max_attempts: number;
  provider_error: string | null;
  provider_sid: string | null;
  estimated_segments: number | null;
  actual_segments: number | null;
  actual_price: number | null;
  price_currency: string | null;
  message_redacted: string | null;
  delivery_timeline: Event[];
  can_retry: boolean;
  is_test: boolean;
};
type Summary = {
  sent: number;
  delivered: number;
  failed: number;
  undelivered: number;
  pending: number;
  skipped: number;
  estimatedSegments: number;
  actualSegments: number;
  unknownSegments: number;
  unknownCosts: number;
  costs: Record<string, number>;
};
const statuses = [
  "PROBLEMS",
  "PENDING",
  "PROCESSING",
  "QUEUED",
  "SENT",
  "DELIVERED",
  "UNDELIVERED",
  "FAILED",
  "CANCELLED",
  "SKIPPED",
  "SIMULATED",
  "DELIVERY_UNKNOWN",
];
const input =
  "min-h-11 w-full min-w-0 border border-border bg-background px-3 py-2 text-sm";
const button =
  "min-h-11 border border-border px-4 py-2 text-xs text-accent disabled:opacity-40";
async function read(query: string, body?: object) {
  const response = await fetch(
    "/api/admin/sms/monitor" + query,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-sms-request": "1" },
          body: JSON.stringify(body),
        }
      : { cache: "no-store" },
  );
  const value = await response.json();
  if (!value.success) throw new Error(value.code ?? "unavailable");
  return value;
}
export default function SmsMonitor({
  customerId,
  refreshKey = 0,
  initialSearch = "",
}: {
  customerId?: string;
  refreshKey?: number;
  initialSearch?: string;
}) {
  const t = useTranslations("sms"),
    m = useTranslations("smsMonitor"),
    locale = useLocale();
  const [filters, setFilters] = useState({
      search: initialSearch,
      status: "",
      kind: "",
      language: "",
      from: "",
      to: "",
    }),
    [draft, setDraft] = useState(initialSearch);
  const [page, setPage] = useState(1),
    [pageSize, setPageSize] = useState(20),
    [revision, setRevision] = useState(0),
    [rows, setRows] = useState<Message[]>([]),
    [count, setCount] = useState(0),
    [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [detail, setDetail] = useState<Message | null>(null),
    [confirm, setConfirm] = useState(false),
    [busy, setBusy] = useState(false);
  useActionToast(error, "error");
  useActionToast(notice, undefined, notice);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const query = new URLSearchParams({
      ...filters,
      page: String(page),
      pageSize: String(pageSize),
      ...(customerId ? { customer: customerId } : {}),
    });
    void read("?" + query)
      .then((result) => {
        if (active) {
          setRows(result.items);
          setCount(result.count);
          setSummary(result.summary);
        }
      })
      .catch(() => {
        if (active) setError(t("unavailable"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [filters, page, pageSize, revision, customerId, refreshKey, t]);
  const change = (key: keyof typeof filters, value: string) => {
    setFilters((current) => ({ ...current, [key]: value }));
    setPage(1);
  };
  const date = (value: string | null) =>
    value
      ? new Intl.DateTimeFormat(locale === "de" ? "de-CH" : "en-GB", {
          timeZone: "Europe/Zurich",
          dateStyle: "short",
          timeStyle: "short",
        }).format(new Date(value))
      : "—";
  const reason = (code: string | null) => {
    if (!code) return "—";
    const number = code.replace(/^twilio_/, "");
    return m.has("reasons." + number)
      ? m("reasons." + number)
      : m("reasonUnknown");
  };
  const kind = (row: Message) =>
    row.series_summary
      ? m("series") +
        " · " +
        (m.has("actions." + row.series_summary.action)
          ? m("actions." + row.series_summary.action)
          : row.series_summary.action)
      : t(`kinds.${row.kind}`);
  async function open(id: string) {
    setBusy(true);
    setError("");
    try {
      setDetail((await read("?id=" + id)).item);
      setConfirm(false);
    } catch {
      setError(t("unavailable"));
    } finally {
      setBusy(false);
    }
  }
  async function refreshStatus() {
    if (!detail || busy) return;
    setBusy(true);
    try {
      const response = await fetch("/api/admin/sms/status", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-sms-request": "1" },
        body: JSON.stringify({ id: detail.id }),
      });
      const result = await response.json();
      if (!result.success) throw new Error();
      setNotice(t("statusRefreshed"));
      setDetail(null);
      setRevision((v) => v + 1);
    } catch {
      setError(t("unavailable"));
    } finally {
      setBusy(false);
    }
  }
  async function retry() {
    if (!detail || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await read("", { id: detail.id, confirmed: true });
      setNotice(m("retryQueued"));
      setDetail(null);
      setRevision((v) => v + 1);
    } catch {
      setError(m("retryIneligible"));
    } finally {
      setConfirm(false);
      setBusy(false);
    }
  }
  return (
    <section
      className="min-w-0 space-y-5 border-t border-border pt-6"
      aria-busy={loading}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm uppercase tracking-wider">{t("history")}</h3>
        <button
          className={button}
          disabled={loading}
          onClick={() => setRevision((v) => v + 1)}
        >
          {t("refresh")}
        </button>
      </div>
      {summary && (
        <>
          <p className="text-xs text-foreground-muted">
            {m("filteredSummary")}
          </p>
          <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {(
              [
                "sent",
                "delivered",
                "failed",
                "undelivered",
                "pending",
                "skipped",
                "estimatedSegments",
                "actualSegments",
              ] as const
            ).map((key) => (
              <div key={key} className="border border-border bg-surface p-4">
                <dt className="text-xs text-foreground-muted">{m(key)}</dt>
                <dd className="mt-2 text-xl text-accent">{summary[key]}</dd>
              </div>
            ))}
            <div className="border border-border bg-surface p-4">
              <dt className="text-xs text-foreground-muted">
                {m("actualCost")}
              </dt>
              <dd className="mt-2 break-words text-accent">
                {Object.entries(summary.costs)
                  .map(
                    ([currency, value]) =>
                      `${Number(value).toFixed(6)} ${currency}`,
                  )
                  .join(" · ") || "—"}
              </dd>
            </div>
          </dl>
          <p className="text-xs text-foreground-muted">
            {m("unknownActuals", {
              segments: summary.unknownSegments,
              costs: summary.unknownCosts,
            })}
          </p>
        </>
      )}
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          change("search", draft);
        }}
      >
        <label className="min-w-0 flex-1 text-xs">
          {m("search")}
          <input
            className={input}
            maxLength={100}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        </label>
        <button className={button}>{t("applySearch")}</button>
      </form>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {(["status", "kind", "language"] as const).map((key) => (
          <label key={key} className="space-y-1 text-xs">
            {key === "kind" ? t("type") : t(key)}
            <AdminSelect
              aria-label={key === "kind" ? t("type") : t(key)}
              value={filters[key]}
              onChange={(value) => change(key, value)}
              options={[
                { value: "", label: t("all"), localize: false },
                ...(key === "status"
                  ? statuses
                  : key === "kind"
                    ? [...smsKinds, "series"]
                    : ["en", "de"]
                ).map((value) => ({
                  value,
                  label:
                    key === "status"
                      ? value === "PROBLEMS"
                        ? m("problems")
                        : t(`statuses.${value}`)
                      : key === "kind"
                        ? value === "series"
                          ? m("series")
                          : t(`kinds.${value}`)
                        : value === "en"
                          ? t("english")
                          : t("german"),
                  localize: false,
                })),
              ]}
            />
          </label>
        ))}
        {(["from", "to"] as const).map((key) => (
          <label key={key} className="space-y-1 text-xs">
            {t(key)}
            <input
              type="date"
              className={input}
              value={filters[key]}
              onChange={(e) => change(key, e.target.value)}
            />
          </label>
        ))}
      </div>
      {loading ? (
        <p role="status">{t("loading")}</p>
      ) : !rows.length ? (
        <p className="text-sm text-foreground-muted">{t("empty")}</p>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((row) => (
            <li key={row.id} className="grid min-w-0 gap-3 py-4 sm:grid-cols-2">
              <div className="min-w-0 space-y-1 break-words text-sm">
                <p>
                  {row.customer_name} ·{" "}
                  {row.is_registered ? m("registered") : t("guest")}
                  {row.is_test ? " · " + t("testRecord") : ""}
                </p>
                <p className="text-foreground-secondary">{row.phone || "—"}</p>
                <p>
                  {kind(row)} · {row.locale.toUpperCase()}
                </p>
                {row.appointment_id && row.start_at && (
                  <Link
                    className="inline-block text-accent underline underline-offset-4"
                    href={`/admin/appointments?view=day&date=${getZurichDateKeyFromIso(row.start_at)}&appointmentId=${row.appointment_id}`}
                  >
                    {t("appointment")} {row.appointment_id.slice(0, 8)}
                  </Link>
                )}
                <p className="text-xs text-foreground-muted">
                  {m("actor")}: {row.actor_name}
                  {row.created_by ? " · " + row.created_by.slice(0, 8) : ""}
                </p>
                <button
                  className={button}
                  disabled={busy}
                  onClick={() => void open(row.id)}
                >
                  {m("details")}
                </button>
              </div>
              <div className="min-w-0 space-y-1 break-words text-xs">
                <p className="text-sm text-accent">
                  {t(`statuses.${row.status}`)}
                </p>
                <p>
                  {m("created")}: {date(row.created_at)}
                </p>
                <p>
                  {t("scheduled")}: {date(row.scheduled_at)}
                </p>
                <p>
                  {t("processed")}: {date(row.processed_at)}
                </p>
                <p>
                  {m("estimatedSegments")}: {row.estimated_segments ?? "—"} ·{" "}
                  {m("actualSegments")}: {row.actual_segments ?? "—"}
                </p>
                <p>
                  {m("actualCost")}:{" "}
                  {row.actual_price === null
                    ? "—"
                    : `${row.actual_price} ${row.price_currency ?? ""}`}
                </p>
                <p>
                  {m("attempts")}: {row.attempts}/{row.max_attempts}
                </p>
                {row.provider_error && (
                  <p className="text-error">
                    {reason(row.provider_error)} ({row.provider_error})
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Pagination
        page={page}
        pageSize={pageSize}
        total={count}
        loading={loading}
        onChange={(next, size) => {
          setPage(next);
          setPageSize(size);
        }}
      />
      {detail && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center overflow-y-auto bg-background/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sms-detail-title"
        >
          <div className="my-auto w-full max-w-2xl space-y-4 border border-border bg-surface p-5 sm:p-7">
            <div className="flex justify-between gap-3">
              <h3 id="sms-detail-title" className="font-admin-display text-2xl">
                {m("details")}
              </h3>
              <button
                className={button}
                onClick={() => {
                  setDetail(null);
                  setConfirm(false);
                }}
              >
                {m("close")}
              </button>
            </div>
            <p className="break-words text-sm">
              {detail.customer_name} · {detail.phone} · {kind(detail)} ·{" "}
              {detail.locale.toUpperCase()}
            </p>
            <pre className="whitespace-pre-wrap break-words border border-border p-4 font-sans text-sm">
              {detail.message_redacted ?? m("snapshotUnavailable")}
            </pre>
            {detail.is_test && /^SM[0-9a-f]{32}$/i.test(detail.provider_sid ?? "") && (
              <button
                className={button}
                disabled={busy}
                onClick={() => void refreshStatus()}
              >
                {t("refreshDelivery")}
              </button>
            )}
            <p className="break-all text-xs">
              Twilio SID · {detail.provider_sid ?? "—"}
            </p>
            <p className="text-xs">
              {reason(detail.provider_error)} {detail.provider_error}
            </p>
            <div className="flex flex-wrap gap-3 text-sm text-accent">
              {detail.customer_id && (
                <Link
                  href={`/admin/customers?customerId=${detail.customer_id}`}
                >
                  {m("customer")}
                </Link>
              )}
              {detail.appointment_id && detail.start_at && (
                <Link
                  href={`/admin/appointments?view=day&date=${getZurichDateKeyFromIso(detail.start_at)}&appointmentId=${detail.appointment_id}`}
                >
                  {t("appointment")}
                </Link>
              )}
              {detail.series_summary && (
                <Link href="/admin/appointments#recurring-bookings">
                  {m("series")}
                </Link>
              )}
            </div>
            <dl className="grid gap-2 text-xs sm:grid-cols-2">
              <div>
                {m("estimatedSegments")}: {detail.estimated_segments ?? "—"}
              </div>
              <div>
                {m("actualSegments")}: {detail.actual_segments ?? "—"}
              </div>
              <div>
                {m("actualCost")}:{" "}
                {detail.actual_price === null
                  ? "—"
                  : detail.actual_price + " " + (detail.price_currency ?? "")}
              </div>
              <div>
                {m("attempts")}: {detail.attempts}/{detail.max_attempts}
              </div>
              <div>
                {t("scheduled")}: {date(detail.scheduled_at)}
              </div>
              <div>
                {t("processed")}: {date(detail.processed_at)}
              </div>
              <div>
                {m("dispatch")}: {date(detail.dispatch_at)}
              </div>
              <div>
                {m("sent")}: {date(detail.sent_at)}
              </div>
              <div>
                {m("delivered")}: {date(detail.delivered_at)}
              </div>
            </dl>
            <h4 className="text-xs uppercase">{m("timeline")}</h4>
            <ul className="max-h-56 space-y-2 overflow-y-auto text-xs">
              <li>
                {date(detail.created_at)} · {m("created")}
              </li>
              {detail.delivery_timeline.map((event, index) => (
                <li key={index}>
                  {date(event.at)} ·{" "}
                  {event.status
                    ? t(`statuses.${event.status}`)
                    : event.action
                      ? m("manualRetry")
                      : ""}{" "}
                  · {m("attempts")} {event.attempt ?? "—"}
                  {event.error
                    ? " · " + reason(event.error) + " (" + event.error + ")"
                    : ""}
                  {event.actor ? " · " + event.actor : ""}
                </li>
              ))}
            </ul>
            {detail.can_retry ? (
              <div className="space-y-3 border-t border-border pt-4">
                {confirm ? (
                  <>
                    <p className="text-sm">{m("retryConfirm")}</p>
                    <button
                      disabled={busy}
                      className={button}
                      onClick={() => void retry()}
                    >
                      {m("retry")}
                    </button>
                    <button
                      className={button}
                      onClick={() => setConfirm(false)}
                    >
                      {m("close")}
                    </button>
                  </>
                ) : (
                  <button className={button} onClick={() => setConfirm(true)}>
                    {m("retry")}
                  </button>
                )}
              </div>
            ) : (
              <p className="text-xs text-foreground-muted">
                {m("retryPolicy")}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
