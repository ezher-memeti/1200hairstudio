"use client";

export type ToastTone = "success" | "error" | "warning" | "info";
export type ToastOptions = { title?: string; description?: string; id?: string };
export type ToastRecord = ToastOptions & { id: string; tone: ToastTone; createdAt: number; exiting: boolean };
const empty: ToastRecord[] = [];
let records = empty;
let sequence = 0;
const listeners = new Set<() => void>();
let queued = false;
function publish() {
  // Notify outside the caller's React lifecycle; never update a provider during render.
  if (queued) return;
  queued = true;
  queueMicrotask(() => { queued = false; listeners.forEach(listener => listener()); });
}
export function safeToastText(value?: string) {
  if (!value) return "";
  // Do not surface raw provider/SQL diagnostics, private links, or credential material.
  if (/(?:PGRST\d+|SQLSTATE|duplicate key|violates.{0,80}constraint|relation.{0,80}does not exist|permission denied for (?:table|schema|function)|syntax error|\bat\s+\S+\s*\([^)]*:\d+:\d+|service_role|access_token|refresh_token|client_secret|Bearer\s|eyJ[\w-]+\.|[?&](?:code|token|token_hash)=)/i.test(value)) return "";
  return value.slice(0, 1500);
}
function show(tone: ToastTone, message: string, options: ToastOptions = {}) {
  if (typeof window === "undefined") return "";
  const description = safeToastText(options.description ?? message);
  const title = safeToastText(options.title);
  // An empty sanitized result is displayed using the localized generic title.
  const duplicate = records.find(item => !item.exiting && (options.id ? item.id === options.id : item.tone === tone && item.description === description && item.title === title));
  if (duplicate) return duplicate.id;
  const id = options.id ?? `toast-${++sequence}`;
  records = [{ id, tone, title, description, createdAt: Date.now(), exiting: false }, ...records.filter(item => item.id !== id)];
  publish();
  return id;
}
export const toast = {
  success: (message: string, options?: ToastOptions) => show("success", message, options),
  error: (message: string, options?: ToastOptions) => show("error", message, options),
  warning: (message: string, options?: ToastOptions) => show("warning", message, options),
  info: (message: string, options?: ToastOptions) => show("info", message, options),
  dismiss(id: string) { records = records.map(item => item.id === id ? { ...item, exiting: true } : item); publish(); },
  remove(id: string) { records = records.filter(item => item.id !== id); publish(); },
};
export const toastStore = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  getSnapshot: () => records,
  getServerSnapshot: () => empty,
};

/** Legacy action strings have no discriminant. Unknown results stay informational. */
export function actionToastTone(message: string): ToastTone {
  if (/\b(?:warning|warnung)|email.{0,40}(?:failed|failure|could not)|(?:saved|updated|created).{0,100}(?:but|however|not sent|skipped)/i.test(message)) return "warning";
  if (/\b(?:error|failed|failure|unable|cannot|invalid|expired|denied|unavailable|incorrect|wrong|missing|not found|not (?:sent|saved|updated|created|deleted|allowed|permitted)|couldn.t|could not|must|please wait|fehler|fehlgeschlagen|ungültig|abgelaufen|konnte nicht|nicht möglich)\b/i.test(message)) return "error";
  if (/\b(?:success|successfully|saved|updated|created|deleted|removed|cancelled|sent|copied|subscribed|unsubscribed|erfolgreich|gespeichert|aktualisiert|erstellt|gelöscht|gesendet|kopiert)\b/i.test(message)) return "success";
  return "info";
}
