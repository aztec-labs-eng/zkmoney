import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { bestEffort } from "@obsidion/core/errors"
import {
  depositAmounts,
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
  /** Who paid; an Ethereum payment names nobody. */
  payer?: string
  /** The payer is a full contact. */
  added?: boolean
  /** The paid code held an address, so the next one holds a new one. */
  hadAddress: boolean
}

/** A payment as saved: `added` is read from the payer's contact as it changes. */
export type PaidCode = Omit<CodePayment, "added"> & { payerId?: string }

/** The payment as Receive shows it: `added` is read from the payer's contact as it is now. */
export function shownPayment(
  paid: PaidCode | undefined,
  contacts: readonly ContactRow[],
): CodePayment | undefined {
  if (!paid) return undefined
  const { payerId, ...shown } = paid
  return { ...shown, added: payerAddedToContacts(contacts.find((c) => c.id === payerId)) }
}

/** What a deposit paid, at its token's decimals: a swept one its whole sweep's credit, else what it holds. */
const depositMoney = (record: SipaDeposit): Money => ({
  atomic:
    record.netAmount != null && record.tokenDecimals !== undefined
      ? depositAmounts(record, record.tokenDecimals).netAtomic
      : BigInt(record.amountAtomic),
  decimals: record.tokenDecimals ?? DEFAULT_DECIMALS,
})

/** A funded rail record for the code's address pays the code on Ethereum. */
export function ethereumPayment(
  code: ReceiveCode | undefined,
  record: SipaDeposit | undefined,
): Omit<PaidCode, "hadAddress"> | undefined {
  if (!code?.address || !record || isUnfundedSipaDeposit(record)) return undefined
  return { via: "ethereum", amount: depositMoney(record) }
}

/**
 * Calls `onPaid` once, when the code's request reads paid: by a receive carrying its id, else by a
 * deposit to its address. A failed read leaves it to the next update. Returns the stop.
 */
export function watchRequestPayment(
  code: ReceiveCode,
  deps: {
    session: Pick<Session, "transfers" | "sipaDeposits"> & { requests: Requests }
    contacts: () => readonly ContactRow[]
    onPaid: (found: Omit<PaidCode, "hadAddress">) => void
  },
): () => void {
  const { requests, transfers, sipaDeposits } = deps.session
  /** What a claimed deposit to the code's address credited; the request's own amount without one. */
  const sweptAmount = async (requested: Money) => {
    if (!code.address) return requested
    const record = await sipaDeposits.get(code.address)
    const credited = record && depositMoney(record)
    return credited && credited.atomic > 0n ? credited : requested
  }
  let done = false
  // One read at a time; a failed one lets the next update try again.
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
