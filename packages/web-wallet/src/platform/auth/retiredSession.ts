import { Fr } from "@aztec-labs/aztec.js/fields"
import { bestEffort } from "@obsidion/core/errors"
import type { ReadonlyStore } from "@obsidion/front-core"
import { SESSION_TUPLE_KEYS, sessionCacheIn, storageIdFromSecret } from "../storage/activeStorage"
import type { DeviceState } from "../storage/deviceKeys"
import { PASSKEY_IDENTITY_MAP_KEY, WEB_STORAGE_PREFIX } from "../storage/storageKeys"
import { readEntriesFromOtherDatabases } from "../storage/walletStorage"
import { openingRecordIn, type RetiredRecord } from "./WebPasskeyIdentityMap"

export type RetiredSession = {
  storageId: string
  credentialId: string
  msk: Fr
  record: RetiredRecord
}

const MAP_KEY = WEB_STORAGE_PREFIX + PASSKEY_IDENTITY_MAP_KEY

export async function findRetiredSession(
  device: ReadonlyStore<DeviceState>,
  rpId: string,
): Promise<RetiredSession | undefined> {
  if (device.get().storageId !== null) return undefined
  return bestEffort("storage.unavailable", readRetiredSession(rpId))
}

async function readRetiredSession(rpId: string): Promise<RetiredSession | undefined> {
  const sessions: RetiredSession[] = []
  for (const entries of await readEntriesFromOtherDatabases([...SESSION_TUPLE_KEYS, MAP_KEY])) {
    const cache = sessionCacheIn(entries)
    const record = cache
      ? openingRecordIn(entries.get(MAP_KEY), rpId, cache.credentialId)
      : undefined
    if (!cache || !record) continue
    let msk: Fr
    try {
      msk = Fr.fromHexString(cache.msk)
    } catch {
      continue
    }
    if ((await storageIdFromSecret(new Uint8Array(msk.toBuffer()))) !== cache.storageId) continue
    sessions.push({ storageId: cache.storageId, credentialId: cache.credentialId, msk, record })
  }
  const [first] = sessions
  const agree = sessions.every(
    (s) => s.storageId === first?.storageId && s.credentialId === first.credentialId,
  )
  return agree ? first : undefined
}
