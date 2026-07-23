// Per-account record of which frozen-generation migrations reached `done`.
// Migration detection (`hasLocalState`) is a store-PRESENCE heuristic and cannot
// tell "already migrated" — the v4 PXE store keeps its (now-spent) notes — so
// without this it would re-prompt forever. This is the authoritative
// stop-prompting signal.
//
// Scoped by (rollupVersion, v5 L2 address): once restore login lets a SECOND,
// different account replace a first on one device, a device-wide version-only
// flag would silently suppress the second account's real migration. A legacy
// version-only flag (written before this scoping shipped) is bridged two ways:
//   1. one-time eager migration at first boot of this code attributes it to the
//      account current at that moment (unambiguous — no restore can predate this
//      boot), after which the legacy key is never consulted;
//   2. any read that races ahead of (1) trusts a legacy-true only when NO restore
//      marker exists for ANY account — any restore activity invalidates blind
//      trust in the account-less flag.
import AsyncStorage from "@react-native-async-storage/async-storage"
import { anyRestoreMarkerExists } from "./restoreMarker"

const LEGACY_KEY = "@obsidion/migration/completed" // number[] (version-only)
const KEY = "@obsidion/migration/completed/v2" // string[] of "<version>:<l2addr>"
const LEGACY_MIGRATED_KEY = "@obsidion/migration/completedLegacyMigrated"

const norm = (addr: string): string => addr.toLowerCase()
const compound = (version: number, account: string): string => `${version}:${norm(account)}`

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

async function readCompound(): Promise<string[]> {
  const v = await readJson<unknown>(KEY, [])
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []
}

async function readLegacy(): Promise<number[]> {
  const v = await readJson<unknown>(LEGACY_KEY, [])
  return Array.isArray(v) ? v.filter((n): n is number => typeof n === "number") : []
}

export async function isMigrationCompleted(version: number, account: string): Promise<boolean> {
  if ((await readCompound()).includes(compound(version, account))) return true
  // Legacy version-only flag: consulted ONLY in the race window before the
  // one-time eager migration (part 1) attributes it to an account — and even
  // then only while no restore has happened on this device (part 2). Once eager
  // migration has run, the legacy key is never trusted again.
  if (await readJson<boolean>(LEGACY_MIGRATED_KEY, false)) return false
  if ((await readLegacy()).includes(version) && !(await anyRestoreMarkerExists())) return true
  return false
}

export async function markMigrationCompleted(version: number, account: string): Promise<void> {
  const done = await readCompound()
  const key = compound(version, account)
  if (done.includes(key)) return
  await AsyncStorage.setItem(KEY, JSON.stringify([...done, key]))
}

/**
 * One-time bridge (part 1): attribute any legacy version-only completion flags to
 * `currentAccount` — the only account that can be current before any restore-login
 * exists — then never consult the legacy key again. Idempotent; safe to call every
 * boot once the current account is known.
 */
export async function migrateLegacyCompletionOnce(currentAccount: string): Promise<void> {
  if (await readJson<boolean>(LEGACY_MIGRATED_KEY, false)) return
  const legacy = await readLegacy()
  if (legacy.length > 0) {
    const done = new Set(await readCompound())
    for (const version of legacy) done.add(compound(version, currentAccount))
    await AsyncStorage.setItem(KEY, JSON.stringify([...done]))
  }
  await AsyncStorage.setItem(LEGACY_MIGRATED_KEY, JSON.stringify(true))
}
