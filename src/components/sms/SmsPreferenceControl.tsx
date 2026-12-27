"use client";
import { useActionToast } from "@/components/notifications/ActionFeedback";
import { useEffect,useRef,useState } from "react";
import { useTranslations } from "next-intl";
export default function SmsPreferenceControl({token,link}:{token?:string;link?:string}){
 const t=useTranslations("sms"),[enabled,setEnabled]=useState<boolean|null>(null),[saved,setSaved]=useState(false),[confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(false),submitting=useRef(false);
 useEffect(()=>{
  let active=true;
  void fetch("/api/sms/preferences",{method:"POST",headers:{"Content-Type":"application/json","x-sms-request":"1"},body:JSON.stringify(link?{link}:token?{token}:{})}).then(r=>r.json()).then(r=>{if(active){if(r.success)setEnabled(r.enabled);else setError(true);}}).catch(()=>{if(active)setError(true);});
  return()=>{active=false;};
 },[token,link]);
 async function update(value:boolean){
  if(submitting.current)return;submitting.current=true;
  const previous=enabled;setEnabled(value);setBusy(true);setError(false);
  try{
   const r=await fetch("/api/sms/preferences",{method:"POST",headers:{"Content-Type":"application/json","x-sms-request":"1"},body:JSON.stringify({...link?{link}:token?{token}:{},enabled:value})}).then(r=>r.json());
   if(r.success){setEnabled(r.enabled);setSaved(true);}else{setEnabled(previous);setError(true);}
  }catch{setEnabled(previous);setError(true);}finally{submitting.current=false;setBusy(false);}
 }
 useActionToast(saved ? t("saved") : "", "success");
 useActionToast(error ? t("unavailable") : "", "error");
  return <section className="my-6 space-y-3 border-y border-border py-5"><h3 className="text-sm uppercase tracking-widest text-foreground">{t("heading")}</h3><p className="text-sm leading-6 text-foreground-secondary">{t(token?"guestPreference":"preferenceHelp")}</p>{error&&<p role="alert">{t("unavailable")}</p>}{enabled!==null&&<label className="flex items-start gap-3 text-sm"><input type="checkbox" className="mt-1 size-4 shrink-0 accent-[var(--accent)]" checked={enabled} disabled={busy} onChange={e=>e.target.checked?void update(true):setConfirm(true)}/>{t("bookingConsent")}</label>}{!token&&!link&&enabled!==null&&<button type="button" disabled={busy} onClick={()=>setConfirm(true)} className="min-h-11 border border-border px-4 text-sm text-accent disabled:opacity-50">{t("stopAll")}</button>}{confirm&&<div className="fixed inset-0 z-[100] flex items-center justify-center bg-background/80 p-4" role="dialog" aria-modal="true" aria-labelledby="sms-disable-title"><div className="w-full max-w-md space-y-5 border border-border bg-surface p-6"><h3 id="sms-disable-title" className="font-display text-2xl">{t("disableTitle")}</h3><p className="text-sm text-foreground-secondary">{t("disableHelp")}</p><div className="flex flex-wrap gap-3"><button className="min-h-11 border border-accent px-4 text-accent" onClick={()=>{setConfirm(false);void update(false)}}>{t("disableAction")}</button><button autoFocus className="min-h-11 border border-border px-4" onClick={()=>setConfirm(false)}>{t("keepEnabled")}</button></div></div></div>}</section>;
}
