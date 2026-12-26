"use client";
import { useEffect, useRef, useState, useId } from "react";
import { useTranslations } from "next-intl";
import { Check, Copy, Link2 } from "lucide-react";
import { toast } from "@/lib/notifications/toast";
const button =
  "inline-flex min-h-11 items-center justify-center gap-2 border border-border px-4 py-3 text-xs text-foreground-secondary transition-colors hover:border-accent hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-40";

export type AppleAction = "apple" | "confirm-apple" | "rotate" | "revoke";
export type AppleResult = { https?: string; webcal?: string };
export default function AppleCalendarCard({
  apple,
  enabled,
  busy,
  setBusy,
  request,
  refresh,
  studio = false,
}: {
  apple: { active: boolean; confirmed?: boolean; testOnly?: boolean };
  enabled: boolean;
  busy: boolean;
  setBusy: (value: boolean) => void;
  request: (action: AppleAction) => Promise<AppleResult>;
  refresh?: () => Promise<void>;
  studio?: boolean;
}) {
  const t = useTranslations("customerCalendar"),
    ux = useTranslations("calendarUx"),
    admin = useTranslations("adminCalendarUx"),
    id = useId();
  const [urls, setUrls] = useState<Required<AppleResult> | null>(null),
    [copied, setCopied] = useState(false),
    [confirm, setConfirm] = useState<"rotate" | "revoke" | null>(null),
    dialog = useRef<HTMLDialogElement>(null),
    urlField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!apple.active || !enabled) setUrls(null);
  }, [apple.active, enabled]);
  useEffect(() => {
    const element = dialog.current;
    if (confirm) element?.showModal();
    return () => element?.close();
  }, [confirm]);
  async function copyLink(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success(t("copied"));
    } catch {
      requestAnimationFrame(() => {
        urlField.current?.focus();
        urlField.current?.select();
      });
      toast.warning(t("copyUnavailable"));
    }
  }
  async function action(name: AppleAction, copyOnly = false) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await request(name);
      setConfirm(null);
      if (result.https && result.webcal) {
        setUrls({ https: result.https, webcal: result.webcal });
        setCopied(false);
        if (copyOnly) await copyLink(result.https);
        else if (name === "apple")
          window.open(result.webcal, "_self", "noopener,noreferrer");
      }
      if (name === "revoke") setUrls(null);
      if (name === "confirm-apple") toast.success(ux("appleConfirmedShort"));
      if (name === "rotate") toast.success(t("subscriptionReady"));
      if (name === "revoke") toast.success(ux("appleDisconnected"));
      await refresh?.();
    } catch (error) {
      setConfirm(null);
      const code = error instanceof Error ? error.message : "";
      if (code === "stale_connection") setUrls(null);
      const safe = [
        "storage",
        "configuration",
        "stale_connection",
        "rotate_required",
        "rate_limited",
        "unauthenticated",
        "not_connected",
        ...(!studio ? ["disabled", "forbidden"] : []),
      ];
      toast.error(
        safe.includes(code)
          ? t(`errors.${code}`)
          : studio
            ? admin("requestFailed")
            : t("errors.unavailable"),
      );
      if (code === "stale_connection") await refresh?.();
    } finally {
      setBusy(false);
    }
  }
  function copy() {
    if (urls) void copyLink(urls.https);
  }
  return (
    <>
      <div className="min-w-0 space-y-3 border border-border p-4">
        <h3 className="flex items-center gap-2 text-sm text-foreground">
          <Link2 size={16} aria-hidden="true" className="text-accent" />
          {t("apple")}
        </h3>
        <p role="status" className="text-xs text-foreground-muted">
          {apple.active && enabled && apple.confirmed
            ? ux("appleConfirmedShort")
            : t(
                apple.active
                  ? enabled
                    ? "subscriptionReady"
                    : "paused"
                  : "notConnected",
              )}
        </p>
        <p className="text-xs leading-5 text-foreground-secondary">
          {studio ? admin("appleConsent") : t("appleConsent")}
        </p>
        {studio && apple.testOnly && (
          <p className="text-xs leading-5 text-foreground-muted">{admin("appleTestOnly")}</p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={button}
            disabled={busy || !enabled}
            onClick={() => action("apple")}
          >
            {t(apple.active ? "openSubscription" : "connectApple")}
          </button>
          {studio && !urls && (
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => action("apple", true)}
            >
              <Copy size={14} aria-hidden="true" />
              {admin("copyLink")}
            </button>
          )}
          {apple.active && (
            <>
              <button
                type="button"
                className={button}
                disabled={busy || !enabled}
                onClick={() => setConfirm("rotate")}
              >
                {studio ? admin("regenerate") : t("rotate")}
              </button>
              <button
                type="button"
                className={button}
                disabled={busy}
                onClick={() => setConfirm("revoke")}
              >
                {studio ? t("disconnect") : t("revoke")}
              </button>
            </>
          )}
        </div>
        {apple.active && enabled && !apple.confirmed && (
          <button
            type="button"
            disabled={busy}
            className={button}
            onClick={() => action("confirm-apple")}
          >
            {ux("confirmApple")}
          </button>
        )}
        {urls && enabled && (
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
            <button
              type="button"
              disabled={busy}
              className={button}
              onClick={copy}
            >
              {copied ? (
                <Check size={14} aria-hidden="true" />
              ) : (
                <Copy size={14} aria-hidden="true" />
              )}
              {copied ? t("copied") : studio ? admin("copyLink") : t("copy")}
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
          {t(confirm === "rotate" ? "rotateHelp" : "revokeHelp")}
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
    </>
  );
}
