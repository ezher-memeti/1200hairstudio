import "server-only";

/** Four concurrent jobs per claim; bounded rounds amortize worker startup safely. */
export async function drainCalendarJobs<T, R>(
  claim: () => Promise<T[]>,
  process: (jobs: T[]) => Promise<R[]>,
  deadline: number,
): Promise<R[]> {
  const results: R[] = [];
  // Leave time for an 8-second provider request and result persistence.
  for (let batch = 0; batch < 8 && Date.now() + 12000 < deadline; batch++) {
    const jobs = await claim();
    if (!jobs.length) break;
    results.push(...await process(jobs));
  }
  return results;
}
