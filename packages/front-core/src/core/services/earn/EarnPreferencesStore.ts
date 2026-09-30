/**
 * Design-review preferences: Include cents and Every month. Neither adapter can run them (see
 * `EarnCapabilities.centsSweep` and `recurring`), so they live beside the port rather than on it
 * and the real adapter implements nothing for them. One JSON record under
 * `@obsidion/earn/preferences`; the bigint travels as a decimal string, the port's edge rule.
 * Snapshot and listeners are `useSyncExternalStore`-shaped, as `LocalConfigStore`.
 */

import type { IStorageAdapter } from "../../storages/adapter"
import { logger } from "src/utils/logger"

export const EARN_PREFERENCES_STORAGE_KEY = "@obsidion/earn/preferences"

export interface EarnPreferences {
  includeCents: boolean
  /** DAI base units to stake on the 1st; null when off. */
  monthlyTopUpAtomic: bigint | null
}

export const EARN_PREFERENCES_DEFAULTS: Readonly<EarnPreferences> = {
  includeCents: false,
  monthlyTopUpAtomic: null,
}

/** The persisted shape. Each field is checked on read; a bad one falls back to its default. */
interface StoredEarnPreferences {
  includeCents: boolean
  monthlyTopUpAtomic: string | null
}

function encode(preferences: EarnPreferences): string {
  const stored: StoredEarnPreferences = {
    includeCents: preferences.includeCents,
    monthlyTopUpAtomic:
      preferences.monthlyTopUpAtomic === null ? null : preferences.monthlyTopUpAtomic.toString(),
  }
  return JSON.stringify(stored)
}

/** A decimal string becomes a bigint; null stays off; anything else is a bad write, read as off. */
function decodeAtomic(value: unknown): bigint | null {
  return typeof value === "string" && /^\d+$/.test(value) ? BigInt(value) : null
}

function decode(raw: string | null): EarnPreferences {
  if (raw === null) return { ...EARN_PREFERENCES_DEFAULTS }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    logger.warn("[EarnPreferencesStore] Discarding malformed record:", err)
    return { ...EARN_PREFERENCES_DEFAULTS }
  }
  if (typeof parsed !== "object" || parsed === null) return { ...EARN_PREFERENCES_DEFAULTS }
  const record = parsed as Partial<Record<keyof StoredEarnPreferences, unknown>>
  return {
    includeCents:
      typeof record.includeCents === "boolean"
        ? record.includeCents
        : EARN_PREFERENCES_DEFAULTS.includeCents,
    monthlyTopUpAtomic: decodeAtomic(record.monthlyTopUpAtomic),
  }
}

function same(a: EarnPreferences, b: EarnPreferences): boolean {
  return a.includeCents === b.includeCents && a.monthlyTopUpAtomic === b.monthlyTopUpAtomic
}

export class EarnPreferencesStore {
  private static instance: EarnPreferencesStore | null = null
  private snapshot: EarnPreferences = EARN_PREFERENCES_DEFAULTS
  private readonly listeners = new Set<() => void>()
  private loadPromise: Promise<void> | null = null

  private constructor(private readonly storage: IStorageAdapter) {}

  /** Process-wide, as the sibling stores: the composition root primes it with the storage. */
  static get(storage?: IStorageAdapter): EarnPreferencesStore {
    if (!EarnPreferencesStore.instance) {
      if (!storage) {
        throw new Error("First call to EarnPreferencesStore.get requires a storage adapter")
      }
      EarnPreferencesStore.instance = new EarnPreferencesStore(storage)
    }
    return EarnPreferencesStore.instance
  }

  /** Test seam; drops the singleton. Production code never calls this. */
  static resetForTests(): void {
    EarnPreferencesStore.instance = null
  }

  /**
   * Hydrate once; memoized so repeat calls are free. Never rejects: a dead backend costs the saved
   * choices, not the screen.
   */
  load(): Promise<void> {
    return (this.loadPromise ??= this.doLoad())
  }

  private async doLoad(): Promise<void> {
    let raw: string | null = null
    try {
      raw = await this.storage.getItem(EARN_PREFERENCES_STORAGE_KEY)
    } catch (err) {
      logger.warn("[EarnPreferencesStore] Read failed, using defaults:", err)
    }
    this.publish(decode(raw))
  }

  /** Synchronous, immutable; the reference changes only when a value does. Defaults until load. */
  getSnapshot = (): EarnPreferences => this.snapshot

  get(): EarnPreferences {
    return this.snapshot
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Merge, persist, then publish. Waits for the first read so a patch never replaces a saved record
   * with the defaults. An explicit `undefined` in the patch leaves that field alone; `null` turns
   * the monthly top-up off.
   */
  async set(patch: Partial<EarnPreferences>): Promise<void> {
    await this.load()
    const next: EarnPreferences = {
      includeCents: patch.includeCents ?? this.snapshot.includeCents,
      monthlyTopUpAtomic:
        patch.monthlyTopUpAtomic !== undefined
          ? patch.monthlyTopUpAtomic
          : this.snapshot.monthlyTopUpAtomic,
    }
    await this.storage.setItem(EARN_PREFERENCES_STORAGE_KEY, encode(next))
    this.publish(next)
  }

  private publish(next: EarnPreferences): void {
    if (same(this.snapshot, next)) return
    this.snapshot = next
    for (const listener of this.listeners) {
      try {
        listener()
      } catch (err) {
        logger.warn("[EarnPreferencesStore] listener error:", err)
      }
    }
  }
}
