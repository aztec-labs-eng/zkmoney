import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import type { ContractService } from "@obsidion/contracts"
import { bestEffort, WalletError, type SponsorshipRefusalCode } from "@obsidion/core/errors"
import { RAIL_REGISTERED } from "../feePaymentMethod/claimFpc/rails.js"
import { loadClaimFpcPolicy } from "../services/claimFpc/claimSponsor.js"
import { sponsorEntrypoint } from "./sponsoredBatch.js"

/**
 * `error` as the code of the ClaimFPC's refusal to sponsor `payload`: the FPC was out of fee juice
 * or of relay balance, the batch costs more than the rail's whole allowance or the node's fees rose
 * above what the batch declared, or the account's registered allowance could not pay. All are
 * refused before the transaction lands, so nothing was sent. Undefined for a batch the ClaimFPC
 * does not pay for, and for any other failure.
 *
 * The rail is the one the batch went out on, the `rail_id` its `sponsor` or `subscribe` call passes
 * first. The other rails refuse with the same "allowance exhausted", but their allowance is not the
 * account's daily one, so those failures keep their flow's own report. `contracts` publishes which
 * rail is the registered one; without it, none is.
 */
export async function sponsorshipRefusal(
  payload: ExecutionPayload,
  error: unknown,
  contracts: ContractService | undefined,
): Promise<WalletError | undefined> {
  const entrypoint = sponsorEntrypoint(payload)
  const code = entrypoint && refusalIn(error)
  if (!code) return undefined
  if (code === "sponsorship.allowanceExhausted") {
    const registered =
      contracts && (await bestEffort("unknown", loadClaimFpcPolicy(contracts, RAIL_REGISTERED)))
    if (
      !registered?.fpcAddress?.equals(payload.feePayer!) ||
      registered.rail.railId !== Number(entrypoint.args[0]!.toBigInt())
    ) {
      return undefined
    }
  }
  return new WalletError(code, error instanceof Error ? error.message : String(error), {
    cause: error,
  })
}

/** The refusal `error` or one of its causes words, whatever rail it came from. */
function refusalIn(error: unknown): SponsorshipRefusalCode | undefined {
  for (let cause = error, depth = 0; cause != null && depth < 5; depth++) {
    const text = cause instanceof Error ? cause.message : String(cause)
    if (/insufficient fee payer balance/i.test(text)) return "sponsorship.paused"
    // The relay ledger's debit, in `_request_relay`, underflows while the FPC's relay balance is
    // below the request's max cost.
    if (/balance\.read\(\) - max_cost/.test(text)) return "sponsorship.paused"
    // `spend` in claim_fpc/src/allowance.nr refuses a batch that costs more than the rail's whole
    // allowance. The node refuses one whose max fees are under the block's.
    if (/cost above the allowance|insufficient fee per gas/i.test(text)) {
      return "sponsorship.feesTooHigh"
    }
    if (/allowance exhausted/i.test(text)) return "sponsorship.allowanceExhausted"
    cause = cause instanceof Error ? cause.cause : undefined
  }
  return undefined
}
