"use client";
import RecoveryCodeInput from "@/components/auth/RecoveryCodeInput";
import PhoneVerification from "@/components/account/PhoneVerification";
import { parseContactPhone } from "@/lib/phone";
import { toast } from "@/lib/notifications/toast";
import { useActionToast } from "@/components/notifications/ActionFeedback";
import InternationalPhoneInput from "@/components/forms/InternationalPhoneInput";
import { Link as LocaleLink } from "@/i18n/navigation";

import { useUiText } from "@/i18n/use-ui-text";

import { useLocale, useTranslations } from "next-intl";


import { useRouter } from "@/i18n/navigation";
import { Link } from "@/i18n/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AUTH_GENERIC_SIGNUP_EXISTS_RESPONSE,
  AUTH_RATE_LIMIT_RESPONSE,
  normalizeAuthEmail,
  isValidEmail,
  validatePassword,
} from "@/lib/auth/shared";
import { submitAuthForm } from "@/lib/auth/form-client";

export default function PublicRegisterForm({returnPath="/account",initialEmailStep=false}:{returnPath?:string;initialEmailStep?:boolean}) {
  const t=useTranslations("signup"),otpErrorId="signup-email-error",locked=useRef(false);
  const [ready,setReady]=useState(false);
  const [step,setStep]=useState<"details"|"email"|"phone">(initialEmailStep?"email":"details"),[code,setCode]=useState(""),[maskedEmail,setMaskedEmail]=useState(""),[autoPhone,setAutoPhone]=useState(false),[until,setUntil]=useState(0),[now,setNow]=useState(Date.now()),[destination,setDestination]=useState(returnPath);
  const seconds=Math.max(0,Math.ceil((until-now)/1000));
  const uiText = useUiText();

  const locale = useLocale();
  const ui = useTranslations("ui");

  const router = useRouter();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [marketingEmailConsent, setMarketingEmailConsent] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const finish=useCallback((path:string)=>{router.replace(path==="/book"?"/book":"/account");router.refresh();},[router]);
  useEffect(()=>{let active=true;void fetch("/api/auth/signup",{cache:"no-store"}).then(r=>r.json()).then(result=>{if(!active)return;if(!result.success){setError(t("errors.unavailable"));return;}setReady(true);if(result.step==="complete"){finish(result.returnPath);return;}if(result.step==="email"||result.step==="phone")setStep(result.step);setMaskedEmail(result.maskedEmail??"");if(result.retryAfterSeconds){setNow(Date.now());setUntil(Date.now()+result.retryAfterSeconds*1000)}setDestination(result.returnPath??returnPath);}).catch(()=>{if(active)setError(t("errors.unavailable"))});return()=>{active=false};
    // All decisions are refreshed from the server, never browser storage.
  },[finish,returnPath,t]);
  useEffect(()=>{if(step!=="email"||until<=Date.now())return;const timer=setInterval(()=>{const at=Date.now();setNow(at);if(at>=until)clearInterval(timer);},1000);return()=>clearInterval(timer)},[until,step]);
  async function emailAction(action:"verify"|"resend"|"restart"){
    if(locked.current||action==="resend"&&seconds>0)return;locked.current=true;setIsSubmitting(true);setError("");
    try{
      const response=await fetch("/api/auth/signup",{method:"POST",headers:{"content-type":"application/json","x-auth-form":"1"},body:JSON.stringify({action,email:normalizeAuthEmail(email),...(action==="verify"?{token:code}:{})})});
      const result=await response.json();
      if(!result.success){setError(t(`errors.${["invalid_code","invalid_email","rate_limited"].includes(result.code)?result.code:"unavailable"}`));if(result.retryAfterSeconds){setNow(Date.now());setUntil(Date.now()+result.retryAfterSeconds*1000)}return;}
      setCode("");
      if(action==="restart"){setStep("details");setPassword("");setConfirmPassword("");setInfo(t("correctEmail"));return;}
      if(action==="resend"){setNow(Date.now());setUntil(Date.now()+60000);setInfo(t("resent"));return;}
      if(result.step==="complete"){finish(result.returnPath);return;}
      setDestination(result.returnPath);setPhone(result.phone);setAutoPhone(true);setStep("phone");
    }catch{setError(t("errors.unavailable"))}finally{locked.current=false;setIsSubmitting(false);}
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(locked.current)return;
    setError("");
    setInfo("");

    if (!fullName.trim()) {
      setError("Full name is required.");
      return;
    }

    if (!isValidEmail(email)) {
      setError("Enter a valid email address.");
      return;
    }

    const normalizedPhone=parseContactPhone(phone);
    if(!normalizedPhone){setError(t("errors.invalid_phone"));return;}
    const passwordError = validatePassword(password);
    if (passwordError) {
      setError(passwordError);
      return;
    }

    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    locked.current=true;setIsSubmitting(true);

    try {
      const result = await submitAuthForm("register", {
        email: normalizeAuthEmail(email), password, locale, fullName, phone:normalizedPhone.number, marketingEmailConsent, returnPath, flow:"unified",
      });
      if (!result.success) {
        setError(result.code==="signup_unavailable"?t("errors.unavailable"):result.code === "account_exists" ? AUTH_GENERIC_SIGNUP_EXISTS_RESPONSE : result.code === "rate_limited" ? AUTH_RATE_LIMIT_RESPONSE : ["invalid_phone","destination","signup_paused","unavailable"].includes(result.code??"") ? t(`errors.${result.code}`) : "Unable to create your account right now.");
        return;
      }
      if(result.nextStep==="email" || result.unified===true){setPassword("");setConfirmPassword("");setStep("email");setMaskedEmail(normalizeAuthEmail(email).replace(/^(.).*(@.*)$/,"$1•••$2"));setNow(Date.now());setUntil(Date.now()+60000);return;}
      // Never infer completed verification from an unexpected signup response or session flag.
      console.warn("[AUTH] Signup response does not identify the next verification step");
      setError(t("errors.unavailable"));
    } catch { setError("Unable to create your account right now."); }
    finally { locked.current=false;setIsSubmitting(false); }
  }

  useEffect(()=>{if(error)toast.error(uiText(error),{id:"signup-error"});else toast.dismiss("signup-error");},[error,uiText]);
  useActionToast(info && uiText(info), "info");
  const progress=<ol aria-label={t("progress")} className="grid grid-cols-3 gap-2 border-b border-border pb-5 text-[10px] uppercase leading-5 tracking-wide sm:text-xs">{(["details","email","phone"] as const).map((item,i)=><li key={item} aria-current={step===item?"step":undefined} className={step===item?"text-accent":"text-foreground-muted"}><span className="mr-1">{i+1}.</span>{t(item)}</li>)}</ol>;
  if(step!=="details")return <section className="min-w-0 w-full max-w-xl space-y-6 border border-border bg-surface px-5 py-6 sm:px-7 sm:py-8">{progress}<h1 className="font-display text-3xl uppercase text-foreground">{t(step)}</h1>{step==="phone"?<><PhoneVerification onboarding autoSend={autoPhone} onVerified={()=>finish(destination)}/><p className="text-sm text-foreground-muted">{t("resumePhone")}</p><button type="button" onClick={()=>void emailAction("restart")} disabled={isSubmitting} className="min-h-11 text-sm text-accent">{t("changeEmail")}</button></>:<form className="space-y-5" onSubmit={e=>{e.preventDefault();void emailAction("verify")}}><p className="break-words text-sm text-foreground-secondary">{t("emailDescription",{email:maskedEmail})}</p>{!maskedEmail&&<label className="block text-sm">{ui("m84add5b29527")}<input type="email" autoComplete="email" required value={email} onChange={e=>{setEmail(e.target.value);setError("")}} className="mt-2 min-h-12 w-full border border-border bg-transparent px-3"/></label>}<p id={otpErrorId} className="sr-only">{error}</p><RecoveryCodeInput value={code} onChange={v=>{setCode(v);setError("")}} label={t("code")} invalid={Boolean(error)} errorId={otpErrorId} disabled={isSubmitting}/><button disabled={isSubmitting||code.length!==6} className="min-h-12 w-full bg-accent px-4 text-background disabled:opacity-40">{t(isSubmitting?"loading":"verifyEmail")}</button><p className="text-xs text-foreground-muted">{t("emailExpires")}</p><button type="button" disabled={isSubmitting||seconds>0} onClick={()=>void emailAction("resend")} className="min-h-11 text-sm text-accent disabled:opacity-40">{seconds?t("countdown",{seconds}):t("resend")}</button><button type="button" disabled={isSubmitting} onClick={()=>void emailAction("restart")} className="block min-h-11 text-sm text-foreground-secondary">{t("changeEmail")}</button></form>}<LocaleLink href={returnPath==="/book"?"/login?returnTo=/book":"/login"} className="block text-sm text-accent">{ui("m2f33c3111bd6")}</LocaleLink></section>;
  return (
    <form
      onSubmit={handleSubmit}
      className="min-w-0 w-full max-w-xl space-y-6 border border-border bg-surface px-5 py-6 sm:px-7 sm:py-8"
    >
      {progress}
      <div className="space-y-2">
        <p className="font-primary text-xs uppercase tracking-[0.34em] text-foreground-secondary">
          {ui("md672995a1465")}</p>
        <h1 className="font-display text-[clamp(2rem,5vw,3rem)] font-semibold uppercase leading-[0.95] tracking-[-0.04em] text-foreground">
          {ui("mc586a432ecf9")}</h1>
      </div>

      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <label className="block space-y-3 sm:col-span-2">
          <span className="font-primary text-xs uppercase tracking-[0.24em] text-foreground-secondary">
            {ui("m64346b483c0a")}</span>
          <input
            type="text"
            value={fullName}
            onChange={(event) => setFullName(event.target.value)}
            required
            autoComplete="name"
            className="w-full border-0 border-b border-border bg-transparent pb-3 font-primary text-base text-foreground outline-none transition-colors placeholder:text-foreground-muted focus:border-foreground-secondary"
          />
        </label>

        <label className="block space-y-3 sm:col-span-2">
          <span className="font-primary text-xs uppercase tracking-[0.24em] text-foreground-secondary">
            {ui("m84add5b29527")}</span>
          <input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
            autoComplete="email"
            className="w-full border-0 border-b border-border bg-transparent pb-3 font-primary text-base text-foreground outline-none transition-colors placeholder:text-foreground-muted focus:border-foreground-secondary"
          />
        </label>

        <div className="block space-y-3 sm:col-span-2">
          <span className="font-primary text-xs uppercase tracking-[0.24em] text-foreground-secondary">
            {ui("m77064d526523")}</span>
          <InternationalPhoneInput value={phone} onChange={setPhone} required />
        </div>

        <label className="block space-y-3">
          <span className="font-primary text-xs uppercase tracking-[0.24em] text-foreground-secondary">
            {ui("m8be3c943b160")}</span>
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
            autoComplete="new-password"
            className="w-full border-0 border-b border-border bg-transparent pb-3 font-primary text-base text-foreground outline-none transition-colors placeholder:text-foreground-muted focus:border-foreground-secondary"
          />
        </label>

        <label className="block space-y-3">
          <span className="font-primary text-xs uppercase tracking-[0.24em] text-foreground-secondary">
            {ui("mc2d404cb7bad")}</span>
          <input
            type="password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            required
            autoComplete="new-password"
            className="w-full border-0 border-b border-border bg-transparent pb-3 font-primary text-base text-foreground outline-none transition-colors placeholder:text-foreground-muted focus:border-foreground-secondary"
          />
        </label>
      </div>



      {error === AUTH_GENERIC_SIGNUP_EXISTS_RESPONSE ? (
        <div className="flex flex-col gap-2">
          <LocaleLink
            href={returnPath==="/book"?"/login?returnTo=/book":"/login"}
            className="font-primary text-xs uppercase tracking-[0.18em] text-foreground-secondary transition-colors hover:text-foreground"
          >
            {ui("m2f33c3111bd6")}</LocaleLink>
          <LocaleLink
            href="/forgot-password"
            className="font-primary text-xs uppercase tracking-[0.18em] text-foreground-secondary transition-colors hover:text-foreground"
          >
            {ui("m201cb71be006")}</LocaleLink>
        </div>
      ) : null}

      <div className="space-y-3 border-t border-border pt-5">
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            checked={marketingEmailConsent}
            onChange={(event) => setMarketingEmailConsent(event.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-accent)]"
          />
          <span className="font-primary text-xs leading-5 text-foreground-muted sm:text-sm">
            {ui("mf9c4a06a9b98")}</span>
        </label>
        <p className="pl-7 font-primary text-[11px] leading-5 text-foreground-muted">
          {ui("m87b4afd90edc")}{" "}
          <Link href="/privacy" className="underline underline-offset-4 transition-colors hover:text-foreground">
            {ui("m9db108ba6b7f")}</Link>
          .
        </p>
      </div>

      <button type="button" onClick={()=>{setStep("email");setMaskedEmail("");setError("")}} className="min-h-11 text-sm text-accent">{t("alreadyCode")}</button>
      <div className="flex flex-col gap-4">
        <button
          type="submit"
          disabled={isSubmitting||!ready}
          className="inline-flex min-h-12 items-center justify-center border border-border bg-accent px-5 py-3 font-primary text-sm uppercase tracking-[0.18em] text-background transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface disabled:text-foreground-muted"
        >
          {uiText(isSubmitting ? "Creating Account..." : "Create Account")}
        </button>

        <LocaleLink
          href={returnPath==="/book"?"/login?returnTo=/book":"/login"}
          className="font-primary text-xs uppercase tracking-[0.18em] text-foreground-secondary transition-colors hover:text-foreground"
        >
          {ui("m69eec2d91465")}</LocaleLink>
      </div>
    </form>
  );
}
