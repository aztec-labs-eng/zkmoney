/**
 * Storage migration: the preferences older builds kept in `localStorage`, carried into device state
 * by its load. Remove when no supported build keeps them in `localStorage`.
 */
import { bestEffortSync } from "@obsidion/core/errors"
import type { Write } from "@obsidion/front-core"

export function carryLocalPrefs(
  w: Write,
  keys: readonly string[],
  reads: (key: string, raw: string) => boolean,
): ReadonlyMap<string, string> {
  const carried = new Map<string, string>()
  for (const key of keys) {
    const raw = olderValue(key)
    if (raw === null || !reads(key, raw)) continue
    w.put(key, raw)
    carried.set(key, raw)
  }
  return carried
}

function olderValue(key: string): string | null {
  return bestEffortSync("storage.unavailable", () => localStorage.getItem(key), null)
}
