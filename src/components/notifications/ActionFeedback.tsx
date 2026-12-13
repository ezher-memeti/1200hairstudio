"use client";
import { useEffect, useRef } from "react";
import { actionToastTone, toast, type ToastTone } from "@/lib/notifications/toast";

/** Observe action state in its owning component, so closing a modal cannot lose it. */
export function useActionToast(message?: string | null, tone?: ToastTone, source?: string) {
  const previous = useRef("");
  useEffect(() => {
    const key = message ? `${tone ?? ""}:${source ?? message}` : "";
    if (message && key !== previous.current) toast[tone ?? actionToastTone(source ?? message)](message);
    previous.current = key;
  }, [message, tone, source]);
}

export function useActionToastMap(notices: Record<string, { kind: ToastTone; text: string } | null | undefined>, translate: (text: string) => string) {
  const previous = useRef<typeof notices>({});
  useEffect(() => {
    for (const [key, notice] of Object.entries(notices)) {
      if (notice && notice !== previous.current[key]) toast[notice.kind](translate(notice.text));
    }
    previous.current = notices;
  }, [notices, translate]);
}
