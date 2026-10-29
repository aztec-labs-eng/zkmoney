import {
  encodeRecord,
  loadRecords,
  selectSipaDeposit,
  sipaDepositId,
  type SipaDeposit,
  type SipaDepositFields,
  type SipaObservation,
} from "@obsidion/front-core"
import { openedSession } from "../../src/platform/session"
import { openTestSession } from "./session"

/** The open session's deposit store; opens the namespace's session when none is. */
export const testSipaDeposits = () => (openedSession.get() ?? openTestSession()).sipaDeposits

/** Saves `fields` as the record at its address, or lays them over the record already there. */
export async function seedSipaDeposit(fields: SipaDepositFields): Promise<void> {
  const store = testSipaDeposits()
  if (await store.adopt(fields)) return
  const { sipaAddress, ...rest } = fields
  await patchSipaDeposit(sipaAddress, rest)
}

/** Lays `patch` over the record at `address`, as a pass that read it would. */
export async function patchSipaDeposit(
  address: string,
  patch: Partial<SipaDeposit>,
): Promise<SipaDeposit | undefined> {
  const store = testSipaDeposits()
  const epoch = (await store.get(address))?.reorgEpoch ?? 0
  return store.apply(address, { type: "observed", epoch, fields: patch as SipaObservation })
}

/**
 * Writes the record at `address` as `patch` laid over it, past every fence the transition keeps:
 * a fixture's state, not an event a writer sends. Resolves once the session's view holds it.
 */
export async function forceSipaDeposit(address: string, patch: Partial<SipaDeposit>) {
  const { db, sipaDeposits } = openedSession.get() ?? openTestSession()
  const held = await sipaDeposits.get(address)
  if (!held) throw new Error(`no deposit record at ${address}`)
  await db.write(async (w) =>
    w.put(`acct/sipaDeposits/${sipaDepositId(address)}`, encodeRecord({ ...held, ...patch })),
  )
  await loadRecords(sipaDeposits.view)
}

/** The session's loaded record at `address`, read as the views read it. */
export const viewedSipaDeposit = (address: string) =>
  selectSipaDeposit(testSipaDeposits().view.get(), address) ?? null
