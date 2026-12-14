import "server-only";
import { lastPage, type PageRequest, type PageResult } from "./index";

/** Only retries for a stale/deleted last page; normal navigation issues one bounded query. */
export async function readPage<T>(request: PageRequest, load: (page: number) => PromiseLike<{ data: T[] | null; count: number | null; error: unknown }>): Promise<PageResult<T>> {
  let result = await load(request.page);
  if (result.error) throw new Error("Unable to load records.");
  const total = result.count ?? 0;
  const page = Math.min(request.page, lastPage(total, request.pageSize));
  if (page !== request.page && total > 0) result = await load(page);
  if (result.error) throw new Error("Unable to load records.");
  return { ...request, page, total, items: result.data ?? [] };
}
