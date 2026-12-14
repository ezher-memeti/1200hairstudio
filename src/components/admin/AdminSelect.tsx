"use client";
import { useUiText } from "@/i18n/use-ui-text";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search, X, Keyboard } from "lucide-react";
import { selectPosition, type SelectSide } from "@/lib/ui/select-position";
import MobileSelectSheet from "./MobileSelectSheet";
import styles from "./AdminSelect.module.css";

export type AdminSelectOption = {
  value: string; label: string; disabled?: boolean; localize?: boolean;
  icon?: ReactNode; selectedLabel?: ReactNode; searchText?: string;
};
type Props = {
  label?: string; placeholder?: string; options: AdminSelectOption[];
  value?: string; defaultValue?: string; onChange?: (value: string) => void;
  disabled?: boolean; error?: string; searchable?: boolean; className?: string;
  name?: string; required?: boolean; id?: string; "aria-label"?: string; "aria-describedby"?: string; integrated?: boolean;
  variant?: "admin" | "public"; compact?: boolean; loading?: boolean;
  clearable?: boolean; menuMinWidth?: number;
};
type Position = {top:number;left:number;width:number;height:number;maxHeight:number;above:boolean;fontFamily:string};

/** Shared selection control for public/customer/admin forms. Values remain strings. */
export default function AdminSelect({label,placeholder,options,value,defaultValue="",onChange,disabled=false,error,searchable=false,className="",name,required=false,id:providedId,"aria-label":ariaLabel,"aria-describedby":describedBy,integrated=false,variant="admin",compact=false,loading=false,clearable=false,menuMinWidth}:Props) {
  const text=useUiText(), t=useTranslations("dropdown"), generatedId=useId(), id=providedId??generatedId;
  const root=useRef<HTMLDivElement>(null), trigger=useRef<HTMLButtonElement>(null), menu=useRef<HTMLElement|null>(null), search=useRef<HTMLInputElement>(null);
  const footprint = useRef(0);
  const sheetSession = useRef<((restore: boolean) => void) | null>(null);
  const [sheet,setSheet] = useState(false);
  const list = useRef<HTMLDivElement>(null), side = useRef<SelectSide | null>(null), reposition = useRef<() => void>(() => {});
  const gesture = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null), skipTouchClick = useRef(false);
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
  const [internalValue,setInternalValue]=useState(defaultValue), [open,setOpen]=useState(false), [hasOpened,setHasOpened]=useState(false), [query,setQuery]=useState(""), [activeValue,setActiveValue]=useState<string|null>(null), [invalid,setInvalid]=useState(false), [position,setPosition]=useState<Position|null>(null);
  const selectedValue=value??internalValue, selected=options.find(o=>o.value===selectedValue), hint=placeholder===undefined?t("placeholder"):text(placeholder);
  const labelText=useCallback((option:AdminSelectOption)=>option.localize===false?option.label:text(option.label),[text]);
  const choices=useMemo(()=>clearable&&!required&&selectedValue!==""&&!options.some(o=>o.value==="")?[{value:"",label:t("clear"),localize:false},...options]:options,[clearable,required,selectedValue,options,t]);
  const filtered=useMemo(()=>choices.filter(o=>`${labelText(o)} ${o.searchText??""}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())),[choices,query,labelText]);
  const active = filtered.findIndex(option=>option.value===activeValue);
  function setActive(index:number){setActiveValue(filtered[index]?.value??null);}
  const optionId=(index:number)=>`${id}-option-${index}`;
  const close=useCallback((restore=false)=>{const finish=sheetSession.current;finish?.(restore);if(menu.current?.contains(document.activeElement))(document.activeElement as HTMLElement)?.blur();setOpen(false);setQuery("");if(restore&&!finish)trigger.current?.focus({preventScroll:true});},[]);
  function choose(option:AdminSelectOption,restore=true,allowClosed=false){if((!open&&!allowClosed)||option.disabled)return;if(value===undefined)setInternalValue(option.value);setInvalid(false);close(restore);onChange?.(option.value);}
  function show(){if(disabled||loading)return;setSheet(searchable&&window.matchMedia("(max-width: 767px), (pointer: coarse)").matches);side.current=null;footprint.current=0;gesture.current=null;skipTouchClick.current=false;setPortalHost(root.current?.closest<HTMLDialogElement>("dialog[open]")??document.body);setPosition(null);setActiveValue(null);setHasOpened(true);setQuery("");setOpen(true);}

  useEffect(()=>{if(disabled||loading)close();},[disabled,loading,close]);
  useEffect(()=>{const form=root.current?.closest("form");function reset(){setInternalValue(defaultValue);setInvalid(false);close();}form?.addEventListener("reset",reset);return()=>form?.removeEventListener("reset",reset);},[defaultValue,close]);
  useLayoutEffect(()=>{
    if(!open)return;
    setActiveValue(current=>current!==null&&filtered.some(option=>option.value===current&&!option.disabled)?current:(filtered.find(option=>option.value===selectedValue&&!option.disabled)??filtered.find(option=>!option.disabled))?.value??null);
    // Compare option identities, not a parent-created array (e.g. pagination/filter re-renders).
  },[open,selectedValue,filtered]);
  useLayoutEffect(()=>{
    if(!open||sheet)return;
    let frame = 0;
    function measure(){
      if(gesture.current&&!gesture.current.moved)return; // Do not move a tap target before pointer-up.
      const button=trigger.current,anchor=button?.getBoundingClientRect();if(!anchor||!button)return;
      const viewport=window.visualViewport, leftEdge=viewport?.offsetLeft??0, topEdge=viewport?.offsetTop??0, width=viewport?.width??window.innerWidth, height=viewport?.height??window.innerHeight;
      let visibleTop=topEdge,visibleBottom=topEdge+height;
      for(let parent=button.parentElement;parent&&parent!==document.body;parent=parent.parentElement){if(/auto|scroll|hidden|clip/.test(getComputedStyle(parent).overflowY)){const bounds=parent.getBoundingClientRect();visibleTop=Math.max(visibleTop,bounds.top);visibleBottom=Math.min(visibleBottom,bounds.bottom);}}
      // Safari may pan the visual viewport past the trigger while editing the portalled search.
      // Keep the focused menu visible instead of closing it and dismissing/reopening the keyboard.
      if((anchor.bottom<=visibleTop||anchor.top>=visibleBottom)&&document.activeElement!==search.current&&!gesture.current){close();return;}
      const searchHeight=searchable?(search.current?.closest<HTMLElement>("[data-select-search]")?.offsetHeight??58):0;
      const contentHeight=searchHeight+(list.current?.scrollHeight??300)+2;
      // Keep the search box stationary when filtering an above-opening menu.
      // Its initial footprint may grow with async options, but never shrinks while typing.
      footprint.current=Math.max(footprint.current,contentHeight);
      const naturalHeight=searchable?footprint.current:contentHeight;
      const panelStyle=menu.current?getComputedStyle(menu.current):null;
      const inset=(name:string)=>parseFloat(panelStyle?.getPropertyValue(`--select-safe-${name}`)??"")||0;
      const safeTop=inset("top"),safeBottom=inset("bottom"),safeLeft=inset("left"),safeRight=inset("right");
      const geometry=selectPosition(anchor,{left:leftEdge+safeLeft,top:topEdge+safeTop,width:Math.max(0,width-safeLeft-safeRight),height:Math.max(0,height-safeTop-safeBottom)},naturalHeight,menuMinWidth??(searchable?240:0),side.current,searchHeight+44);
      side.current=geometry.side;
      const {top,left,width:menuWidth,height:menuHeight,maxHeight,above}=geometry;
      const next={top,left,width:menuWidth,height:menuHeight,maxHeight,above,fontFamily:getComputedStyle(button).fontFamily};
      setPosition(old=>old&&Object.keys(next).every(k=>old[k as keyof Position]===next[k as keyof Position])?old:next);
    }
    function schedule(event?: Event){
      // An option-list scroll must not move/flip the surrounding menu.
      if(event?.type==="scroll"&&event.target instanceof Node&&menu.current?.contains(event.target))return;
      if(!frame)frame=requestAnimationFrame(()=>{frame=0;measure();});
    }
    reposition.current=()=>schedule();
    measure();
    window.addEventListener("resize",schedule);window.addEventListener("scroll",schedule,true);window.visualViewport?.addEventListener("resize",schedule);window.visualViewport?.addEventListener("scroll",schedule);
    const observer=new ResizeObserver(()=>schedule());if(trigger.current)observer.observe(trigger.current);if(menu.current)observer.observe(menu.current);if(list.current)observer.observe(list.current);
    return()=>{reposition.current=()=>{};cancelAnimationFrame(frame);window.removeEventListener("resize",schedule);window.removeEventListener("scroll",schedule,true);window.visualViewport?.removeEventListener("resize",schedule);window.visualViewport?.removeEventListener("scroll",schedule);observer.disconnect();};
  },[open,portalHost,menuMinWidth,searchable,close,sheet]);

  useLayoutEffect(()=>{if(open)reposition.current();},[open,filtered]);
  const positioned=position!==null;
  useLayoutEffect(()=>{if(open&&!sheet&&positioned&&searchable)search.current?.focus({preventScroll:true});},[open,positioned,searchable,sheet]);
  useEffect(()=>{
    if(!open||sheet)return;
    function outside(event:PointerEvent){const target=event.target as Node;if(!root.current?.contains(target)&&!menu.current?.contains(target))close();}
    function focusOutside(event:FocusEvent){if(gesture.current)return;const target=event.target as Node;if(!root.current?.contains(target)&&!menu.current?.contains(target))close();}
    document.addEventListener("pointerdown",outside,true);document.addEventListener("focusin",focusOutside);return()=>{document.removeEventListener("pointerdown",outside,true);document.removeEventListener("focusin",focusOutside);};
  },[open,close,sheet]);
  useLayoutEffect(()=>{
    if(!open||active<0||!list.current)return;
    const option=document.getElementById(`${id}-option-${active}`);if(!option)return;
    const bounds=option.getBoundingClientRect(),viewport=list.current.getBoundingClientRect();
    // scrollIntoView also scrolls the page/modal/visual viewport. Move only this list.
    if(bounds.top<viewport.top)list.current.scrollTop-=viewport.top-bounds.top;
    else if(bounds.bottom>viewport.bottom)list.current.scrollTop+=bounds.bottom-viewport.bottom;
  },[open,active,id,query,position?.maxHeight]);

  function move(direction:1|-1){
    if(!filtered.some(o=>!o.disabled))return;
    for(let step=1;step<=filtered.length;step++){const index=(active+direction*step+filtered.length)%filtered.length;if(!filtered[index].disabled){setActive(index);return;}}
  }
  function keyDown(event:KeyboardEvent){
    if(event.key==="Escape"&&open){event.preventDefault();event.stopPropagation();close(true);return;}
    if(open&&sheet&&(event.key==="Tab"||(event.target instanceof Element&&event.target.closest("header button"))))return;
    if(event.key==="Tab"&&open){
      // A portalled search box must tab onward from its trigger, not from body end.
      if(document.activeElement===search.current){event.preventDefault();const scope=trigger.current?.closest('[role="dialog"],dialog')??document;const nodes=Array.from(scope.querySelectorAll<HTMLElement>('button,input,select,textarea,a[href],[tabindex="0"]')).filter(e=>!menu.current?.contains(e)&&e.tabIndex>=0&&!e.matches(':disabled')&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden');const index=nodes.indexOf(trigger.current!),next=index+(event.shiftKey?-1:1);(nodes[next]??(scope!==document?nodes[(next+nodes.length)%nodes.length]:trigger.current))?.focus();}
      close();return;
    }
    if(event.key==="ArrowDown"||event.key==="ArrowUp"){event.preventDefault();if(!open)show();else move(event.key==="ArrowDown"?1:-1);return;}
    if(open&&document.activeElement!==search.current&&(event.key==="Home"||event.key==="End")){event.preventDefault();const indexes=filtered.map((o,i)=>o.disabled?-1:i).filter(i=>i>=0);setActive(event.key==="Home"?indexes[0]??-1:indexes.at(-1)??-1);return;}
    if(event.key==="Enter"||(event.key===" "&&document.activeElement!==search.current)){event.preventDefault();if(open&&filtered[active])choose(filtered[active]);else if(!open)show();return;}
    if(!searchable&&event.key.length===1&&!event.ctrlKey&&!event.metaKey&&!event.altKey){const match=options.find(o=>!o.disabled&&labelText(o).toLocaleLowerCase().startsWith(event.key.toLocaleLowerCase()));if(match){event.preventDefault();if(open)setActive(filtered.indexOf(match));else choose(match,true,true);}}
  }
  const expanded=open&&!disabled&&!loading, activeId=expanded&&active>=0?optionId(active):undefined;
  const font=variant==="public"?"font-primary":"font-admin-primary", surface=integrated?"bg-transparent":variant==="public"?"bg-background":"bg-[#11110f]";
  const content = <>{sheet&&<header className={`${styles.sheetHeader} flex shrink-0 items-center justify-between gap-3 border-b border-border pb-3`}><h2 id={`${id}-sheet-title`} className="min-w-0 flex-1 break-words text-sm text-foreground">{ariaLabel??(label?text(label):hint)}</h2><button type="button" onClick={()=>search.current?.blur()} aria-label={t("hideKeyboard")} title={t("hideKeyboard")} className="inline-flex size-11 shrink-0 items-center justify-center border border-border text-foreground-secondary hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"><Keyboard aria-hidden size={18}/></button><button type="button" onClick={()=>close(true)} aria-label={t("close")} className="inline-flex size-11 shrink-0 items-center justify-center border border-border text-foreground-secondary hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"><X aria-hidden size={18}/></button></header>}
      {searchable&&<div data-select-search className="shrink-0 border-b border-border p-2"><div className="flex items-center gap-2 border border-border bg-background px-3"><Search aria-hidden size={14} className="shrink-0 text-foreground-muted"/><input ref={search} type="text" role="searchbox" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-label={t("search")} aria-controls={`${id}-listbox`} aria-activedescendant={activeId} tabIndex={expanded?0:-1} value={query} onChange={e=>setQuery(e.target.value)} placeholder={t("search")} className={`${styles.search} min-h-10 min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-foreground-muted sm:text-sm`}/></div></div>}
      <div ref={list} id={`${id}-listbox`} role="listbox" aria-label={ariaLabel??(label?text(label):hint)} className={`${styles.options} admin-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5`}>
        {filtered.map((option,index)=><div id={optionId(index)} key={option.value} role="option" aria-selected={option.value===selectedValue} aria-disabled={option.disabled||undefined} onPointerDown={e=>{
            if(option.disabled){e.preventDefault();return;}
            skipTouchClick.current=false;
            if(e.pointerType!=="mouse")gesture.current={id:e.pointerId,x:e.clientX,y:e.clientY,moved:false};
            // Retain search focus; touch commits on pointer-up instead of relying on a cancelled compatibility click.
            e.preventDefault();
          }} onPointerMove={e=>{
            if(gesture.current&&Math.hypot(e.clientX-gesture.current.x,e.clientY-gesture.current.y)>8)gesture.current.moved=true;
            if(e.pointerType==="mouse"&&!option.disabled)setActive(index);
          }} onPointerCancel={()=>{gesture.current=null;skipTouchClick.current=true;reposition.current();}} onPointerUp={e=>{
            const tap=gesture.current;gesture.current=null;
            if(e.pointerType==="mouse")return;
            if(option.disabled||!tap||tap.id!==e.pointerId||tap.moved){skipTouchClick.current=true;reposition.current();return;}
            if(!e.currentTarget.contains(document.elementFromPoint(e.clientX,e.clientY))){skipTouchClick.current=true;reposition.current();return;}
            // Keep the modal top layer until the native click finishes. Closing on pointerup
            // lets WebKit retarget the compatibility click to the underlying form.
            if(sheet)return;
            e.preventDefault();skipTouchClick.current=true;choose(option,sheet);
          }} onClick={()=>{if(skipTouchClick.current){skipTouchClick.current=false;return;}choose(option);}} className={`flex min-h-11 w-full items-center gap-3 rounded-[2px] px-3 py-2 text-left text-sm transition-colors ${option.value===selectedValue?"bg-accent/15 text-accent":index===active?"bg-surface text-foreground":"text-foreground-secondary hover:bg-surface hover:text-foreground"} ${option.disabled?"cursor-not-allowed opacity-40":"cursor-pointer"}`}>
          {option.icon&&<span aria-hidden className="shrink-0">{option.icon}</span>}<span className="min-w-0 flex-1 break-words">{labelText(option)}</span>{option.value===selectedValue&&<Check aria-hidden size={14} className="shrink-0"/>}
        </div>)}
        {!filtered.length&&<p role="status" className="px-3 py-6 text-center text-sm text-foreground-muted">{loading?t("loading"):t("empty")}</p>}
      </div></>;
  return <div ref={root} className={`relative min-w-0 ${className}`} onKeyDown={keyDown}>
    {label&&<label id={`${id}-label`} htmlFor={id} className={`mb-2 block ${font} text-[10px] uppercase tracking-[0.16em] text-foreground-muted`}>{text(label)}</label>}
    <button ref={trigger} id={id} type="button" role="combobox" title={selected?labelText(selected):hint} disabled={disabled||loading} aria-label={ariaLabel} aria-labelledby={!ariaLabel&&label?`${id}-label`:undefined} aria-haspopup={sheet?"dialog":"listbox"} aria-expanded={expanded} aria-controls={expanded&&sheet?`${id}-dialog`:hasOpened&&!sheet?`${id}-listbox`:undefined} aria-activedescendant={sheet?undefined:activeId} aria-required={required} aria-invalid={!!error||invalid} aria-describedby={[describedBy,error||invalid?`${id}-error`:null].filter(Boolean).join(" ")||undefined} onClick={()=>expanded?close():show()}
      className={`flex ${compact?"min-h-12":"min-h-11"} w-full items-center justify-between ${compact?"gap-1 px-2":"gap-3 px-4"} ${integrated?"rounded-none border-0":"rounded-[3px] border"} ${surface} py-3 text-left ${font} text-sm outline-none transition-colors ${error||invalid?"border-red-500/60":expanded?"border-accent":"border-border hover:border-foreground-muted focus-visible:border-accent"} focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:bg-surface disabled:text-foreground-muted disabled:opacity-60`}>
      <span className={`min-w-0 flex-1 truncate ${selected?"text-foreground":"text-foreground-muted"}`}>{loading?t("loading"):selected?.selectedLabel??(selected?labelText(selected):hint)}</span><ChevronDown aria-hidden size={compact?12:16} className={`shrink-0 text-foreground-muted transition-transform duration-150 motion-reduce:transition-none ${expanded?"rotate-180 text-accent":""}`}/>
    </button>
    {(name||required)&&<input type="text" name={name} value={selectedValue} onChange={()=>{}} required={required} disabled={disabled||loading} tabIndex={-1} autoComplete="off" aria-hidden="true" className="sr-only" onInvalid={event=>{event.preventDefault();setInvalid(true);trigger.current?.focus();}}/>}
    {(error||invalid)&&<p id={`${id}-error`} role="alert" className={`mt-1.5 ${font} text-xs text-red-300`}>{error?text(error):t("required")}</p>}
    {expanded&&sheet&&createPortal(<MobileSelectSheet id={`${id}-dialog`} titleId={`${id}-sheet-title`} trigger={trigger} search={search} panel={menu} session={sheetSession} onDismiss={close} className={`${font} ${variant==="public"?"bg-background":"bg-[#11110f]"} text-foreground`}>{content}</MobileSelectSheet>,document.body)}
    {hasOpened&&!sheet&&portalHost&&createPortal(<div ref={node=>{menu.current=node;}} aria-hidden={!expanded} style={{fontFamily:position?.fontFamily,position:"fixed",top:position?.top??0,left:position?.left??0,width:position?.width??240,height:searchable?position?.height:undefined,maxHeight:position?.maxHeight??320,opacity:expanded&&position?1:0,visibility:expanded&&position?"visible":"hidden",transform:`translateY(${expanded?0:position?.above?4:-4}px)`,pointerEvents:expanded?"auto":"none"}}
      className={`${styles.panel} z-[10000] flex min-w-0 flex-col overflow-hidden rounded-[3px] border border-border ${variant==="public"?"bg-background":"bg-[#11110f]"} ${font} shadow-2xl ${expanded?"transition-[opacity,transform]":"transition-[opacity,transform,visibility]"} duration-150 ease-out motion-reduce:transition-none`}>
      {content}
    </div>,portalHost)}
  </div>;
}
