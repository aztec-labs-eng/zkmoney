import { TokenActionEnum } from "@obsidion/core/constants"
import type { TokenTransaction, Transaction } from "../../types/transactions"
import type { Operations } from "../operations/operations"
import type { OperationRecord } from "../operations/operationTransition"
import { task, type Task } from "../runtime/runtime"
import type { Database } from "../store/database"
import { loadRecords } from "../store/persistentStore"
import type { Transfers } from "../transfers/transfers"
import type { Contacts } from "./contacts"

export const SENT_RECIPIENT_APPROVALS_KEY = "acct/sentRecipientApprovals/v1"

const isHexAddress = (value: string | undefined): value is string =>
  !!value && /^0x[0-9a-f]+$/i.test(value)

/** Deduplicated L2 addresses that completed outgoing sends in saved history paid. */
export function sentRecipientAddresses(
  transfers: readonly Transaction[],
  operations: readonly OperationRecord[],
): string[] {
  const seen = new Set<string>()
  for (const row of transfers) {
    if (row.action !== TokenActionEnum.SEND || row.status !== "success") continue
    const tx = row as TokenTransaction
    const addr = isHexAddress(tx.recipientL2Address)
      ? tx.recipientL2Address
      : isHexAddress(tx.to)
      ? tx.to
      : undefined
    if (addr) seen.add(addr.toLowerCase())
  }
  for (const op of operations) {
    if (op.kind !== "send" || op.state !== "settled") continue
    if (isHexAddress(op.payload.to)) seen.add(op.payload.to.toLowerCase())
  }
  return [...seen]
}

export interface SentRecipientApprovalDeps {
  db: Database
  contacts: Pick<Contacts, "ready" | "approveAutoAddedMany">
  transfers: Pick<Transfers, "all">
  operations: Pick<Operations, "view">
}

/**
 * One-time reconciliation for sends saved on earlier builds: approves any `autoAdded` contact whose
 * L2 address appears in saved outgoing sends, committing the contact updates and done marker in one
 * write. Never creates contacts, so deleted ones stay deleted. A failed write retries with backoff.
 */
export function sentRecipientApprovals(deps: SentRecipientApprovalDeps): Task {
  return task("sentRecipientApprovals", {
    needs: {},
    every: "once",
    backoff: { baseMs: 1_000, maxMs: 60_000 },
    run: async () => {
      if ((await deps.db.get(SENT_RECIPIENT_APPROVALS_KEY)) !== undefined) return
      const [, savedTransfers, savedOps] = await Promise.all([
        deps.contacts.ready,
        deps.transfers.all(),
        loadRecords(deps.operations.view),
      ])
      const addresses = sentRecipientAddresses(savedTransfers, savedOps)
      await deps.db.write(async (w) => {
        if ((await w.get(SENT_RECIPIENT_APPROVALS_KEY)) !== undefined) return
        if (addresses.length > 0) await deps.contacts.approveAutoAddedMany(addresses, w)
        w.put(SENT_RECIPIENT_APPROVALS_KEY, "1")
      })
    },
  })
}
