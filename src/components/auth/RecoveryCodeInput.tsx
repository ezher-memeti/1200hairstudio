"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import styles from "./RecoveryCodeInput.module.css";

type Props={value:string;onChange:(value:string)=>void;label:string;invalid:boolean;errorId:string;disabled:boolean};

// One native input preserves screen-reader, paste and mobile OTP autofill support.
export default function RecoveryCodeInput({value,onChange,label,invalid,errorId,disabled}:Props){
  const id=useId(),input=useRef<HTMLInputElement>(null),pending=useRef<number|null>(null);
  const [focused,setFocused]=useState(false),[position,setPosition]=useState(0);
  function select(index:number){
    const element=input.current;if(!element)return;
    const next=Math.max(0,Math.min(index,element.value.length,5));
    element.setSelectionRange(next,Math.min(next+1,element.value.length));setPosition(next);
  }
  useEffect(()=>{if(!disabled)input.current?.focus();},[disabled]);
  useLayoutEffect(()=>{if(pending.current!==null){select(pending.current);pending.current=null;}},[value]);
  function change(raw:string,cursor:number){
    const digits=raw.replace(/\D/g,"").slice(0,6);
    const next=raw.slice(0,cursor).replace(/\D/g,"").length;
    pending.current=next;onChange(digits);
    // If nonnumeric input leaves the controlled value unchanged, no render is
    // required; restore the selection immediately rather than waiting for one.
    if(digits===value){if(input.current)input.current.value=digits;select(next);pending.current=null;}
  }
  return <div className="space-y-3">
    <label htmlFor={id} className="block text-sm text-foreground-secondary">{label}</label>
    <div className={styles.control} data-invalid={invalid||undefined} data-focused={focused||undefined}
      onPointerDown={event=>{
        if(input.current?.matches(":disabled"))return;
        event.preventDefault();const rect=event.currentTarget.getBoundingClientRect();
        input.current?.focus();select(Math.floor((event.clientX-rect.left)/rect.width*6));
      }}>
      <input ref={input} id={id} type="text" dir="ltr" inputMode="numeric" autoComplete="one-time-code" autoCapitalize="off" spellCheck={false}
        pattern="[0-9]{6}" maxLength={6} required disabled={disabled} value={value} aria-invalid={invalid} aria-describedby={invalid?errorId:undefined}
        className={styles.input}
        onFocus={()=>{setFocused(true);select(value.length);}} onBlur={()=>setFocused(false)}
        onSelect={event=>setPosition(Math.min(event.currentTarget.selectionStart??0,5))}
        onChange={event=>change(event.target.value,event.target.selectionStart??event.target.value.length)}
        onPaste={event=>{event.preventDefault();const digits=event.clipboardData.getData("text").replace(/\D/g,"").slice(0,6);pending.current=digits.length;onChange(digits);if(digits===value){select(digits.length);pending.current=null;}}}
        onKeyDown={event=>{
          if(event.key==="ArrowLeft"||event.key==="ArrowRight"){
            event.preventDefault();select((event.currentTarget.selectionStart??0)+(event.key==="ArrowLeft"?-1:1));
          }
        }}/>
      <div className={styles.slots} aria-hidden="true">{Array.from({length:6},(_,index)=><span key={index} className={styles.slot} data-filled={Boolean(value[index])||undefined} data-active={focused&&position===index||undefined}>{value[index]??""}</span>)}</div>
    </div>
  </div>;
}
