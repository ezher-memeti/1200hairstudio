"use client";

import { useEffect, useRef, type CSSProperties } from "react";
import { useScrollVideoProgress } from "@/components/home/ScrollVideoSection";
import { useTranslations } from "next-intl";
import { ArrowUpRight } from "lucide-react";
import styles from "./review-call-to-action.module.css";

export default function ReviewCallToAction({ href, label }: { href: string; label: string }) {
  const t = useTranslations("reviewCta");
  const root = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const progress = useScrollVideoProgress();
  // Section 2's last content group finishes revealing at progress 0.76.
  const close = Math.min(Math.max((progress - 0.5) / (0.76 - 0.5), 0), 1);

  useEffect(() => {
    const element = root.current;
    const inner = content.current;
    if (!element || !inner) return;
    let frame: number | null = null;
    const update = () => {
      frame = null;
      const rect = element.getBoundingClientRect();
      if (!rect.height) return;
      // Start closing before the strip leaves the screen, mirroring its entrance.
      const range = window.innerHeight * 0.3;
      const inset = window.innerHeight * 0.06;
      const enter = Math.min(Math.max((window.innerHeight - inset - rect.top) / range, 0), 1);
      const leave = Math.min(Math.max((rect.bottom - inset) / range, 0), 1);
      const visibility = Math.min(enter, leave);
      inner.style.setProperty("--review-cta-reveal-opacity", String(visibility * visibility));
      inner.style.setProperty("--review-cta-reveal-y", `${(leave - enter) * 48}px`);
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(update);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, []);

  return <section id="reviews" ref={root} aria-labelledby="review-cta-heading" data-review-cta-reveal className="bg-transparent py-6 sm:py-8">
    <div ref={content} className={styles.revealContent} style={{
      "--review-cta-section-two-opacity": 1 - close,
      "--review-cta-section-two-y": `${-close * 48}px`,
    } as CSSProperties}>
      <div className="page-container flex min-w-0 flex-col gap-5 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
        <div className="min-w-0"><h2 id="review-cta-heading" className="font-display text-[clamp(1.75rem,4vw,2.75rem)] leading-tight text-foreground">{t("heading")}</h2><p className="mt-2 max-w-xl font-primary text-sm leading-6 text-foreground-secondary">{t("description")}</p></div>
        <a href={href} target="_blank" rel="noopener noreferrer" data-analytics="contact" data-analytics-contact="review" aria-label={t("accessibleLabel")} className="group inline-flex min-h-12 max-w-full items-center justify-center gap-3 self-start border border-accent/50 px-5 py-3 font-primary text-xs uppercase tracking-[0.14em] text-accent transition-colors hover:border-accent hover:bg-accent/[0.06] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent sm:shrink-0 sm:self-auto"><span>{label || t("button")}</span><ArrowUpRight size={16} strokeWidth={1.25} aria-hidden="true" className="shrink-0 transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 motion-reduce:transition-none" /></a>
      </div>
    </div>
  </section>;
}
