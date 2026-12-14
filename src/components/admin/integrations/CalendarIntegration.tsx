"use client";
import Pagination from "@/components/shared/Pagination";
import { useActionToast } from "@/components/notifications/ActionFeedback";
import AdminSelect from "@/components/admin/AdminSelect";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { Link } from "@/i18n/navigation";
import AppleCalendarGuide from "./AppleCalendarGuide";
import { CalendarDays, RefreshCw, TriangleAlert, X } from "lucide-react";
const root = "/api/admin/integrations/google-calendar";
export async function calendarRequest(
  action: string,
  body?: object,
  query = "",
) {
  const response = await fetch(`${root}/${action}${query}`, {
    method: body ? (action === "settings" ? "PATCH" : "POST") : "GET",
    credentials: "same-origin",
    cache: "no-store",
    headers: body
      ? { "Content-Type": "application/json", "x-calendar-admin": "1" }
      : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok || !data.success)
    throw new Error(data.code || "unavailable");
  return data;
}
type Status = {
  configured: boolean;
  environment?: string;
  integration: {
    status: string;
    sync_enabled: boolean;
    include_customer_name: boolean;
    event_locale: string;
    google_account_email: string | null;
    google_calendar_id: string | null;
    google_calendar_name: string;
    provision_state: string;
    scanning?: boolean;
    last_successful_sync_at: string | null;
    last_sync_attempt_at?: string | null;
    last_error_code: string | null;
  } | null;
  pending: number;
  failed: number;
  activityPage?: { page:number;pageSize:number;total:number };
  activity: {
    id: string;
    appointment_id: string;
    booking_reference: string | null;
    operation: string;
    status: string;
    last_error_code: string | null;
    updated_at: string;
  }[];
  appointment?: {
    status: string;
    last_synced_at: string | null;
    href: string | null;
  };
};
const button =
  "inline-flex min-h-11 items-center justify-center gap-2 border border-border px-4 py-3 text-xs text-foreground-secondary transition-colors hover:border-accent hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40";
const codes = [
  "configuration",
  "unavailable",
  "unauthenticated",
  "forbidden",
  "invalid_request",
  "storage",
  "authorization",
  "calendar_missing",
  "ownership_conflict",
  "provisioning_unknown",
  "repeated_failure",
  "rate_limited",
  "provider",
  "network",
  "conflict",
  "malformed",
  "stopped",
  "lease_expired",
  "draining",
  "wrong_account",
  "stale_connection",
  "invalid_state",
  "missing_refresh_token",
  "connection_unavailable",
  "reconnect_required",
  "paused",
  "connected",
  "saved",
  "queued",
  "upToDate", "syncQueued", "syncChecking", "syncAttention",
];
export default function CalendarIntegration({
  compact = false,
  appointmentId,
}: {
  compact?: boolean;
  appointmentId?: string;
}) {
  const ux = useTranslations("adminCalendarUx"),
    id = useId(),
    advanced = useRef<HTMLDetailsElement>(null),
    recoveryField = useRef<HTMLInputElement>(null),
    submitting = useRef(false),
    loadVersion = useRef(0),
    statusError = useRef(false);
  const t = useTranslations("googleCalendar"),
    locale = useLocale(),
    params = useSearchParams();
  const [data, setData] = useState<Status | null>(null),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const [activityRequest,setActivityRequest] = useState({page:1,pageSize:20,status:"all"});
  const [activityLoading,setActivityLoading] = useState(false);
  const paginationText = useTranslations("pagination");
  const [loadFailed, setLoadFailed] = useState(false);
  const [syncDraft, setSyncDraft] = useState<boolean | null>(null);
  const [names, setNames] = useState(false),
    [language, setLanguage] = useState("de"),
    [calendarId, setCalendarId] = useState("");
  const [confirm, setConfirm] = useState<"disconnect" | "replace" | "verify" | null>(null),
    dialog = useRef<HTMLDialogElement>(null);
  const notice = useCallback((error: unknown) => {
    const code = error instanceof Error ? error.message : "unavailable";
    return codes.includes(code) ? code : "unavailable";
  }, []);
  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    setActivityLoading(true);
    try {
      const result: Status = await calendarRequest(
        "status",
        undefined,
        `?${new URLSearchParams({page:String(activityRequest.page),pageSize:String(activityRequest.pageSize),status:activityRequest.status,...appointmentId?{appointmentId}:{}})}`,
      );
      if (version !== loadVersion.current) return;
      setData(result);
      setLoadFailed(false);
      if (statusError.current) {
        setMessage("");
        statusError.current = false;
      }
      if (result.integration) {
        setNames(result.integration.include_customer_name);
        setLanguage(result.integration.event_locale);
      }
    } catch (error) {
      if (version === loadVersion.current) {
        statusError.current = true;
        setLoadFailed(true);
        setMessage(notice(error));
      }
    }
    finally { if (version === loadVersion.current) setActivityLoading(false); }
  }, [appointmentId, notice, activityRequest]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const code = params.get("calendar");
    if (code && codes.includes(code)) setMessage(code);
  }, [params]);
  useEffect(() => {
    const element = dialog.current;
    if (confirm) {
      element?.showModal();
      const previous = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = previous;
        element?.close();
      };
    }
    element?.close();
  }, [confirm]);
  async function action(name: string, body: object = {}) {
    if (submitting.current) return;
    submitting.current = true;
    statusError.current = false;
    setBusy(true);
    setMessage("");
    try {
      const result = await calendarRequest(name, body);
      setConfirm(null);
      setMessage(
        name === "sync" && ["upToDate", "syncQueued", "syncChecking", "syncAttention"].includes(result.code) ? result.code :
        name === "settings"
          ? "saved"
          : name === "disconnect"
            ? "disconnected"
            : ["replace", "recover"].includes(name)
              ? "connected"
              : "queued",
      );
      await load();
    } catch (error) {
      setMessage(notice(error));
      await load();
    } finally {
      submitting.current = false;
      setSyncDraft(null);
      setBusy(false);
    }
  }
  const integration = data?.integration;
  const status = !integration
    ? "not_connected"
    : integration.status !== "connected"
      ? integration.status
      : data?.failed || integration.last_error_code
        ? "error"
        : data?.pending || integration.scanning
          ? "pending"
          : integration.sync_enabled
            ? "up_to_date"
            : "paused";
  const text = (code: string) =>
    t(
      (codes.includes(code) ||
      [
        "not_connected",
        "disconnected",
        "connecting",
        "error",
        "failed",
        "pending",
        "up_to_date",
        "disabled",
        "synced",
        "not_synced",
        "completed",
        "superseded",
        "processing",
        "reconcile",
        "delete",
      ].includes(code)
        ? code
        : "unavailable") as "connected",
    );
  const date = (value: string | null | undefined) =>
    value
      ? new Intl.DateTimeFormat(locale === "de" ? "de-CH" : "en-GB", {
          timeZone: "Europe/Zurich",
          dateStyle: "medium",
          timeStyle: "short",
        }).format(new Date(value))
      : t("never");
  const recover = Boolean(
    integration &&
    (integration.provision_state === "uncertain" ||
      ["calendar_missing", "provisioning_unknown"].includes(
        integration.last_error_code ?? "",
      )),
  );
  const reconnect = Boolean(
    integration &&
    ((integration.status === "reconnect_required" &&
      !recover &&
      integration.last_error_code !== "ownership_conflict") ||
      ["authorization", "wrong_account", "missing_refresh_token"].includes(
        integration.last_error_code ?? "",
      )),
  );
  const feedback =
    ["upToDate", "syncQueued", "syncChecking", "syncAttention"].includes(message) ? t(message) :
    message === "queued"
      ? ux("queued")
      : message === "connected"
        ? ux("connected")
        : message
          ? message === "draining"
            ? ux("draining")
            : ["saved", "disconnected"].includes(message)
              ? text(message)
              : recover
                ? ux("recoveryHelp")
                : reconnect
                  ? ux("reconnectHelp")
                  : ux("requestFailed")
          : "";
  useActionToast(compact ? (message ? text(message) : "") : feedback, ["saved", "connected", "disconnected", "upToDate"].includes(message) ? "success" : ["queued", "draining", "syncQueued", "syncChecking", "syncAttention"].includes(message) ? "info" : "error");
  if (compact)
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-3 border border-border px-3 py-2 text-xs text-foreground-muted">
        <CalendarDays size={16} aria-hidden="true" />
        <span>
          {appointmentId && data?.appointment
            ? text(data.appointment.status)
            : text(status)}
        </span>
        <Link
          href="/admin/settings/integrations"
          className="text-accent underline underline-offset-4"
        >
          {t("settingsLink")}
        </Link>
        {integration?.sync_enabled && (
          <button
            type="button"
            disabled={busy}
            className="min-h-11 text-foreground-secondary"
            onClick={() =>
              action(
                appointmentId ? "retry" : "sync",
                appointmentId ? { appointmentId } : {},
              )
            }
          >
            {t(appointmentId ? "retry" : "sync")}
          </button>
        )}
        {data?.appointment?.last_synced_at && (
          <span>{date(data.appointment.last_synced_at)}</span>
        )}
        {data?.appointment?.href && (
          <a
            className="text-accent underline"
            href={data.appointment.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t("open")}
          </a>
        )}

      </div>
    );
  const linked = Boolean(integration && integration.status !== "disconnected");
  const ready = Boolean(
    integration &&
    integration.provision_state === "ready" &&
    integration.google_calendar_id &&
    ["connected", "paused"].includes(integration.status),
  );
  const attention = Boolean(
    recover ||
    reconnect ||
    data?.failed ||
    integration?.last_error_code ||
    integration?.status === "error",
  );
  const showRecovery = () => {
    if (advanced.current) {
      advanced.current.open = true;
      (recover
        ? recoveryField.current
        : advanced.current.querySelector<HTMLElement>("summary")
      )?.focus();
      advanced.current.scrollIntoView({ block: "nearest" });
    }
  };
  const connectionLabel = loadFailed
    ? "unavailable"
    : !data
      ? "loading"
      : !data.configured
        ? "unavailable"
        : !linked
          ? "notConnected"
          : integration?.status === "connecting"
            ? "connecting"
            : reconnect
              ? "reconnect"
              : ready
                ? "connected"
                : "unavailable";

  return (
    <section
      className="min-w-0 space-y-5 border border-border bg-background-secondary p-4 sm:p-6"
      aria-labelledby={`${id}-heading`}
    >
      <header className="flex items-start gap-3">
        <CalendarDays
          size={22}
          strokeWidth={1.4}
          className="mt-1 shrink-0 text-accent"
          aria-hidden="true"
        />
        <div className="min-w-0">
          <h2
            id={`${id}-heading`}
            className="font-admin-display text-2xl text-foreground"
          >
            {ux("studio")}
          </h2>
          <p className="mt-2 max-w-2xl text-xs leading-5 text-foreground-secondary">
            {ux("intro")}
          </p>
        </div>
      </header>
      <div className="grid min-w-0 items-start gap-4 md:grid-cols-2">
        <div className="min-w-0 space-y-3 border border-border bg-background/30 p-4">
          <h3 className="flex items-center gap-2 text-sm text-foreground">
            <CalendarDays
              size={17}
              strokeWidth={1.4}
              className="text-accent"
              aria-hidden="true"
            />
            {ux("google")}
          </h3>
          <p role="status" className="text-xs text-foreground-muted">
            {ux(connectionLabel)}
          </p>
          {ready && (
            <p className="break-words text-sm text-foreground">
              {integration?.google_calendar_name}
            </p>
          )}
          {integration?.google_account_email && linked && (
            <p className="break-all text-xs text-foreground-muted">
              {integration.google_account_email}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {(!linked || reconnect) && (
              <a
                aria-disabled={!data?.configured || busy}
                tabIndex={!data?.configured || busy ? -1 : undefined}
                onClick={(event) => {
                  if (!data?.configured || busy) event.preventDefault();
                }}
                href={`${root}/connect?locale=${locale}`}
                className={`${button} ${!data?.configured || busy ? "opacity-40" : ""}`}
              >
                {t(reconnect ? "reconnect" : "connect")}
              </a>
            )}
            {ready && integration?.google_calendar_id && (
              <a
                className={button}
                href={`https://calendar.google.com/calendar/u/0/r?cid=${encodeURIComponent(integration.google_calendar_id)}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                {ux("manage")}
              </a>
            )}
            {linked && (
              <button
                type="button"
                disabled={busy}
                className={button}
                onClick={() => setConfirm("disconnect")}
              >
                {t("disconnect")}
              </button>
            )}
          </div>
          {linked && (
            <div className="space-y-2 border-t border-border pt-3">
              <label className="flex min-h-11 items-center justify-between gap-3 text-xs leading-5 text-foreground">
                <span>{ux("automatic")}</span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={syncDraft ?? Boolean(integration?.sync_enabled)}
                  disabled={busy || !ready}
                  onChange={(e) => {
                    setSyncDraft(e.target.checked);
                    void action("settings", { enabled: e.target.checked });
                  }}
                  className="mt-0.5 size-5 shrink-0 accent-[#a8845b]"
                />
              </label>
              <p className="text-xs leading-5 text-foreground-muted">
                {syncDraft !== null
                  ? ux("updating")
                  : attention
                    ? ux("syncAttention")
                    : integration?.sync_enabled
                      ? data?.pending || integration?.scanning
                        ? t("synchronizing")
                        : ux("active")
                      : ux("paused")}
              </p>
            </div>
          )}
        </div>
        <AppleCalendarGuide providerCard />
      </div>
      {!data?.configured && data && (
        <p className="text-xs leading-5 text-foreground-secondary">
          {ux("unavailableHelp")}
        </p>
      )}
      {(attention || (linked && integration?.status === "connecting")) && (
        <div
          role="alert"
          className="flex min-w-0 items-start gap-3 border-l border-accent pl-3 text-xs leading-5 text-foreground-secondary"
        >
          <TriangleAlert
            size={16}
            className="mt-0.5 shrink-0 text-accent"
            aria-hidden="true"
          />
          <div>
            <p>
              {recover
                ? ux("recoveryHelp")
                : reconnect
                  ? ux("reconnectHelp")
                  : integration?.status === "connecting"
                    ? ux("connectingHelp")
                    : ux("attention")}
            </p>
            {!reconnect && (
              <button
                type="button"
                className="mt-1 min-h-11 text-accent underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                onClick={showRecovery}
              >
                {ux(recover ? "recoveryOptions" : "review")}
              </button>
            )}
          </div>
        </div>
      )}
      {(!data || integration?.status === "connecting") && (
        <button type="button" className={button} disabled={busy} onClick={load}>
          <RefreshCw size={14} aria-hidden="true" />
          {t("refresh")}
        </button>
      )}

      <details ref={advanced} className="border-t border-border pt-3">
        <summary className="min-h-11 cursor-pointer py-2 text-xs text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
          {ux("advanced")}
        </summary>
        <div className="mt-4 min-w-0 space-y-5">
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={load}
          >
            <RefreshCw size={14} aria-hidden="true" />
            {t("refresh")}
          </button>
          {data && !data.configured && (
            <p className="text-xs leading-5 text-foreground-secondary">
              {t("configuration")}
            </p>
          )}

          <p className="text-xs leading-5 text-foreground-muted">
            {t("connectionHelp")}
          </p>
          {data?.environment && data.environment !== "production" && (
            <p className="text-xs text-foreground-muted">
              {t("nonproduction")}
            </p>
          )}
          {integration && (
            <>
              <dl className="grid min-w-0 gap-4 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-foreground-muted">
                    {ux("detailedStatus")}
                  </dt>
                  <dd className="mt-1">{text(status)}</dd>
                </div>
                <div>
                  <dt className="text-foreground-muted">{t("lastSync")}</dt>
                  <dd className="mt-1">
                    {date(integration.last_successful_sync_at)}
                  </dd>
                </div>
                <div>
                  <dt className="text-foreground-muted">{ux("lastAttempt")}</dt>
                  <dd className="mt-1">
                    {date(integration.last_sync_attempt_at)}
                  </dd>
                </div>
                <div className="flex flex-wrap gap-5">
                  <div>
                    <dt className="text-foreground-muted">{t("pending")}</dt>
                    <dd className="mt-1">{data.pending}</dd>
                  </div>
                  <div>
                    <dt className="text-foreground-muted">{t("failed")}</dt>
                    <dd className="mt-1">{data.failed}</dd>
                  </div>
                </div>
              </dl>
              {integration.last_error_code && (
                <p className="text-xs leading-5 text-foreground-secondary">
                  {text(integration.last_error_code)}
                </p>
              )}
              <div className="space-y-3">
                <label className="flex min-h-11 items-center justify-between gap-3 text-xs leading-5">
                  <span>{t("names")}</span>
                  <input
                    type="checkbox"
                    checked={names}
                    disabled={busy}
                    onChange={(e) => setNames(e.target.checked)}
                    className="size-5 shrink-0 accent-[#a8845b]"
                  />
                </label>
                <p className="text-xs leading-5 text-foreground-muted">
                  {t("namesHelp")}
                </p>
                <label className="block text-xs">
                  {t("language")}
                  <AdminSelect aria-label={t("language")} disabled={busy} value={language} onChange={setLanguage} className="mt-2 sm:max-w-xs" options={[{value:"de",label:t("de"),localize:false},{value:"en",label:t("en"),localize:false}]}/>

                </label>
                <p className="text-xs leading-5 text-foreground-muted">
                  {t("privacy")}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={button}
                    disabled={busy || !ready}
                    onClick={() =>
                      action("settings", {
                        includeCustomerName: names,
                        locale: language,
                      })
                    }
                  >
                    {t("save")}
                  </button>
                  <button
                    type="button"
                    className={button}
                    disabled={busy || !integration.sync_enabled}
                    onClick={() => action("sync")}
                  >
                    {t("sync")}
                  </button>
                  <button type="button" className={button} disabled={busy || !integration.sync_enabled} onClick={() => setConfirm("verify")}>{t("verifyExternal")}</button>
                  {data.failed > 0 && (
                    <button
                      type="button"
                      className={button}
                      disabled={busy || !integration.sync_enabled}
                      onClick={() => action("retry")}
                    >
                      {t("retry")}
                    </button>
                  )}
                </div>
              </div>
              {recover && (
                <div className="space-y-3 border-t border-border pt-4">
                  <h3 className="text-sm text-foreground">{t("recover")}</h3>
                  <p className="text-xs leading-5 text-foreground-secondary">
                    {t("recoverHelp")}
                  </p>
                  <label className="block text-xs text-foreground-muted">
                    {t("calendarId")}
                    <input
                      ref={recoveryField}
                      value={calendarId}
                      onChange={(e) => setCalendarId(e.target.value)}
                      maxLength={256}
                      className="mt-2 min-h-11 w-full border border-border bg-background px-3 text-sm text-foreground"
                    />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className={button}
                      disabled={busy || !calendarId.trim()}
                      onClick={() =>
                        action("recover", {
                          confirm: true,
                          calendarId: calendarId.trim(),
                        })
                      }
                    >
                      {t("recover")}
                    </button>
                    <button
                      type="button"
                      className={button}
                      disabled={busy || integration.sync_enabled}
                      onClick={() => setConfirm("replace")}
                    >
                      {t("replace")}
                    </button>
                  </div>
                </div>
              )}
              <div className="border-t border-border pt-4">
                <h3 className="text-sm text-foreground">{t("activity")}</h3>
                <div className="my-3 max-w-xs"><AdminSelect aria-label={paginationText("status")} value={activityRequest.status} onChange={status=>setActivityRequest(r=>({...r,page:1,status}))} options={["all","pending","processing","completed","failed","superseded"].map(value=>({value,label:value==="all"?paginationText("all"):paginationText(`statuses.${value}`),localize:false}))}/></div>
                {!data.activity.length && (
                  <p className="py-3 text-xs text-foreground-muted">
                    {t("empty")}
                  </p>
                )}
                <ul className="mt-2 divide-y divide-border">
                  {data.activity.map((row) => (
                    <li
                      key={row.id}
                      className="flex min-w-0 flex-wrap items-start justify-between gap-3 py-3 text-xs"
                    >
                      <div className="min-w-0 space-y-1">
                        <p className="break-words">
                          {text(row.operation)} ·{" "}
                          {row.booking_reference || t("reference")}
                        </p>
                        <p className="text-foreground-muted">
                          {date(row.updated_at)} · {text(row.status)}
                        </p>
                        {row.last_error_code && (
                          <p className="max-w-xl text-foreground-secondary">
                            {text(row.last_error_code)}
                          </p>
                        )}
                      </div>
                      {row.status === "failed" && (
                        <button
                          type="button"
                          className={button}
                          disabled={busy || !integration.sync_enabled}
                          onClick={() =>
                            action("retry", {
                              appointmentId: row.appointment_id,
                            })
                          }
                        >
                          {t("retry")}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
                {data.activityPage ? <Pagination {...data.activityPage} loading={activityLoading} onChange={(page,pageSize)=>setActivityRequest(r=>({...r,page,pageSize}))}/> : null}
              </div>
            </>
          )}
        </div>
      </details>
      <dialog
        ref={dialog}
        onCancel={() => setConfirm(null)}
        className="w-[calc(100%-2rem)] max-w-lg border border-border bg-background-secondary p-5 text-foreground backdrop:bg-black/70 sm:p-7"
        aria-labelledby={`${id}-confirm`}
      >
        <div className="flex items-center justify-between gap-3">
          <h3 id={`${id}-confirm`} className="text-xl">
            {t("confirmTitle")}
          </h3>
          <button
            type="button"
            className={button}
            onClick={() => setConfirm(null)}
            aria-label={t("cancel")}
          >
            <X size={16} />
          </button>
        </div>
        <p className="mt-4 text-sm leading-6 text-foreground-secondary">
          {t(confirm === "verify" ? "verifyHelp" : confirm === "replace" ? "replaceHelp" : "disconnectHelp")}
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => confirm && action(confirm, { confirm: true })}
          >
            {t("confirm")}
          </button>
          <button
            type="button"
            className={button}
            onClick={() => setConfirm(null)}
          >
            {t("cancel")}
          </button>
        </div>
      </dialog>
    </section>
  );
}
