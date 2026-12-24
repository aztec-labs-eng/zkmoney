/** The registrations Store over a backend an older build may have filled. */
import type { Address } from "viem"
import { PENDING_REGISTRATION_STORAGE_KEY } from "../../../src/storageMigrations/registrations"
import { openDatabase } from "../../../src/engine/store/database"
import type { MemoryBackend } from "../../../src/engine/store/memoryBackend"
import { loadRecords } from "../../../src/engine/store/persistentStore"
import type { PendingRegistrationRecord } from "../../../src/engine/registration/registrationRecord"
import { createRegistrations } from "../../../src/engine/registration/registrations"
import { createSipaDeposits } from "../../../src/engine/deposits/sipaDeposits"

export const NS = "obsidion.ns."
export const ACCOUNT = "0x00000000000000000000000000000000000000C3"
export const OPEN = "0x00000000000000000000000000000000000000A1" as Address

export const legacyRecord = (
  over: Partial<PendingRegistrationRecord> = {},
): PendingRegistrationRecord => ({
  account: ACCOUNT,
  tag: "alice",
  nameHash: `0x${"11".repeat(32)}`,
  l2Address: `0x${"22".repeat(32)}`,
  l1ChainId: 1,
  sipaAddress: OPEN,
  fee: "10",
  beneficiary: "0x00000000000000000000000000000000000000d4",
  depositToken: "0x00000000000000000000000000000000000000e5",
  broadcast: false,
  phase: "awaiting_deposit",
  retries: 0,
  startTime: 100,
  ...over,
})

/** A blob older builds kept, keyed by lowercase account, and the device-wide side keys. */
export function seed(
  backend: MemoryBackend,
  records: readonly PendingRegistrationRecord[],
  side: Record<string, unknown> = {},
) {
  backend.entries.set(
    NS + PENDING_REGISTRATION_STORAGE_KEY,
    JSON.stringify(Object.fromEntries(records.map((r) => [r.account.toLowerCase(), r]))),
  )
  for (const [key, value] of Object.entries(side))
    backend.entries.set(
      `webwallet.registration.${key}`,
      typeof value === "string" ? value : JSON.stringify(value),
    )
}

export function open(backend: MemoryBackend, account = true) {
  const page = openDatabase(backend)
  const db = page.scoped(NS)
  const deposits = createSipaDeposits({ db, account, now: () => Date.now() })
  const store = createRegistrations({ db, legacy: page, deposits, account, now: () => Date.now() })
  const byAddress = async (address: string) =>
    (await loadRecords(store.view)).find(
      (r) => r.sipaAddress.toLowerCase() === address.toLowerCase(),
    )
  return { db, deposits, store, byAddress }
}

export const owed = async (deposits: ReturnType<typeof open>["deposits"], address: string) =>
  (await deposits.get(address))?.broadcast
