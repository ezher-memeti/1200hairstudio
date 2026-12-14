"use client";
import { parseContactPhone } from "@/lib/phone";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import InternationalPhoneInput from "@/components/forms/InternationalPhoneInput";
import RecoveryCodeInput from "@/components/auth/RecoveryCodeInput";
import { useActionToast } from "@/components/notifications/ActionFeedback";
import { toast } from "@/lib/notifications/toast";

type Status = { enabled: boolean; phone: string | null; confirmedAt: string | null; candidate: string; pendingPhone?:string|null };
export default function PhoneVerification({profileVisible = true,autoSend=false,onVerified,onboarding=false}:{profileVisible?:boolean;autoSend?:boolean;onVerified?:()=>void;onboarding?:boolean}) {
  const t=useTranslations("phoneVerification"),router=useRouter(),errorId=useId(),sending=useRef(false),initialAttempt=useRef(false);
  const[loadFailed,setLoadFailed]=useState(false),[status,setStatus]=useState<Status|null>(null),[phone,setPhone]=useState(""),[editing,setEditing]=useState(false),[step,setStep]=useState<"phone"|"code">("phone"),[token,setToken]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[until,setUntil]=useState(0),[now,setNow]=useState(Date.now());
  const seconds=Math.max(0,Math.ceil((until-now)/1000));
  useEffect(()=>{let active=true;void fetch("/api/account/phone-verification",{cache:"no-store"}).then(async r=>{if(!r.ok){if(active)setLoadFailed(true);return;}const data=await r.json();if(active){setStatus(data);setPhone(data.pendingPhone||data.phone||data.candidate||"");setEditing(!data.confirmedAt||Boolean(data.pendingPhone));if(data.pendingPhone){setStep("code");setNow(Date.now());setUntil(Date.now()+60000);}}}).catch(()=>{if(active)setLoadFailed(true)});return()=>{active=false}},[]);
  useEffect(()=>{if(until<=Date.now())return;const timer=setInterval(()=>{const at=Date.now();setNow(at);if(at>=until)clearInterval(timer);},1000);return()=>clearInterval(timer)},[until]);
  async function submit(action:"send"|"verify",initial=false){
    if(sending.current||busy||(action==="send"&&seconds>0))return;
    if(action==="send"&&!parseContactPhone(phone)){setError(t("errors.invalid_phone"));return;}
    sending.current=true;setBusy(true);setError("");
    try{
      const response=await fetch("/api/account/phone-verification",{method:"POST",headers:{"content-type":"application/json","x-phone-verification":"1"},body:JSON.stringify({action,phone,...(initial?{initial:true}:{}),...action==="verify"?{token}:{}})});
      const result=await response.json();
      if(result.success&&["verified","already_verified"].includes(result.code)){setStatus(current=>current?{...current,phone:result.phone,confirmedAt:result.confirmedAt}:current);setEditing(false);setToken("");toast.success(t("verified"));if(onVerified)onVerified();else router.refresh();return;}
      if(result.success&&result.code==="initial_skipped")return;
      if(result.success&&result.code==="sent"){setToken("");setStep("code");const at=Date.now();setNow(at);setUntil(at+60000);toast.info(t("sent"));return;}
      const code=["invalid_phone","invalid_code","rate_limited","phone_exists","destination","disabled"].includes(result.code)?result.code:"unavailable";setError(t(`errors.${code}`));if(result.retryAfterSeconds){const at=Date.now();setNow(at);setUntil(at+result.retryAfterSeconds*1000)}
    }catch{setError(t("errors.unavailable"))}finally{sending.current=false;setBusy(false);}
  }
  const submitRef=useRef(submit);submitRef.current=submit;
  useEffect(()=>{
    if(autoSend&&status?.enabled&&!initialAttempt.current){initialAttempt.current=true;if(!status.confirmedAt&&!status.pendingPhone&&parseContactPhone(phone))void submitRef.current("send",true);}
    // One initial attempt per verified-email transition; the server claim handles remounts/retries.
  },[autoSend,status?.enabled,status?.confirmedAt,status?.pendingPhone,phone]);
  const fieldError=["invalid_phone","invalid_code","phone_exists","destination"].some(code=>error===t(`errors.${code}`));
  useActionToast(error && !fieldError ? error : "", "error");
  if(!status)return loadFailed?<p role="status" className="mb-6 text-xs text-foreground-muted">{t("statusUnknown")}</p>:null;
  if(status.confirmedAt && !profileVisible && !editing)return null;
  return <section className={onboarding?"min-w-0 space-y-4":"mb-8 min-w-0 space-y-4 border-y border-border py-6"} aria-labelledby={`${errorId}-heading`}>
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 id={`${errorId}-heading`} className={onboarding?"sr-only":"font-display text-xl uppercase"}>{t("heading")}</h2><span className="text-xs text-accent">{t(status.confirmedAt?"statusVerified":"statusUnverified")}</span></div>
    {!onboarding&&<p className="text-sm leading-6 text-foreground-secondary">{t("description")}</p>}
    {status.phone&&<p className="text-sm text-foreground">{status.phone}</p>}
    {!status.enabled?<p className="text-xs text-foreground-muted">{t("errors.disabled")}</p>:!editing?<button type="button" className="min-h-11 text-xs uppercase tracking-wider text-accent" onClick={()=>{setEditing(true);setStep("phone");setToken("");setError("");}}>{t("change")}</button>:<div className="max-w-md space-y-4">
      {!onboarding&&<p className="text-xs leading-5 text-foreground-muted">{t("preserve")}</p>}
      {step==="phone"?<><InternationalPhoneInput value={phone} onChange={setPhone} disabled={busy} label={t("phone")}/><button type="button" disabled={busy||!parseContactPhone(phone)||seconds>0} onClick={()=>void submit("send")} className="min-h-12 w-full border border-accent px-4 text-sm text-accent disabled:opacity-40">{busy?t("loading"):seconds?t("countdown",{seconds}):t("send")}</button></>:<><p className="text-sm text-foreground-secondary">{t("sentTo",{phone:phone.replace(/.(?=.{4})/g,"•")})}</p><RecoveryCodeInput label={t("code")} value={token} onChange={v=>{setToken(v);setError("");}} invalid={Boolean(error) && fieldError} errorId={errorId} disabled={busy}/><button type="button" disabled={busy||!/^\d{6}$/.test(token)} onClick={()=>void submit("verify")} className="min-h-12 w-full bg-accent px-4 text-sm text-background disabled:opacity-40">{busy?t("loading"):t("verify")}</button><p className="text-xs text-foreground-muted">{t("expires")}</p><button type="button" disabled={busy||seconds>0} onClick={()=>{setToken("");setStep("phone");setError("");}} className="min-h-11 text-xs text-accent disabled:opacity-40">{seconds?t("countdown",{seconds}):t("resend")}</button><button type="button" disabled={busy} onClick={()=>{setStep("phone");setToken("");setError("");}} className="ml-4 min-h-11 text-xs text-foreground-secondary">{t("change")}</button></>}
      {error&&fieldError&&<p id={errorId} role="alert" className="text-sm text-error">{error}</p>}
    </div>}
  </section>;
}
