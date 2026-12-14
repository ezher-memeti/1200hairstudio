"use client";
import CustomerCalendarHistory from "./CustomerCalendarHistory";
import { useActionToast } from "@/components/notifications/ActionFeedback";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import {
  CalendarDays,
  Check,
  Copy,
  Info,
  Link2,
  RefreshCw,
} from "lucide-react";
import {
  customerCalendarRequest,
  type CustomerCalendarStatus,
} from "@/lib/customer-calendar/client";
const button =
  "inline-flex min-h-11 items-center justify-center gap-2 border border-border px-4 py-3 text-xs text-foreground-secondary transition-colors hover:border-accent hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-40";
const known = [
  "connected",
  "authorization",
  "invalid_state",
  "wrong_account",
  "missing_refresh_token",
  "stale_connection",
  "disabled",
  "forbidden",
  "unauthenticated",
  "provisioning_unknown",
  "calendar_missing",
  "ownership_conflict",
  "configuration",
  "storage",
  "rate_limited",
  "draining",
  "not_connected",
  "unavailable",
  "rotate_required",
];
export default function CustomerCalendarSection() {
  const ux = useTranslations("calendarUx");
  const t = useTranslations("customerCalendar"),
    locale = useLocale(),
    params = useSearchParams(),
    id = useId();
  const [data, setData] = useState<CustomerCalendarStatus | null>(null),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(""),
    [urls, setUrls] = useState<{ https: string; webcal: string } | null>(null),
    [copied, setCopied] = useState(false),
    [confirm, setConfirm] = useState<
      "disconnect" | "revoke" | "rotate" | "replace" | "verify" | null
    >(null),
    dialog = useRef<HTMLDialogElement>(null),
    urlField = useRef<HTMLInputElement>(null),
    loadSequence = useRef(0);
  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    try {
      const s = await customerCalendarRequest<CustomerCalendarStatus>("status");
      if (sequence !== loadSequence.current) return;
      setData(s);
      setNotice((current) => (current === "unavailable" ? "" : current));
      if (!s.apple.active || !s.appleEnabled) setUrls(null);
    } catch {
      if (sequence === loadSequence.current) setNotice("unavailable");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const code = params.get("calendar");
    if (code && known.includes(code)) setNotice(code);
  }, [params]);
  useEffect(() => {
    const element = dialog.current;
    if (confirm) {
      element?.showModal();
      return () => element?.close();
    }
    element?.close();
  }, [confirm]);
  const message = (code: string) =>
    t(`errors.${known.includes(code) ? code : "unavailable"}`);
  async function action(name: string) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const result = await customerCalendarRequest<{
        code?: string;
        https?: string;
        webcal?: string;
      }>(name, ["apple", "resume", "sync"].includes(name) ? {} : { confirm: true });
      if (result.https && result.webcal) {
        setUrls({ https: result.https, webcal: result.webcal });
        setCopied(false);
        if (name === "apple")
          window.open(result.webcal, "_self", "noopener,noreferrer");
      }
      if (name === "revoke") setUrls(null);
      if (["sync", "verify"].includes(name)) setNotice(result.code ?? "syncQueued");
      setConfirm(null);
      await load();
      window.dispatchEvent(new Event("customer-calendar-updated"));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "unavailable");
    } finally {
      setBusy(false);
    }
  }
  async function copy() {
    if (!urls) return;
    try {
      await navigator.clipboard.writeText(urls.https);
      setCopied(true);
    } catch {
      urlField.current?.focus();
      urlField.current?.select();
      setNotice("copy");
    }
  }
  useActionToast(notice ? (notice === "copy" ? t("copyUnavailable") : ["upToDate", "syncQueued", "syncChecking", "syncAttention"].includes(notice) ? t(notice) : message(notice)) : "", notice === "copy" ? "warning" : ["connected", "saved", "disconnected", "upToDate"].includes(notice) ? "success" : ["syncQueued", "syncChecking", "syncAttention"].includes(notice) ? "info" : "error");
  if (!data)
    return (
      <section
        id="customer-calendar"
        tabIndex={-1}
        aria-label={t("heading")}
        className="scroll-mt-24 space-y-3 border-t border-border pt-7"
      >
        <h2 className="font-display text-2xl">{t("heading")}</h2>
        <p role="status" className="text-xs leading-5 text-foreground-muted">
          {notice ? message(notice) : ux("checking")}
        </p>
        {notice && (
          <button type="button" className={button} onClick={load}>
            {ux("retry")}
          </button>
        )}
      </section>
    );
  const status = data.google?.status,
    googleLinked = status && status !== "disconnected";
  return (
    <section
      tabIndex={-1}
      id="customer-calendar"
      className="scroll-mt-24 space-y-5 border-t border-border pt-7"
      aria-labelledby={`${id}-title`}
    >
      <header className="flex items-start gap-3">
        <CalendarDays
          size={20}
          strokeWidth={1.4}
          aria-hidden="true"
          className="mt-1 shrink-0 text-accent"
        />
        <div>
          <h2
            id={`${id}-title`}
            className="font-display text-2xl text-foreground"
          >
            {t("heading")}
          </h2>
          <p className="mt-2 max-w-2xl text-xs leading-5 text-foreground-secondary">
            {t("intro")}
          </p>
        </div>
      </header>
      <p className="text-xs text-foreground-muted">
        {t("reminderLabel")}: {t(`reminders.${data.reminderMinutes}`)}
      </p>
      {!data.available && (
        <p className="text-xs text-foreground-secondary">{t("paused")}</p>
      )}
      <div className="grid min-w-0 gap-4 md:grid-cols-2">
        <div className="min-w-0 space-y-3 border border-border p-4">
          <h3 className="flex items-center gap-2 text-sm text-foreground">
            <CalendarDays
              size={16}
              aria-hidden="true"
              className="text-accent"
            />
            {t("google")}
          </h3>
          <p role="status" className="text-xs text-foreground-muted">
            {googleLinked
              ? data.google?.enabled
                ? t(data.google.delayed ? "syncDelayed" : "googleReady")
                : status === "connecting"
                  ? t("connecting")
                  : status === "reconnect_required"
                    ? t("reconnectRequired")
                    : t("paused")
              : t("notConnected")}
          </p>
          <p className="text-xs leading-5 text-foreground-secondary">
            {t("googleConsent")}
          </p>
          <div className="flex flex-wrap gap-2">
            <a
              href={`/api/customer/integrations/google-calendar/connect?locale=${locale}`}
              className={`${button} ${!data.googleEnabled ? "opacity-40" : ""}`}
              aria-disabled={!data.googleEnabled}
              tabIndex={data.googleEnabled ? undefined : -1}
              onClick={(event) => {
                if (!data.googleEnabled) event.preventDefault();
              }}
            >
              {t(googleLinked ? "reconnect" : "connectGoogle")}
            </a>
            {googleLinked && (
              <button
                type="button"
                className={button}
                disabled={busy}
                onClick={() => setConfirm("disconnect")}
              >
                {t("disconnect")}
              </button>
            )}
            {data.google?.enabled && data.googleEnabled && <>
              <button type="button" className={button} disabled={busy} onClick={() => action("sync")}>{t("sync")}</button>
              <button type="button" className={button} disabled={busy} onClick={() => setConfirm("verify")}>{t("verifyExternal")}</button>
            </>}
            {data.google?.canResume && data.googleEnabled && (
              <button
                type="button"
                className={button}
                disabled={busy}
                onClick={() => action("resume")}
              >
                {t("resume")}
              </button>
            )}
            {data.google?.canReplace && data.googleEnabled && (
              <button
                type="button"
                className={button}
                disabled={busy}
                onClick={() => setConfirm("replace")}
              >
                {t("replace")}
              </button>
            )}
          </div>
        </div>
        <div className="min-w-0 space-y-3 border border-border p-4">
          <h3 className="flex items-center gap-2 text-sm text-foreground">
            <Link2 size={16} aria-hidden="true" className="text-accent" />
            {t("apple")}
          </h3>
          <p role="status" className="text-xs text-foreground-muted">
            {data.apple.active && data.appleEnabled && data.apple.confirmed
              ? ux("appleConfirmedShort")
              : t(
                  data.apple.active
                    ? data.appleEnabled
                      ? "subscriptionReady"
                      : "paused"
                    : "notConnected",
                )}
          </p>
          <p className="text-xs leading-5 text-foreground-secondary">
            {t("appleConsent")}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={button}
              disabled={busy || !data.appleEnabled}
              onClick={() => action("apple")}
            >
              {t(data.apple.active ? "openSubscription" : "connectApple")}
            </button>
            {data.apple.active && (
              <>
                <button
                  type="button"
                  className={button}
                  disabled={busy || !data.appleEnabled}
                  onClick={() => setConfirm("rotate")}
                >
                  {t("rotate")}
                </button>
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => setConfirm("revoke")}
                >
                  {t("revoke")}
                </button>
              </>
            )}
          </div>
          {data.apple.active && data.appleEnabled && !data.apple.confirmed && (
            <button
              type="button"
              disabled={busy}
              className={button}
              onClick={() => action("confirm-apple")}
            >
              {ux("confirmApple")}
            </button>
          )}
          {urls && (
            <div className="min-w-0 space-y-3 border-t border-border pt-3">
              <a
                href={urls.webcal}
                rel="noreferrer"
                className="inline-flex min-h-11 items-center text-xs text-accent underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                {t("openSubscription")}
              </a>
              <label className="block text-xs text-foreground-muted">
                {t("privateUrl")}
                <input
                  ref={urlField}
                  readOnly
                  value={urls.https}
                  autoComplete="off"
                  spellCheck={false}
                  className="mt-2 min-h-11 w-full min-w-0 border border-border bg-background px-3 text-xs text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                />
              </label>
              <button type="button" className={button} onClick={copy}>
                {copied ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Copy size={14} aria-hidden="true" />
                )}
                {t(copied ? "copied" : "copy")}
              </button>
              <p className="text-xs leading-5 text-foreground-muted">
                {t("privateWarning")}
              </p>
            </div>
          )}
          <details className="border-t border-border pt-3">
            <summary className="cursor-pointer py-2 text-xs text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
              {t("appleSetup")}
            </summary>
            <ol className="mt-2 list-decimal space-y-2 pl-4 text-xs leading-5 text-foreground-secondary">
              {["appleStep1", "appleStep2", "appleStep3"].map((key) => (
                <li key={key}>{t(key)}</li>
              ))}
            </ol>
            <p className="mt-3 text-xs leading-5 text-foreground-muted">
              {t("appleTiming")}
            </p>
          </details>
        </div>
      </div>
      <p className="flex items-start gap-2 text-xs leading-5 text-foreground-muted">
        <Info
          size={15}
          className="mt-0.5 shrink-0 text-accent"
          aria-hidden="true"
        />
        <span>
          {t("disconnectInfo")} {t("pwaInfo")}
        </span>
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={load}
        className={`${button} text-foreground-muted`}
      >
        <RefreshCw size={14} aria-hidden="true" />
        {t("refresh")}
      </button>

      <dialog
        ref={dialog}
        onCancel={() => setConfirm(null)}
        aria-labelledby={`${id}-confirm`}
        className="w-[calc(100%-2rem)] max-w-md border border-border bg-background p-5 text-foreground backdrop:bg-black/70"
      >
        <h3 id={`${id}-confirm`} className="font-display text-xl">
          {t("confirmTitle")}
        </h3>
        <p className="mt-3 text-xs leading-6 text-foreground-secondary">
          {t(
            confirm === "verify" ? "verifyHelp" : confirm === "replace"
              ? "replaceHelp"
              : confirm === "rotate"
                ? "rotateHelp"
                : confirm === "revoke"
                  ? "revokeHelp"
                  : "disconnectInfo",
          )}
        </p>
        <div className="mt-5 flex flex-wrap gap-3">
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => confirm && action(confirm)}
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
      {googleLinked ? <CustomerCalendarHistory/> : null}
    </section>
  );
}
