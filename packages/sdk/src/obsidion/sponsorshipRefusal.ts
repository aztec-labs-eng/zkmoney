import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import type { ContractService } from "@obsidion/contracts"
import { bestEffort, WalletError, type SponsorshipRefusalCode } from "@obsidion/core/errors"
import { RAIL_MIGRATION, RAIL_REGISTERED } from "../feePaymentMethod/claimFpc/rails.js"
import { loadClaimFpcRail } from "../services/claimFpc/claimSponsor.js"
import { sponsorEntrypoint, SponsorShortfallError } from "./sponsoredBatch.js"

/** The rails whose flows wait for a spent allowance: the account's daily one and the upgrade's. */
const WAITED_RAILS = [RAIL_REGISTERED, RAIL_MIGRATION]

/**
 * `error` as the code of the ClaimFPC's refusal to sponsor `payload`: the FPC was out of fee juice
 * or of the relay balance its rail may use, the batch costs more than the rail lets one cost or the
 * node's fees rose above what the batch declared, or the allowance could not pay. All are refused before the
 * transaction lands, so nothing was sent. Undefined for a batch the ClaimFPC does not pay for, and
 * for any other failure.
 *
 * The rail is the one the batch went out on, the `rail_id` its `sponsor` or `subscribe` call passes
 * first. Only a rail of `WAITED_RAILS` has the code for a spent allowance: on any other, that
 * failure keeps its flow's own report. `contracts` publishes which rail is which; without it, none
 * is known.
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
    const railId = Number(entrypoint.args[0]!.toBigInt())
    if (!contracts || !(await ridesWaitedRail(contracts, payload.feePayer!, railId))) {
      return undefined
    }
  }
  return new WalletError(code, error instanceof Error ? error.message : String(error), {
    cause: error,
  })
}

/** Whether rail `railId` of the FPC at `fpcAddress` is one of `WAITED_RAILS`. */
async function ridesWaitedRail(
  contracts: ContractService,
  fpcAddress: AztecAddress,
  railId: number,
): Promise<boolean> {
  for (const name of WAITED_RAILS) {
    const waited = await bestEffort("unknown", loadClaimFpcRail(contracts, name))
    if (waited?.fpcAddress?.equals(fpcAddress) && waited.rail.railId === railId) return true
  }
  return false
}

/** The refusal `error` or one of its causes carries or words, whatever rail it came from. */
function refusalIn(error: unknown): SponsorshipRefusalCode | undefined {
  for (let cause = error, depth = 0; cause != null && depth < 5; depth++) {
    if (cause instanceof SponsorShortfallError) return cause.refusal
    const text = cause instanceof Error ? cause.message : String(cause)
    if (/insufficient fee payer balance/i.test(text)) return "sponsorship.paused"
    // The relay ledger's debit, in `_request_relay`, underflows while the FPC's relay balance is
    // below the request's max cost. `_assert_relay_balance` in claim_fpc/src/main.nr refuses a
    // request that takes the balance below what its rail must leave.
    if (/balance\.read\(\) - max_cost|relay balance reserved/.test(text)) {
      return "sponsorship.paused"
    }
    // `spend` in claim_fpc/src/allowance.nr refuses a batch that costs more than the rail's whole
    // allowance, and `_pay` in main.nr one whose L2 fee is above the rail's cap. The node refuses
    // one whose max fees are under the block's.
    if (/cost above the allowance|L2 fee above the cap|insufficient fee per gas/i.test(text)) {
      return "sponsorship.feesTooHigh"
    }
    if (/allowance exhausted/i.test(text)) return "sponsorship.allowanceExhausted"
    cause = cause instanceof Error ? cause.cause : undefined
  }
  return undefined
}
