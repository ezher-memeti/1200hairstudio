"use client";
import AdminSelect from "@/components/admin/AdminSelect";
import Image from "next/image";
import { useEffect, useId, useRef, useState } from "react";
import { getCountries, getCountryCallingCode, type CountryCode } from "libphonenumber-js/max";
import { useLocale, useTranslations } from "next-intl";
import { parseContactPhone } from "@/lib/phone";
import { nationalPhoneDisplay } from "@/lib/phone-presentation";
import styles from "./InternationalPhoneInput.module.css";

function Flag({country}:{country:CountryCode}) {
  return <Image src={`/flags/${country.toLowerCase()}.svg`} alt="" aria-hidden width={24} height={18} unoptimized className="h-[18px] w-6 shrink-0 object-contain"/>;
}
export default function InternationalPhoneInput({value,onChange,name,label,required,disabled,variant="public",className=""}:{
  value:string;onChange:(value:string)=>void;name?:string;label?:string;required?:boolean;disabled?:boolean;variant?:"public"|"admin";className?:string;
}) {
  const validation=useTranslations("phoneVerification"),[touched,setTouched]=useState(false);
  const t=useTranslations("sms.appointmentControls"),locale=useLocale(),id=useId();
  const [country,setCountry]=useState<CountryCode|"">(()=>parseContactPhone(value)?.country??(value?"":"CH"));
  const [draft,setDraft]=useState(()=>nationalPhoneDisplay(value));
  const emitted=useRef(value), names=new Intl.DisplayNames([locale],{type:"region"});
  useEffect(()=>{
    if(value===emitted.current)return;
    emitted.current=value;
    setCountry(parseContactPhone(value)?.country??(value?"":"CH"));
    setDraft(nationalPhoneDisplay(value));
  },[value]);
  function emit(next:string){emitted.current=next;onChange(next);}
  function update(raw:string){
    const parsed=parseContactPhone(raw,country||undefined),international=/^(\+|00)/.test(raw.trim());
    if(parsed)setCountry(parsed.country);
    setDraft(parsed&&international?nationalPhoneDisplay(parsed.number):raw);
    emit(parsed?.number??raw);
  }
  function selectCountry(next:string){
    const selected=next as CountryCode,parsed=parseContactPhone(draft,selected);
    setCountry(parsed?.country??selected);setDraft(parsed?nationalPhoneDisplay(parsed.number):draft);
    emit(parsed?.number??draft);
  }
  const invalid=Boolean(draft)&&!parseContactPhone(draft,country||undefined);
  const countryDescription=country?`${names.of(country)} +${getCountryCallingCode(country)}`:t("selectCountry");
  return <div className={`${styles.root} ${className}`}>
    <span id={`${id}-country`} className="sr-only">{countryDescription}</span>
    <div className={styles.fields}>
      <div className={styles.country}>
        <AdminSelect aria-label={t("country")} aria-describedby={`${id}-country`} variant={variant} integrated compact searchable menuMinWidth={280} placeholder={t("selectCountry")} value={country} disabled={disabled} onChange={selectCountry}
          options={["CH",...getCountries().filter(code=>code!=="CH")].map(code=>({value:code,label:`${names.of(code)} +${getCountryCallingCode(code as CountryCode)}`,localize:false,searchText:code,
            selectedLabel:<span aria-hidden className="inline-flex items-center gap-2 whitespace-nowrap text-sm"><Flag country={code as CountryCode}/><span>+{getCountryCallingCode(code as CountryCode)}</span></span>,icon:<Flag country={code as CountryCode}/>}))}/>
      </div>
      <input id={id} aria-label={label??t("phone")} type="tel" inputMode="tel" autoComplete="tel-national" aria-invalid={touched&&invalid||undefined} aria-describedby={touched&&invalid?`${id}-error`:undefined} value={draft} required={required} disabled={disabled} onChange={event=>update(event.target.value)} onBlur={()=>{setTouched(true);setDraft(nationalPhoneDisplay(draft,country||undefined));}} className={styles.number}/>
    </div>
    {touched&&invalid&&<p id={`${id}-error`} role="alert" className="mt-2 text-xs text-error">{validation("errors.invalid_phone")}</p>}
    {name&&<input type="hidden" name={name} value={value} disabled={disabled}/>}
  </div>;
}
