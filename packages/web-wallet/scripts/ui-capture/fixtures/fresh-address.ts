import * as actual from "../../../src/features/withdraw/freshAddressGateway"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { formatUnits, parseUnits } from "viem"
import { DEMO_FPC_FUNDING_CUT } from "../../../src/dev/fakeL1Rpc"
import { currentDeployment, getWithdrawalStore } from "../../../src/features/withdraw/withdrawGateway"
import { fixtureState, inOperation, operation } from "./control"
import { TX_HASH, SIPA } from "./data"
export * from "../../../src/features/withdraw/freshAddressGateway"

let sequence = 0

/**
 * The fresh-address capture: a real store record (so the feed row, the detail sheet and the bell
 * see it) under a simulated operation, mined when the fixture's fake burn resolves. The real flow
 * is one sponsored burn through one swap escrow — the escrow lands the funds as `fundsAsset` and
 * the gas share as ETH — so the record carries the same fields `runSponsoredBurn` seeds.
 */
export const submitFreshAddressWithdrawal: typeof actual.submitFreshAddressWithdrawal = async (
  deps,
  input,
  onStage,
) => {
  if (!fixtureState()) return actual.submitFreshAddressWithdrawal(deps, input, onStage)
  // Fail closed like burnContext: re-screen at the commit point, before any record exists.
  const verdict = await deps.screener.screen(input.recipient)
  if (!verdict.compliant) throw new Error("This address cannot receive withdrawals")
  const { quote } = input
  const amount = actual.freshBurnAmount(input.fundsDisplay, input.gasDisplay, quote.floorAtomic)
  const rawAmount = amount.toString()
  const daiForGas = actual.freshDaiForGas(
    input.fundsAsset,
    parseUnits(input.gasDisplay, DEFAULT_DECIMALS),
  )
  const store = getWithdrawalStore()
  const localId = `capture-fresh-${++sequence}`
  await store.create({
    localId,
    recipient: input.recipient,
    amount: formatUnits(amount, DEFAULT_DECIMALS),
    tokenSymbol: "DAI",
    recipientProvenance: "saved-recipient",
    recipientAlias: input.recipientAlias?.trim() || undefined,
    phase: "submitting",
    startTime: Date.now(),
    relayerTip: WITHDRAW_RELAYER_TIP.toString(),
    fpcFundingCut: DEMO_FPC_FUNDING_CUT.toString(),
    rawAmount,
    ...(quote.proverTip ? { proverTip: quote.proverTip.toString() } : {}),
    deployment: await currentDeployment().catch(() => undefined),
    swapOutput: input.fundsAsset,
    swapEscrow: SIPA,
    swapEscrowFactory: SIPA,
    swapEscrowLayout: "v2",
    swapNonce: `0x${"9".repeat(64)}`,
    swapRecoveryCommitment: `0x${"8".repeat(64)}`,
    swapEstimatedOut: quote.amountOut.toString(),
    swapOutputDecimals: quote.decimals,
    swapRelayerTip: quote.relayerTip.toString(),
    ...(quote.gasOut ? { swapEstimatedGasOut: quote.gasOut.toString() } : {}),
    ...(daiForGas > 0n ? { swapDaiForGas: daiForGas.toString() } : {}),
  })
  onStage("building")
  return inOperation(
    "withdraw",
    `$${input.fundsDisplay} to ${input.recipientAlias?.trim() || "Ethereum"}`,
    async () => {
      try {
        // One passkey ceremony covers the single burn.
        await operation("withdraw-fresh", onStage, true)
        return await store.markMined(localId, TX_HASH, 4212, rawAmount, WITHDRAW_RELAYER_TIP.toString())
      } catch (error) {
        await store.patch(localId, { phase: "failed", error: String(error) })
        throw error
      }
    },
  )
}
