"use client";
import { useActionToast } from "@/components/notifications/ActionFeedback";
import { useEffect, useId, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import RecoveryCodeInput from "./RecoveryCodeInput";
import styles from "./PasswordRecoveryForm.module.css";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { Link, useRouter } from "@/i18n/navigation";
import { isValidEmail, normalizeAuthEmail, validatePassword } from "@/lib/auth/shared";
import { submitAuthForm } from "@/lib/auth/form-client";

type Step="email"|"code"|"password";
type Result={success:boolean;code?:string;retryAfterSeconds?:number};
const storageKey="1200-recovery-step";
const inputClass="w-full border-0 border-b border-border bg-transparent pb-3 font-primary text-base text-foreground outline-none focus:border-accent";
const buttonClass="inline-flex min-h-12 items-center justify-center gap-2 border border-border bg-accent px-5 py-3 font-primary text-sm uppercase tracking-[0.16em] text-background transition-colors hover:bg-accent-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:bg-surface disabled:text-foreground-muted";
async function recoveryRequest(action:string,body:object):Promise<Result>{
  const response=await fetch(`/api/auth/recovery/${action}`,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json","x-auth-form":"1"},body:JSON.stringify(body)});
  return response.json();
}
function maskEmail(email:string){const [name,domain]=email.split("@");return domain?`${name.slice(0,1)}***@${domain}`:"";}
export default function PasswordRecoveryForm(){
  const t=useTranslations("recoveryOtp"),locale=useLocale(),router=useRouter();
  const [step,setStep]=useState<Step>("email"),[email,setEmail]=useState(""),[token,setToken]=useState(""),[password,setPassword]=useState(""),[confirmPassword,setConfirmPassword]=useState("");
  const [show,setShow]=useState(false),[busy,setBusy]=useState(false),[checking,setChecking]=useState(true),[error,setError]=useState(""),[message,setMessage]=useState("");
  const [resendUntil,setResendUntil]=useState(0),[verifyUntil,setVerifyUntil]=useState(0),[now,setNow]=useState(Date.now());
  const errorId=useId();
  const submitting=useRef(false),heading=useRef<HTMLHeadingElement>(null),initialized=useRef(false);
  const resendSeconds=Math.max(0,Math.ceil((resendUntil-now)/1000)),verifySeconds=Math.max(0,Math.ceil((verifyUntil-now)/1000));
  useEffect(()=>{
    const deadline=Math.max(resendUntil,verifyUntil);
    if(step==="password"||deadline<=Date.now())return;
    const update=()=>{const time=Date.now();setNow(time);if(time>=deadline)clearInterval(timer);};
    const timer=window.setInterval(update,1000);update();return()=>clearInterval(timer);
  },[step,resendUntil,verifyUntil]);
  useEffect(()=>{
    let active=true;
    // A refresh may restore email/step only, never OTPs, passwords or permission.
    let stored:{email?:string;expiresAt?:number;cooldownUntil?:number}={};
    try{const parsed=JSON.parse(sessionStorage.getItem(storageKey)??"{}");if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))stored=parsed;}catch{/* Storage can be disabled. */}
    if(typeof stored.email==="string"&&stored.email.length<=254&&isValidEmail(stored.email)&&typeof stored.expiresAt==="number"&&stored.expiresAt>Date.now()){
      setEmail(stored.email);setStep("code");setResendUntil(typeof stored.cooldownUntil==="number"&&Number.isFinite(stored.cooldownUntil)?stored.cooldownUntil:0);
    }
    void recoveryRequest("status",{locale,email:typeof stored.email==="string"?stored.email:""}).then(result=>{if(active&&result.code==="verified")setStep("password");}).catch(()=>undefined).finally(()=>{if(active)setChecking(false);});
    return()=>{active=false;};
  },[locale]);
  useEffect(()=>{if(initialized.current&&!checking&&step!=="code")heading.current?.focus();initialized.current=true;},[step,checking]);
  function persist(cooldownUntil:number){try{sessionStorage.setItem(storageKey,JSON.stringify({email:normalizeAuthEmail(email),expiresAt:Date.now()+600000,cooldownUntil}));}catch{/* Optional convenience, never authorization. */}}
  function clearStored(){try{sessionStorage.removeItem(storageKey);}catch{/* Optional storage. */}}
  function feedback(result:Result,kind:"send"|"verify"="verify"){
    const code=result.code??"unavailable";
    const keys:Record<string,string>={account_not_found:"accountNotFound",invalid_email:"invalidEmail",email_send_failed:"sendFailed",rate_limited:"rateLimited",verification_failed:"verificationFailed",invalid_code:"invalidCode",invalid_or_expired_code:"invalidOrExpired",recovery_expired:"authorizationExpired",invalid_password:"passwordInvalid",same_password:"samePassword",weak_password:"weakPassword",password_mismatch:"mismatch",password_update_failed:"updateFailed",mfa_required:"mfaRequired"};
    setError(t(keys[code]??"requestFailed"));
    if(code==="rate_limited"){
      const currentTime=Date.now(),until=currentTime+Math.max(1,result.retryAfterSeconds??60)*1000;setNow(currentTime);
      if(kind==="verify"&&step==="code")setVerifyUntil(until);else setResendUntil(until);
    }
    if(["recovery_expired","password_update_failed","mfa_required","verification_failed"].includes(code)){setStep("code");setToken("");setPassword("");setConfirmPassword("");}
  }
  async function run(work:()=>Promise<void>){if(submitting.current)return;submitting.current=true;setBusy(true);setError("");setMessage("");try{await work();}catch{setError(t("requestFailed"));}finally{submitting.current=false;setBusy(false);}}
  async function send(){
    const normalized=normalizeAuthEmail(email);
    if(!isValidEmail(normalized)||normalized.length>254){setError(t("invalidEmail"));return;}
    await run(async()=>{
      const result=await submitAuthForm("forgot-password",{email:normalized,locale});
      if(result.success&&result.code==="email_sent"){
        const currentTime=Date.now(),until=currentTime+60000;setNow(currentTime);setEmail(normalized);setResendUntil(until);persist(until);setToken("");setStep("code");setMessage(t("sent"));
      }else{
        if(result.code==="rate_limited")setResendUntil(Date.now()+(result.retryAfterSeconds??60)*1000);
        feedback(result,"send");
      }
    });
  }
  async function verify(){
    if(!/^\d{6}$/.test(token)){setError(t("invalidCode"));return;}
    await run(async()=>{const result=await recoveryRequest("verify",{email:normalizeAuthEmail(email),token,locale});if(result.success&&result.code==="verified"){setToken("");setStep("password");setMessage(t("verified"));}else feedback(result);});
  }
  async function update(){
    if(validatePassword(password)||password.length>1024){setError(t("passwordInvalid"));return;}
    if(password!==confirmPassword){setError(t("mismatch"));return;}
    await run(async()=>{const result=await recoveryRequest("password",{email:normalizeAuthEmail(email),password,confirmPassword,locale});setPassword("");setConfirmPassword("");if(result.success&&result.code==="password_updated"){clearStored();router.replace("/login?reset=success");}else feedback(result);});
  }
  async function changeEmail(){await run(async()=>{const result=await recoveryRequest("cancel",{locale});if(!result.success&&result.code!=="recovery_expired"){feedback(result);return;}clearStored();setResendUntil(0);setVerifyUntil(0);setStep("email");setToken("");setPassword("");setConfirmPassword("");setMessage("");});}
  const fieldError = ["invalidEmail", "invalidCode", "invalidOrExpired", "passwordInvalid", "samePassword", "weakPassword", "mismatch"].some(key => error === t(key));
  useActionToast(error && !fieldError ? error : "", "error");
  useActionToast(message, "success");
  return <form noValidate onSubmit={event=>{event.preventDefault();if(checking)return;void(step==="email"?send():step==="code"?verify():update());}} className="w-full max-w-md space-y-6 border border-border bg-surface px-5 py-6 sm:px-7 sm:py-8" aria-busy={busy||checking}>
    <div className="space-y-3"><p className="font-primary text-xs uppercase tracking-[0.28em] text-foreground-secondary">1200 HAIRSTUDIO</p>
      <ol aria-label={t("steps")} className="flex gap-3 text-xs text-foreground-muted">{["email","code","password"].map((item,index)=><li key={item} aria-current={step===item?"step":undefined} className={step===item?"text-accent":""}>{index+1}<span className="sr-only"> {t(item+"Step")}</span></li>)}</ol>
      <h1 ref={heading} tabIndex={-1} className="break-words font-display text-[clamp(2rem,5vw,3rem)] font-semibold uppercase leading-[0.95] tracking-[-0.04em] text-foreground outline-none">{t(step+"Heading")}</h1>
      <p className="font-primary text-sm leading-6 text-foreground-secondary">{t(step+"Description")}</p>
      {(step==="code"||step==="password")&&email&&<p className="break-all text-sm text-accent">{maskEmail(email)}</p>}
    </div>
    {checking?<p role="status" className="text-sm text-foreground-secondary">{t("checking")}</p>:<fieldset disabled={busy} key={step} className={"min-w-0 space-y-5 "+styles.step}>
      {step==="email"&&<label className="block space-y-3 text-sm text-foreground-secondary"><span>{t("emailLabel")}</span><input type="email" autoComplete="email" maxLength={254} required value={email} onChange={event=>{setEmail(event.target.value);setError("");setMessage("");}} className={inputClass}/></label>}
      {step==="code"&&<RecoveryCodeInput value={token} onChange={value=>{setToken(value);setError("");setMessage("");}} label={t("codeLabel")} invalid={Boolean(error) && fieldError} errorId={errorId} disabled={busy}/>}
      {step==="password"&&<><label className="block space-y-3 text-sm text-foreground-secondary"><span>{t("newPassword")}</span><div className="relative"><input type={show?"text":"password"} autoComplete="new-password" minLength={8} maxLength={1024} required value={password} onChange={event=>{setPassword(event.target.value);setError("");}} className={inputClass+" pr-12"}/><button type="button" onClick={()=>setShow(value=>!value)} aria-label={t(show?"hidePassword":"showPassword")} aria-pressed={show} className="absolute right-0 top-0 flex size-10 items-center justify-center text-foreground-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">{show?<EyeOff size={18} aria-hidden="true"/>:<Eye size={18} aria-hidden="true"/>}</button></div></label><label className="block space-y-3 text-sm text-foreground-secondary"><span>{t("confirmPassword")}</span><input type={show?"text":"password"} autoComplete="new-password" required maxLength={1024} value={confirmPassword} onChange={event=>{setConfirmPassword(event.target.value);setError("");}} className={inputClass}/></label></>}
      {error&&fieldError&&<p id={errorId} role="alert" className="text-sm text-error">{error}</p>}
      <button type="submit" disabled={busy||(step==="email"&&resendSeconds>0)||(step==="code"&&(verifySeconds>0||!/^\d{6}$/.test(token)))} className={buttonClass+" w-full"}>{busy&&<Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true"/>}{busy?t("working"):step==="email"&&resendSeconds>0?t("countdown",{seconds:resendSeconds}):step==="code"&&verifySeconds>0?t("countdown",{seconds:verifySeconds}):t(step==="email"?"send":step==="code"?"verify":"update")}</button>
      {step==="email"&&<button type="button" onClick={()=>{if(!isValidEmail(normalizeAuthEmail(email))){setError(t("invalidEmail"));return;}persist(0);setStep("code");setError("");}} className="min-h-11 text-left text-sm text-accent focus-visible:outline focus-visible:outline-accent">{t("alreadyHaveCode")}</button>}
      {step==="password"&&<button type="button" onClick={()=>void changeEmail()} className="min-h-11 text-sm text-foreground-secondary focus-visible:outline focus-visible:outline-accent">{t("changeEmail")}</button>}
      {step==="code"&&<div className="flex flex-wrap items-center justify-between gap-3"><button type="button" disabled={resendSeconds>0||busy} onClick={()=>void send()} className="min-h-11 text-sm text-accent disabled:text-foreground-muted focus-visible:outline focus-visible:outline-accent">{resendSeconds>0?t("resendCountdown",{seconds:resendSeconds}):t("resend")}</button><button type="button" onClick={()=>void changeEmail()} className="min-h-11 text-sm text-foreground-secondary focus-visible:outline focus-visible:outline-accent">{t("changeEmail")}</button></div>}
    </fieldset>}
    <Link href="/login" className="inline-flex min-h-11 items-center text-xs uppercase tracking-[0.18em] text-foreground-secondary focus-visible:outline focus-visible:outline-accent">{t("login")}</Link>
  </form>;
}
