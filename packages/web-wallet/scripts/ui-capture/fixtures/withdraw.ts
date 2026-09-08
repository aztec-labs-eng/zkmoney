import * as actual from "../../../src/features/withdraw/withdrawGateway"
import { WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { parseUnits, type Address } from "viem"
import { fixtureState, operation } from "./control"
import { TX_HASH, SIPA } from "./data"
export * from "../../../src/features/withdraw/withdrawGateway"
let sequence = 0
export async function captureWithdrawal(recipient: Address, amount: string, onStage?: (stage: "building" | "proving" | "submitting") => void, extra: Partial<WithdrawalRecord> = {}, signing = true) {
  const store = actual.getWithdrawalStore()
  const localId = `capture-withdraw-${++sequence}`
  await store.create({ localId, recipient, amount, tokenSymbol: "DAI", recipientProvenance: "saved-recipient", phase: "submitting", startTime: Date.now(), ...extra })
  onStage?.("building")
  try {
    await operation("withdraw", onStage, signing)
    return await store.markMined(localId, TX_HASH, 4212, parseUnits(amount, 18).toString(), WITHDRAW_PROCESSOR_TIP.toString())
  } catch (error) {
    await store.patch(localId, { phase: "failed", error: String(error) })
    throw error
  }
}
export const submitSponsoredWithdrawal: typeof actual.submitSponsoredWithdrawal = async (...args) => {
  if (!fixtureState()) return actual.submitSponsoredWithdrawal(...args)
  const [deps, recipient, amount, onStage, recipientAlias, receiveAsset, quote] = args
  const verdict = await deps.screener.screen(recipient)
  if (!verdict.compliant) throw new Error("This address cannot receive withdrawals")
  return captureWithdrawal(recipient, amount, onStage, {
    recipientAlias,
    ...(receiveAsset && receiveAsset !== "DAI" ? {
      swapOutput: receiveAsset, swapEscrow: SIPA,
      swapEstimatedOut: quote?.amountOut.toString(), swapOutputDecimals: quote?.decimals,
    } : {}),
  })
}
