export type PageRequest = { page: number; pageSize: number };
export type PageResult<T> = PageRequest & { items: T[]; total: number };
export type PageSearchParams = Record<string, string | string[] | undefined>;
export function parsePage(input: PageSearchParams = {}, prefix = ""): PageRequest {
  const params = { page: input[`${prefix}page`], pageSize: input[`${prefix}pageSize`] };
  const raw = typeof params.page === "string" && /^[1-9]\d{0,6}$/.test(params.page) ? Number(params.page) : 1;
  const size = typeof params.pageSize === "string" ? Number(params.pageSize) : 20;
  return { page: raw, pageSize: [10, 20, 50].includes(size) ? size : 20 };
}
export function pageRange({ page, pageSize }: PageRequest): [number, number] {
  return [(page - 1) * pageSize, page * pageSize - 1];
}
export function lastPage(total: number, pageSize: number) { return Math.max(1, Math.ceil(total / pageSize)); }
