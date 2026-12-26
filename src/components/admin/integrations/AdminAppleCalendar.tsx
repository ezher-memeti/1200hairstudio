"use client";
import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import AppleCalendarCard from "@/components/shared/AppleCalendarCard";
import { calendarRequest } from "@/lib/admin-calendar/client";

const root = "/api/admin/integrations/apple-calendar";
type Apple = { testOnly: boolean; active: boolean; confirmed: boolean; id: string | null };
export default function AdminAppleCalendar() {
  const locale = useLocale(),
    t = useTranslations("customerCalendar"),
    ux = useTranslations("calendarUx"),
    admin = useTranslations("adminCalendarUx");
  const [apple, setApple] = useState<Apple | null>(null),
    [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    setFailed(false);
    try {
      setApple((await calendarRequest("status", undefined, "", root)).apple);
    } catch {
      setApple(null);
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (!apple)
    return (
      <div className="min-w-0 space-y-3 border border-border p-4">
        <h3 className="text-sm text-foreground">{t("apple")}</h3>
        <p role="status" className="text-xs text-foreground-muted">
          {failed ? admin("unavailable") : ux("checking")}
        </p>
        {failed && (
          <button
            type="button"
            className="min-h-11 text-xs text-accent"
            onClick={load}
          >
            {ux("retry")}
          </button>
        )}
      </div>
    );
  return (
    <AppleCalendarCard
      studio
      apple={apple}
      enabled
      busy={busy}
      setBusy={setBusy}
      request={async (name) => {
        const body = {
          ...(name === "apple" || name === "rotate" ? { locale } : {}),
          ...(name === "apple" ? {} : { confirm: true, id: apple.id }),
        };
        try {
          const result = await calendarRequest(name, body, "", root);
          setApple(result.apple);
          return result;
        } catch (error) {
          if (error instanceof Error && error.message === "stale_connection")
            await load();
          throw error;
        }
      }}
    />
  );
}
