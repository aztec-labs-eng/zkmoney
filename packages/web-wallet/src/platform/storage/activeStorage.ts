import { bestEffortSync } from "@obsidion/core/errors"
import { createTurn, type Database, type Turn } from "@obsidion/front-core"
import { DEVICE_KEYS, writeDeviceKeys, type DeviceState } from "./deviceKeys"
import { removeOldWalletKeys } from "./storageMigrations/oldLocalStorage"
import { removeFromOtherDatabases, walletStoreIsPersistent } from "./walletStorage"

const ID_KEY = DEVICE_KEYS.storageId
const CREDENTIAL_KEY = DEVICE_KEYS.credentialId
const MSK_KEY = DEVICE_KEYS.msk
const DOMAIN = new TextEncoder().encode("zk.money/storage-id")

export const SESSION_TUPLE_KEYS: readonly string[] = [ID_KEY, CREDENTIAL_KEY, MSK_KEY]

export type SessionLock = Turn

export function sessionLock(): SessionLock {
  return createTurn()
}

export type SessionTuple = Record<"storageId" | "credentialId" | "msk", string | null>

export const NO_SESSION: SessionTuple = { storageId: null, credentialId: null, msk: null }

export const tupleOf = ({ storageId, credentialId, msk }: DeviceState): SessionTuple => ({
  storageId,
  credentialId,
  msk,
})

export function writeSessionTuple(db: Database, tuple: SessionTuple): Promise<void> {
  return writeDeviceKeys(db, tuple)
}

export async function clearSessionEverywhere(): Promise<void> {
  if (!walletStoreIsPersistent()) return
  await removeFromOtherDatabases(SESSION_TUPLE_KEYS)
  removeOldWalletKeys(SESSION_TUPLE_KEYS)
}

export async function storageIdFromSecret(msk: Uint8Array): Promise<string> {
  const preimage = new Uint8Array([...DOMAIN, ...msk])
  const digest = await crypto.subtle.digest("SHA-256", preimage)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
}

export type CachedMsk = { v: 1; storageId: string; credentialId: string; msk: string }

const isHex32 = (value: unknown): value is string =>
  typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value)

export const cachedMsk = (device: DeviceState): CachedMsk | null => parseCachedMsk(device.msk)

function parseCachedMsk(raw: string | null): CachedMsk | null {
  if (!raw) return null
  const parsed = bestEffortSync("unknown", () => JSON.parse(raw) as Partial<CachedMsk> | null, null)
  if (
    parsed?.v === 1 &&
    typeof parsed.storageId === "string" &&
    typeof parsed.credentialId === "string" &&
    isHex32(parsed.msk)
  ) {
    return {
      v: 1,
      storageId: parsed.storageId,
      credentialId: parsed.credentialId,
      msk: parsed.msk,
    }
  }
  return null
}

export function sessionCacheIn(entries: ReadonlyMap<string, string>): CachedMsk | null {
  const cache = parseCachedMsk(entries.get(MSK_KEY) ?? null)
  const bound =
    cache?.storageId === entries.get(ID_KEY) && cache?.credentialId === entries.get(CREDENTIAL_KEY)
  return bound ? cache : null
}

export function clearCachedMsk(db: Database): Promise<void> {
  return writeDeviceKeys(db, { msk: null })
}
