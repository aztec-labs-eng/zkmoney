import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import type { ContractService } from "@obsidion/contracts"
import { bestEffort, WalletError, type SponsorshipRefusalCode } from "@obsidion/core/errors"
import { RAIL_REGISTERED } from "../feePaymentMethod/claimFpc/rails.js"
import { loadClaimFpcPolicyAt } from "../services/claimFpc/claimSponsor.js"

const ENTRYPOINTS: readonly string[] = ["sponsor", "subscribe"]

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

function refusalIn(error: unknown): SponsorshipRefusalCode | undefined {
  for (let cause = error, depth = 0; cause != null && depth < 5; depth++) {
    const text = cause instanceof Error ? cause.message : String(cause)
    if (/insufficient fee payer balance/i.test(text)) return "sponsorship.paused"
    if (/gas settings exceed whitelist max_fee|insufficient fee per gas/i.test(text)) {
      return "sponsorship.feesTooHigh"
    }
    if (/allowance exhausted/i.test(text)) return "sponsorship.allowanceExhausted"
    cause = cause instanceof Error ? cause.cause : undefined
  }
  return undefined
}
