/**
 * Decides when `run` starts for each item. A platform that isolates request groups starts items at
 * random times, so requests for different groups do not reach the server as one burst.
 */
export type Spread = <T>(
  items: readonly T[],
  run: (item: T) => Promise<unknown>,
  signal?: AbortSignal,
) => Promise<void>

/** Every item at once. */
export const allAtOnce: Spread = async (items, run) => {
  await Promise.all(items.map(run))
}
