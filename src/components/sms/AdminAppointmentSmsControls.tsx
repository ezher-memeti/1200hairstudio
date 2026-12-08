"use client";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
type Choice = { sendConfirmationSms: boolean; recordSmsConsent: boolean };
export default function AdminAppointmentSmsControls({customerId,phone,phoneCorrectionRequired=false,onChange}:{customerId:string|null;phone:string;phoneCorrectionRequired?:boolean;onChange:(value:Choice)=>void}) {
  const t=useTranslations("sms.appointmentControls");
  const [eligibility,setEligibility]=useState<{eligible:boolean;canRecordConsent:boolean;reason:string|null}|null>(null);
  const [choice,setChoice]=useState<Choice>({sendConfirmationSms:false,recordSmsConsent:false});
  useEffect(()=>{
    let active=true;const controller=new AbortController();
    setEligibility(null);setChoice({sendConfirmationSms:false,recordSmsConsent:false});onChange({sendConfirmationSms:false,recordSmsConsent:false});
    if(phoneCorrectionRequired){setEligibility({eligible:false,canRecordConsent:false,reason:"PHONE_CORRECTION_REQUIRED"});return()=>{active=false;controller.abort();};}
    void fetch("/api/admin/sms/appointment-eligibility",{method:"POST",headers:{"Content-Type":"application/json","x-sms-request":"1"},body:JSON.stringify({customerId,phone}),signal:controller.signal})
      .then(r=>r.json()).then(result=>{if(!active)return;const e=result.success?result:{eligible:false,canRecordConsent:false,reason:"SMS_DISABLED"};setEligibility(e);const next={sendConfirmationSms:e.eligible===true,recordSmsConsent:false};setChoice(next);onChange(next);})
      .catch(()=>{if(active)setEligibility({eligible:false,canRecordConsent:false,reason:"SMS_DISABLED"});});
    return()=>{active=false;controller.abort();};
  },[customerId,phone,phoneCorrectionRequired,onChange]);
  function change(next:Choice){setChoice(next);onChange(next);}
  return <div className="space-y-3">
    <label className="flex items-center gap-3"><input type="checkbox" className="h-4 w-4 shrink-0 accent-[var(--accent)]" checked={choice.sendConfirmationSms} disabled={!eligibility?.eligible&&!choice.recordSmsConsent} onChange={e=>change({...choice,sendConfirmationSms:e.target.checked})}/><span className="font-admin-primary text-sm uppercase tracking-[0.18em] text-foreground-secondary">{t("send")}</span></label>
    {eligibility?.canRecordConsent&&<label className="flex items-start gap-3"><input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]" checked={choice.recordSmsConsent} onChange={e=>change({recordSmsConsent:e.target.checked,sendConfirmationSms:e.target.checked})}/><span className="text-xs leading-5 text-foreground-secondary">{t("consent")}</span></label>}
    <p role="status" className="text-xs leading-5 text-foreground-muted">{!eligibility?t("checking"):eligibility.reason&&!choice.recordSmsConsent?t(`reasons.${eligibility.reason}`):t("reminders")}</p>
  </div>;
}
