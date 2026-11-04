/**
 * Starts `run` for each item. A platform that keeps isolation groups apart starts them at random
 * times, so requests of different groups do not leave as one burst.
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
