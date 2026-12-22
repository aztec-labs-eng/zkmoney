import { openedTestSession } from "./page"
import {
  encodeRecord,
  loadRecords,
  selectSipaDeposit,
  sipaDepositId,
  type SipaDeposit,
  type SipaDepositFields,
  type SipaObservation,
} from "@obsidion/front-core"
import { openTestSession } from "./session"

export const testSipaDeposits = () => (openedTestSession() ?? openTestSession()).sipaDeposits

export async function seedSipaDeposit(fields: SipaDepositFields): Promise<void> {
  const store = testSipaDeposits()
  if (await store.adopt(fields)) return
  const { sipaAddress, ...rest } = fields
  await patchSipaDeposit(sipaAddress, rest)
}

export async function patchSipaDeposit(
  address: string,
  patch: Partial<SipaDeposit>,
): Promise<SipaDeposit | undefined> {
  return testSipaDeposits().apply(address, { type: "observed", fields: patch as SipaObservation })
}

export async function forceSipaDeposit(address: string, patch: Partial<SipaDeposit>) {
  const { db, sipaDeposits } = openedTestSession() ?? openTestSession()
  const held = await sipaDeposits.get(address)
  if (!held) throw new Error(`no deposit record at ${address}`)
  await db.write(async (w) =>
    w.put(`acct/sipaDeposits/${sipaDepositId(address)}`, encodeRecord({ ...held, ...patch })),
  )
  await loadRecords(sipaDeposits.view)
}

export const viewedSipaDeposit = (address: string) =>
  selectSipaDeposit(testSipaDeposits().view.get(), address) ?? null

export async function holdAtSipa(sipa: string, amount: bigint): Promise<void> {
  const seen = { observedFrom: "1", heldBalance: amount.toString() }
  if (await testSipaDeposits().get(sipa)) {
    await patchSipaDeposit(sipa, seen)
    return
  }
  await seedSipaDeposit({
    sipaAddress: sipa as SipaDeposit["sipaAddress"],
    phase: "resolved",
    networkId: "0xnet",
    amountAtomic: "0",
    startTime: Date.now(),
    ...seen,
  } as never)
}
