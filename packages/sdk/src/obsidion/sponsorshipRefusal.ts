import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import type { ContractService } from "@obsidion/contracts"
import { bestEffort, WalletError, type SponsorshipRefusalCode } from "@obsidion/core/errors"
import { RAIL_REGISTERED } from "../feePaymentMethod/claimFpc/rails.js"
import { loadClaimFpcPolicyAt } from "../services/claimFpc/claimSponsor.js"

/** The ClaimFPC functions a sponsored batch enters through. */
const ENTRYPOINTS: readonly string[] = ["sponsor", "subscribe"]

/**
 * `error` as the code of the ClaimFPC's refusal to sponsor `payload`: the FPC was out of fee juice,
 * network fees were above the price it sponsors at, or the account's registered allowance had no
 * use left. All are refused before the transaction lands, so nothing was sent. Undefined for a batch
 * the ClaimFPC does not pay for, and for any other failure.
 *
 * The rail is the one the batch went out on, the `rail_id` its `sponsor` or `subscribe` call passes
 * first. The voucher and registration-broadcast rails refuse with the same "allowance exhausted",
 * but their one-use allowance is not the account's and never renews, so those failures keep their
 * flow's own report. `contracts` publishes which rail is the registered one; without it, none is.
 */
export async function sponsorshipRefusal(
  payload: ExecutionPayload,
  error: unknown,
  contracts: ContractService | undefined,
): Promise<WalletError | undefined> {
  const fpcAddress = payload.feePayer
  if (!fpcAddress) return undefined
  const entrypoint = payload.calls.find(
    (call) => call.to.equals(fpcAddress) && ENTRYPOINTS.includes(call.name),
  )
  const code = entrypoint && refusalIn(error)
  if (!code) return undefined
  if (code === "sponsorship.allowanceExhausted") {
    const registered =
      contracts &&
      (await bestEffort(
        "unknown",
        loadClaimFpcPolicyAt(contracts, RAIL_REGISTERED, fpcAddress.toString()),
      ))
    if (registered?.rail.railId !== Number(entrypoint.args[0]!.toBigInt())) return undefined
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
    // `_assert_fee_within_max` in claim_fpc/src/main.nr refuses a batch that declares more than the
    // FPC sponsors at. The node refuses one whose max fees, the FPC's, are under the block's.
    if (/gas settings exceed whitelist max_fee|insufficient fee per gas/i.test(text)) {
      return "sponsorship.feesTooHigh"
    }
    if (/allowance exhausted/i.test(text)) return "sponsorship.allowanceExhausted"
    cause = cause instanceof Error ? cause.cause : undefined
  }
  return undefined
}
