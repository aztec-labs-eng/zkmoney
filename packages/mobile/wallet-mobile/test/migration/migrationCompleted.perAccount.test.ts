import { beforeEach, describe, expect, it, vi } from "vitest"

// In-memory AsyncStorage shared by migrationCompleted + restoreMarker.
const store = new Map<string, string>()
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => store.get(k) ?? null,
    setItem: async (k: string, v: string) => void store.set(k, v),
  },
}))

import {
  isMigrationCompleted,
  markMigrationCompleted,
  migrateLegacyCompletionOnce,
} from "../../src/migration/migrationCompleted"
import { writeRestoreMarker } from "../../src/migration/restoreMarker"

const V = 2934756905 // a frozen rollup version
const A = "0xaAaAaA"
const B = "0xbBbBbB"
const LEGACY_KEY = "@obsidion/migration/completed"

describe("migrationCompleted (per-account)", () => {
  beforeEach(() => store.clear())

  it("scopes completion by (version, account)", async () => {
    await markMigrationCompleted(V, A)
    expect(await isMigrationCompleted(V, A)).toBe(true)
    expect(await isMigrationCompleted(V, B)).toBe(false)
  })

  it("is case-insensitive on the account address", async () => {
    await markMigrationCompleted(V, A.toLowerCase())
    expect(await isMigrationCompleted(V, A.toUpperCase())).toBe(true)
  })

  describe("legacy version-only flag bridge", () => {
    // Simulate a pre-scoping install: a device-wide version-only completion flag.
    const seedLegacy = () => store.set(LEGACY_KEY, JSON.stringify([V]))

    it("eager migration attributes the legacy flag to the account current at first boot", async () => {
      seedLegacy()
      await migrateLegacyCompletionOnce(A)
      expect(await isMigrationCompleted(V, A)).toBe(true)
    })

    it("ACCEPTANCE: A migrates (legacy), then B restores on the same device → B still prompts", async () => {
      seedLegacy() // A migrated under the old code
      await migrateLegacyCompletionOnce(A) // first boot of new code, A current
      // B restores: a marker exists for B now.
      await writeRestoreMarker(B, { frozenRollupVersion: V, v4L2Address: "0xv4b", at: 1 })
      // A stays migrated (compound key), B is NOT masked by the legacy flag.
      expect(await isMigrationCompleted(V, A)).toBe(true)
      expect(await isMigrationCompleted(V, B)).toBe(false)
    })

    it("part-2 fallback: before eager migration, a legacy flag is trusted only with no restore marker", async () => {
      seedLegacy()
      // No eager migration run yet, no restore anywhere → legacy flag trusted for the current account.
      expect(await isMigrationCompleted(V, A)).toBe(true)
      // A restore appears → account-less legacy flag no longer blindly trusted.
      await writeRestoreMarker(B, { frozenRollupVersion: V, v4L2Address: "0xv4b", at: 1 })
      expect(await isMigrationCompleted(V, A)).toBe(false)
    })

    it("eager migration is one-time and idempotent", async () => {
      seedLegacy()
      await migrateLegacyCompletionOnce(A)
      // A second call with a different account must NOT attribute the legacy flag to it.
      await migrateLegacyCompletionOnce(B)
      expect(await isMigrationCompleted(V, B)).toBe(false)
      expect(await isMigrationCompleted(V, A)).toBe(true)
    })
  })
})
