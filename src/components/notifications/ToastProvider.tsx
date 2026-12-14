"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, CircleAlert, TriangleAlert, Info, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast, toastStore, type ToastRecord } from "@/lib/notifications/toast";
import styles from "./ToastProvider.module.css";
const icons = { success: CheckCircle2, error: CircleAlert, warning: TriangleAlert, info: Info };
function ToastItem({ item }: { item: ToastRecord }) {
  const t = useTranslations("toast"), Icon = icons[item.tone];
  const [initialAge] = useState(() => `${-(Date.now() - item.createdAt)}ms`);
  useEffect(() => {
    const remaining = Math.max(0, 5000 - (Date.now() - item.createdAt));
    const timer = setTimeout(() => toast.dismiss(item.id), remaining);
    return () => clearTimeout(timer);
  }, [item.id, item.createdAt]);
  useEffect(() => {
    if (!item.exiting) return;
    const timer = setTimeout(() => toast.remove(item.id), 180);
    return () => clearTimeout(timer);
  }, [item.id, item.exiting]);
  return <li className={styles.item} data-tone={item.tone} data-exiting={item.exiting || undefined} style={{ "--toast-age": initialAge } as React.CSSProperties}>
    <Icon size={20} strokeWidth={1.5} aria-hidden className={styles.icon} />
    <div className={styles.copy} role={item.tone === "error" ? "alert" : "status"} aria-atomic="true"><p className={styles.title}>{item.title || t(item.tone)}</p>{item.description && <p className={styles.description}>{item.description}</p>}</div>
    <button type="button" className={styles.close} onClick={() => toast.dismiss(item.id)} aria-label={t("close")}><X size={16} aria-hidden /></button>
    <span className={styles.progress} aria-hidden />
  </li>;
}
/** One root viewport; the external store outlives forms, dialogs and navigation. */
export default function ToastProvider() {
  const t = useTranslations("toast"), locale = useLocale();
  const records = useSyncExternalStore(toastStore.subscribe, toastStore.getSnapshot, toastStore.getServerSnapshot);
  const viewport = useRef<HTMLElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null), [font, setFont] = useState<string>();
  const openDialogs = useRef<HTMLDialogElement[]>([]);
  useEffect(() => {
    const resolveHost = (changes: MutationRecord[] = []) => {
      openDialogs.current = openDialogs.current.filter(dialog => dialog.isConnected && dialog.open && dialog.matches(":modal"));
      for (const change of changes) {
        if (change.target instanceof HTMLDialogElement && change.target.open && change.target.matches(":modal")) {
          openDialogs.current = [...openDialogs.current.filter(dialog => dialog !== change.target), change.target];
        }
      }
      for (const dialog of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) {
        if (dialog.matches(":modal") && !openDialogs.current.includes(dialog)) openDialogs.current.push(dialog);
      }
      setHost(openDialogs.current.at(-1) ?? document.body);
    };
    resolveHost();
    const observer = new MutationObserver(changes => {
      if (changes.some(change => change.type === "attributes" && change.target instanceof HTMLDialogElement || [...change.addedNodes, ...change.removedNodes].some(node => node instanceof Element && (node.matches("dialog") || node.querySelector("dialog"))))) resolveHost(changes);
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const theme = document.querySelector(".admin-theme");
    setFont(getComputedStyle(theme ?? document.body).getPropertyValue(theme ? "--font-admin-primary" : "--font-primary"));
  }, [locale, records, host]);
  useEffect(() => {
    const element = viewport.current;
    if (!element || typeof element.showPopover !== "function") return;
    if (!records.length) { if (element.matches(":popover-open")) element.hidePopover(); return; }
    if (!element.matches(":popover-open")) element.showPopover();
  }, [host, records]);
  if (!host) return null;
  return createPortal(<section ref={viewport} popover="manual" className={styles.viewport} aria-label={t("region")} style={{ fontFamily: font }}><ol className={styles.stack}>{records.map(item => <ToastItem key={item.id} item={item} />)}</ol></section>, host);
}
