"use client";

import { useTransition } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { usePathname, useRouter } from "@/i18n/navigation";
import { lastPage, type PageRequest } from "@/lib/pagination";
import AdminSelect from "@/components/admin/AdminSelect";

export default function Pagination({ page, pageSize, total, prefix = "", onChange, loading = false }: PageRequest & { total: number; prefix?: string; onChange?: (page: number, pageSize: number) => void; loading?: boolean }) {
  const t = useTranslations("pagination");
  const router = useRouter(); const pathname = usePathname(); const search = useSearchParams();
  const [transitioning, startTransition] = useTransition();
  const pending = transitioning || loading;
  const pages = lastPage(total, pageSize);
  function navigate(next: number, size = pageSize) {
    if (onChange) { onChange(next, size); return; }
    const params = new URLSearchParams(search.toString());
    params.set(`${prefix}page`, String(next)); params.set(`${prefix}pageSize`, String(size));
    startTransition(() => router.push(`${pathname}?${params}`, { scroll: false }));
  }
  const button = "inline-flex h-11 w-11 shrink-0 items-center justify-center border border-border text-foreground-secondary transition-colors hover:border-accent/50 hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40";
  return <nav aria-label={t("label")} aria-busy={pending} className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-4 text-xs text-foreground-secondary">
    <span role="status" aria-live="polite">{pending ? (`${t("loading")} `) : ""}{total === 0 ? "0" : `${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)}`} {t("of")} {total}</span>
    <div className="flex flex-wrap items-center gap-2">
      <div className="w-24"><AdminSelect aria-label={t("rowsPerPage")} value={String(pageSize)} options={[10,20,50].map(size => ({ value: String(size), label: String(size) }))} onChange={size => navigate(1, Number(size))} disabled={pending}/></div>
      <button type="button" className={button} disabled={pending || page <= 1} onClick={() => navigate(page - 1)} aria-label={t("previous")}><ChevronLeft aria-hidden="true" size={16}/></button>
      <span className="tabular-nums">{page} / {pages}</span>
      <button type="button" className={button} disabled={pending || page >= pages} onClick={() => navigate(page + 1)} aria-label={t("next")}><ChevronRight aria-hidden="true" size={16}/></button>
    </div>
  </nav>;
}
