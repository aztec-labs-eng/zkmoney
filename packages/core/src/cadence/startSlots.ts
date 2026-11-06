/** The least time between two starts, so a server never sees them as one burst. */
export const MIN_START_GAP_MS = 200

export interface StartSlotsOptions {
  /** How far ahead a start may be placed. */
  windowMs: number
  now: () => number
  random: () => number
}

/**
 * Spaces out the starts of requests that must not look related. Each call answers how long its
 * caller waits: until a random free slot within the next `windowMs`, at least
 * {@link MIN_START_GAP_MS} from every other start; past a full window, the next free slot.
 */
export function startSlots({ windowMs, now, random }: StartSlotsOptions): () => number {
  // Slots already taken, counted in units of MIN_START_GAP_MS.
  const taken = new Set<number>()
  const count = Math.max(1, Math.floor(windowMs / MIN_START_GAP_MS))
  return () => {
    const at = now()
    const first = Math.ceil(at / MIN_START_GAP_MS)
    for (const slot of taken) if (slot < first) taken.delete(slot)
    const free = Array.from({ length: count }, (_, i) => first + i).filter((s) => !taken.has(s))
    let slot = free.length ? free[Math.floor(random() * free.length)]! : first + count
    while (taken.has(slot)) slot++
    taken.add(slot)
    return slot * MIN_START_GAP_MS - at
  }
}
