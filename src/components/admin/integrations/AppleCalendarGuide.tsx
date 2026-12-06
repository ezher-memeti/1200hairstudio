"use client";
import { useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { CalendarDays, ChevronDown, Info } from "lucide-react";

type Device = "ios" | "mac";
const devices = ["ios", "mac"] as const;
const steps = {
  ios: ["accounts", "google", "enable", "select"],
  mac: ["accounts", "enable", "select"],
} as const;
const focus =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent";
export default function AppleCalendarGuide({
  providerCard = false,
}: {
  providerCard?: boolean;
}) {
  const ux = useTranslations("adminCalendarUx");
  const t = useTranslations("googleCalendar"),
    id = useId();
  const [open, setOpen] = useState(false),
    [device, setDevice] = useState<Device>("ios");
  const tabs = useRef<Record<Device, HTMLButtonElement | null>>({
    ios: null,
    mac: null,
  });
  return (
    <section
      aria-labelledby={`${id}-heading`}
      className={
        providerCard
          ? "min-w-0 space-y-3 border border-border bg-background/30 p-4"
          : "border-t border-border pt-5"
      }
    >
      <div className="flex items-start gap-3">
        <CalendarDays
          size={18}
          strokeWidth={1.4}
          className="mt-1 shrink-0 text-accent"
          aria-hidden="true"
        />
        <div className="min-w-0">
          <h3
            id={`${id}-heading`}
            className={
              providerCard
                ? "text-sm text-foreground"
                : "text-lg text-foreground"
            }
          >
            {t("appleHeading")}
          </h3>
          <p
            className={
              providerCard
                ? "mt-1 max-w-2xl text-xs leading-5 text-foreground-secondary"
                : "mt-1 max-w-2xl text-sm leading-6 text-foreground-secondary"
            }
          >
            {t("appleGuide.intro")}
          </p>
        </div>
      </div>
      <button
        type="button"
        id={`${id}-toggle`}
        aria-expanded={open}
        aria-controls={`${id}-guide`}
        onClick={() => setOpen((value) => !value)}
        className={`mt-3 flex min-h-11 w-full items-center justify-between gap-4 py-2 text-left text-xs text-accent transition-colors hover:text-foreground ${focus}`}
      >
        <span>{providerCard ? ux("appleSetup") : t("appleGuide.toggle")}</span>
        <ChevronDown
          size={16}
          aria-hidden="true"
          className={`shrink-0 transition-transform duration-300 motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
        />
      </button>
      <div
        id={`${id}-guide`}
        role="region"
        aria-labelledby={`${id}-toggle`}
        aria-hidden={!open}
        ref={(node) => {
          if (node) node.inert = !open;
        }}
        className={`grid transition-[grid-template-rows,visibility] duration-300 ease-out motion-reduce:transition-none ${open ? "visible grid-rows-[1fr]" : "invisible grid-rows-[0fr]"}`}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="space-y-5 pb-1 pt-3">
            <div
              role="tablist"
              aria-label={t("appleGuide.device")}
              className="grid grid-cols-2 border border-border bg-background p-1 sm:max-w-sm"
            >
              {devices.map((value) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  id={`${id}-${value}-tab`}
                  aria-controls={`${id}-${value}-panel`}
                  aria-selected={device === value}
                  tabIndex={device === value ? 0 : -1}
                  ref={(node) => {
                    tabs.current[value] = node;
                  }}
                  onClick={() => setDevice(value)}
                  onKeyDown={(event) => {
                    if (
                      !["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                        event.key,
                      )
                    )
                      return;
                    event.preventDefault();
                    const next =
                      event.key === "Home"
                        ? "ios"
                        : event.key === "End"
                          ? "mac"
                          : value === "ios"
                            ? "mac"
                            : "ios";
                    setDevice(next);
                    tabs.current[next]?.focus();
                  }}
                  className={`min-h-11 min-w-0 px-3 py-2 text-xs transition-colors ${focus} ${device === value ? "bg-accent/[0.1] text-accent" : "text-foreground-muted hover:text-foreground"}`}
                >
                  {t(`appleGuide.${value}.label`)}
                </button>
              ))}
            </div>
            {devices.map((value) => (
              <div
                key={value}
                id={`${id}-${value}-panel`}
                role="tabpanel"
                aria-labelledby={`${id}-${value}-tab`}
                hidden={device !== value}
              >
                <ol role="list" className="space-y-4">
                  {steps[value].map((step, index) => (
                    <li key={step} className="flex min-w-0 items-start gap-3">
                      <span
                        aria-hidden="true"
                        className="flex size-6 shrink-0 items-center justify-center border border-accent/30 text-[10px] tabular-nums text-accent"
                      >
                        {index + 1}
                      </span>
                      <div className="min-w-0">
                        <h4 className="text-sm font-medium text-foreground">
                          {t(`appleGuide.${value}.steps.${step}.title`)}
                        </h4>
                        <p className="mt-1 text-xs leading-5 text-foreground-secondary">
                          {t(`appleGuide.${value}.steps.${step}.body`)}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            ))}
            <div className="border-t border-border pt-4">
              <h4 className="text-sm font-medium text-foreground">
                {t("appleGuide.troubleHeading")}
              </h4>
              <ul className="mt-2 list-disc space-y-1.5 pl-4 text-xs leading-5 text-foreground-secondary marker:text-accent">
                {["account", "sync", "refresh", "timing"].map((key) => (
                  <li key={key}>{t(`appleGuide.trouble.${key}`)}</li>
                ))}
              </ul>
              <a
                href="https://calendar.google.com/calendar/syncselect"
                target="_blank"
                rel="noopener noreferrer"
                className={`mt-3 inline-flex min-h-11 items-center text-xs text-accent underline underline-offset-4 ${focus}`}
              >
                {t("googleSupport")}
              </a>
            </div>
            <aside className="flex items-start gap-3 border border-border bg-background px-3 py-3">
              <Info
                size={16}
                className="mt-0.5 shrink-0 text-accent"
                aria-hidden="true"
              />
              <div className="min-w-0 space-y-2 text-xs leading-5 text-foreground-secondary">
                <p>{t("oneWay")}</p>
                <p className="text-foreground-muted">
                  {t("appleGuide.deviceLimit")}
                </p>
              </div>
            </aside>
            <a
              href="https://support.apple.com/guide/iphone/set-up-multiple-calendars-iph3d1110d4/ios"
              target="_blank"
              rel="noopener noreferrer"
              className={`inline-flex min-h-11 items-center text-xs text-accent underline underline-offset-4 ${focus}`}
            >
              {t("appleSupport")}
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
