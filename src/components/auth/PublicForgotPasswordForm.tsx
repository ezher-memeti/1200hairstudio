"use client";
import { Link as LocaleLink } from "@/i18n/navigation";

import { useUiText } from "@/i18n/use-ui-text";

import { useLocale, useTranslations } from "next-intl";


import { useEffect, useRef, useState } from "react";
import {
  normalizeAuthEmail,
  isValidEmail,
} from "@/lib/auth/shared";
import { submitAuthForm } from "@/lib/auth/form-client";

const RESEND_COOLDOWN_SECONDS = 30;

export default function PublicForgotPasswordForm() {
  const uiText = useUiText();

  const locale = useLocale();
  const ui = useTranslations("ui");
  const audit = useTranslations("audit");
  const recovery = useTranslations("authRecovery");
  const submitting = useRef(false), revision = useRef(0);

  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const [secondsRemaining, setSecondsRemaining] = useState(0);

  useEffect(() => {
    if (!cooldownUntil) {
      setSecondsRemaining(0);
      return;
    }

    const updateRemaining = () => {
      const remaining = Math.max(
        0,
        Math.ceil((cooldownUntil - Date.now()) / 1000),
      );
      setSecondsRemaining(remaining);

      if (remaining === 0) {
        setCooldownUntil(null);
      }
    };

    updateRemaining();
    const interval = window.setInterval(updateRemaining, 1000);
    return () => window.clearInterval(interval);
  }, [cooldownUntil]);

  function startCooldown(seconds:number){setSecondsRemaining(seconds);setCooldownUntil(Date.now()+seconds*1000);}

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(submitting.current || cooldownUntil && cooldownUntil>Date.now())return;
    const current=revision.current;
    setError("");
    setMessage("");

    const normalizedEmail = normalizeAuthEmail(email);
    if (!isValidEmail(normalizedEmail) || normalizedEmail.length > 254) {
      setError(uiText("Enter a valid email address."));
      return;
    }

    submitting.current=true;
    setIsSubmitting(true);
    try {
      const result = await submitAuthForm("forgot-password", { email: normalizedEmail, locale });
      if(result.code === "rate_limited"){
        const retry=result.retryAfterSeconds;
        startCooldown(typeof retry==='number'&&Number.isFinite(retry)&&retry>0?Math.min(86400,Math.ceil(retry)):RESEND_COOLDOWN_SECONDS);
      }else if(result.code==='email_sent'||result.code==='account_not_found')startCooldown(RESEND_COOLDOWN_SECONDS);
      if(current!==revision.current)return;
      if(result.success&&result.code==='email_sent')setMessage(recovery('sent'));
      else setError(result.code==='invalid_email'?uiText("Enter a valid email address."):result.code==='account_not_found'?recovery('accountNotFound'):result.code==='email_send_failed'?recovery('sendFailed'):result.code==='rate_limited'?recovery('rateLimited'):uiText("Unable to process your request right now. Please try again."));
    } catch { if(current===revision.current)setError(uiText("Unable to process your request right now. Please try again.")); }
    finally { submitting.current=false;setIsSubmitting(false); }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="w-full max-w-md space-y-6 border border-border bg-surface px-5 py-6 sm:px-7 sm:py-8"
    >
      <div className="space-y-2">
        <p className="font-primary text-xs uppercase tracking-[0.34em] text-foreground-secondary">
          {ui("m79167df1dd0b")}</p>
        <h1 className="font-display text-[clamp(2rem,5vw,3rem)] font-semibold uppercase leading-[0.95] tracking-[-0.04em] text-foreground">
          {ui("mf99d98e85f90")}</h1>
      </div>

      <label className="block space-y-3">
        <span className="font-primary text-xs uppercase tracking-[0.24em] text-foreground-secondary">
          {ui("m84add5b29527")}</span>
        <input
          type="email"
          value={email}
          onChange={(event) => {revision.current++;setEmail(event.target.value);setMessage("");setError("");}}
          required
          autoComplete="email"
          className="w-full border-0 border-b border-border bg-transparent pb-3 font-primary text-base text-foreground outline-none transition-colors placeholder:text-foreground-muted focus:border-foreground-secondary"
        />
      </label>

      {message ? (
        <p role="status" className="font-primary text-sm text-foreground-secondary">
          {message}
        </p>
      ) : null}
      {error ? <p role="alert" className="font-primary text-sm text-error">{error}</p> : null}

      <div className="flex flex-col gap-4">
        <button
          type="submit"
          disabled={isSubmitting || secondsRemaining > 0}
          className="inline-flex min-h-12 items-center justify-center border border-border bg-accent px-5 py-3 font-primary text-sm uppercase tracking-[0.18em] text-background transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface disabled:text-foreground-muted"
        >
          {uiText(isSubmitting
            ? "Sending..."
            : secondsRemaining > 0
              ? audit("retrySeconds", { seconds: secondsRemaining })
              : "Send Reset Link")}
        </button>

        <LocaleLink
          href="/login"
          className="font-primary text-xs uppercase tracking-[0.18em] text-foreground-secondary transition-colors hover:text-foreground"
        >
          {ui("mea292a673db6")}</LocaleLink>
      </div>
    </form>
  );
}
