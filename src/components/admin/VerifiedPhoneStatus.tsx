"use client";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import { canonicalContactPhone } from "@/lib/phone";
export default function VerifiedPhoneStatus({customerId,phone,registered}:{customerId:string;phone:string;registered:boolean}) {
 const t=useTranslations("phoneVerification"),[status,setStatus]=useState<{phone?:string;confirmedAt?:string}|null>(null);
 useEffect(()=>{let active=true;setStatus(null);if(registered)void(async()=>{try{const {data,error}=await createClient().rpc("admin_customer_phone_status",{p_customer:customerId});if(active&&!error)setStatus(data??{});}catch{/* Verification status stays unknown if Auth cannot be checked. */}})();return()=>{active=false}},[customerId,registered,phone]);
 if(!registered)return null;
 const verified=Boolean(status?.confirmedAt&&status.phone&&status.phone===canonicalContactPhone(phone ?? ""));
 return <p className="mt-2 text-xs text-accent">{t(!status?"statusUnknown":verified?"statusVerified":"statusUnverified")}</p>;
}
