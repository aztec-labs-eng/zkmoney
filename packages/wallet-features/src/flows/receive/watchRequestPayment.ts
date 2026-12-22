import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { bestEffort } from "@obsidion/core/errors"
import {
  isUnfundedSipaDeposit,
  requestMoney,
  loadRecords,
  payerAddedToContacts,
  receivesForRequest,
  payerForPaidLink,
  type ContactRow,
  type Money,
  type ReceiveCode,
  type Requests,
  type Session,
  type SipaDeposit,
} from "@obsidion/front-core/headless"

export interface CodePayment {
  amount: Money
  via: "private" | "ethereum"
  payer?: string
  added?: boolean
  hadAddress: boolean
}

export type PaidCode = Omit<CodePayment, "added"> & { payerId?: string }

export function shownPayment(
  paid: PaidCode | undefined,
  contacts: readonly ContactRow[],
): CodePayment | undefined {
  if (!paid) return undefined
  const { payerId, ...shown } = paid
  return { ...shown, added: payerAddedToContacts(contacts.find((c) => c.id === payerId)) }
}

const depositMoney = (record: SipaDeposit): Money => ({
  atomic: BigInt(record.amountAtomic),
  decimals: record.tokenDecimals ?? DEFAULT_DECIMALS,
})

export function ethereumPayment(
  code: ReceiveCode | undefined,
  record: SipaDeposit | undefined,
): Omit<PaidCode, "hadAddress"> | undefined {
  if (!code?.address || !record || isUnfundedSipaDeposit(record)) return undefined
  return { via: "ethereum", amount: depositMoney(record) }
}

export function watchRequestPayment(
  code: ReceiveCode,
  deps: {
    session: Pick<Session, "transfers" | "sipaDeposits"> & { requests: Requests }
    contacts: () => readonly ContactRow[]
    onPaid: (found: Omit<PaidCode, "hadAddress">) => void
  },
): () => void {
  const { requests, transfers, sipaDeposits } = deps.session
  const sweptAmount = async (requested: Money) => {
    if (!code.address) return requested
    const record = await sipaDeposits.get(code.address)
    const credited = record && depositMoney(record)
    return credited && credited.atomic > 0n ? credited : requested
  }
  let done = false
  let reading = false
  const check = async () => {
    const row = requests.view.get().find((r) => r.id === code.requestId)
    if (done || reading || row?.status !== "fulfilled") return
    reading = true
    try {
      const hash = row.fulfillmentTxHash?.toLowerCase()
      const paying = await loadRecords(transfers.where("request", code.requestId.toLowerCase()))
      const receives = receivesForRequest(paying, code.requestId)
      const tx = receives.find((r) => r.txHash?.toLowerCase() === hash)
      if (!tx) {
        const amount = await sweptAmount(requestMoney(row))
        if (done) return
        done = true
        return deps.onPaid({ via: "ethereum", amount })
      }
      if (done) return
      done = true
      const payer = payerForPaidLink(row, receives, deps.contacts())
      deps.onPaid({
        via: "private",
        amount: { atomic: tx.amountAtomic, decimals: tx.token.decimals },
        payer: payer?.displayName,
        payerId: payer?.contact?.id,
      })
    } finally {
      reading = false
    }
  }
  const onChange = () => void bestEffort("storage.unavailable", check())
  onChange()
  const unsubscribe = requests.view.subscribe(onChange)
  return () => {
    done = true
    unsubscribe()
  }
}
