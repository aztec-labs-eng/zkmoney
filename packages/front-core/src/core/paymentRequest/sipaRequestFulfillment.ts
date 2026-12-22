import { depositAmounts } from "../services/deposits/depositAmounts.js"
import type { SipaDeposit } from "../../engine/deposits/sipaDeposits"
import type { StoredRequest } from "../../engine/messaging/requests.js"

type SipaFulfillmentRecord = Pick<
  SipaDeposit,
  "phase" | "sipaAddress" | "amountAtomic" | "netAmount" | "fee" | "sweepTxHash"
>

type SipaFulfillmentRequest = Pick<StoredRequest, "direction" | "sipaAddress" | "amountAtomic">

export function sipaDepositFulfillsRequest(
  record: SipaFulfillmentRecord,
  request: SipaFulfillmentRequest,
): boolean {
  if (record.phase !== "claimed") return false
  if (request.direction !== "outgoing") return false
  if (!request.sipaAddress) return false
  if (record.sipaAddress.toLowerCase() !== request.sipaAddress.toLowerCase()) return false
  const requested = BigInt(request.amountAtomic)
  if (requested === 0n) return true
  return depositAmounts(record).netAtomic >= requested
}
