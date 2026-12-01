/** Like Promise.all over a map, but with at most `limit` calls in flight. Keeps input order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await fn(items[index]!, index)
    }
  }
  const workers = Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, worker)
  await Promise.all(workers)
  return results
}
