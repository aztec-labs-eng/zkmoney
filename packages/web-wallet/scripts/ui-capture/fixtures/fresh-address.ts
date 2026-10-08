import * as actual from "../../../src/features/withdraw/freshAddressGateway"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { WithdrawalRecord } from "@obsidion/front-core"
import type { Hex } from "viem"
import { DEMO_FPC_FUNDING_CUT } from "../../../src/dev/fakeL1Rpc"
import { getWithdrawalStore } from "../../../src/features/withdraw/withdrawGateway"
import { fixtureState, inOperation, operation } from "./control"
import { TX_HASH, SIPA } from "./data"
export * from "../../../src/features/withdraw/freshAddressGateway"

let sequence = 0

const LEG_INDEX: Record<actual.FreshLeg, 1 | 2> = { gas: 1, funds: 2 }

/**
 * One leg of the two-burn capture: a real store record (so the feed row, the group detail and the
 * bell see it) under a simulated operation, mined when the fixture's fake burn resolves. The gas
 * leg always lands ETH through a swap escrow; the funds leg swaps only for a non-DAI asset.
 */
async function captureLeg(
  input: actual.FreshWithdrawalInput,
  groupId: Hex,
  leg: actual.FreshLeg,
  onStage: (stage: actual.FreshWithdrawStage) => void,
): Promise<WithdrawalRecord> {
  const store = getWithdrawalStore()
  const index = LEG_INDEX[leg]
  const display = leg === "gas" ? input.gasDisplay : input.fundsDisplay
  const quote = input.quotes[leg]
  const rawAmount = actual.freshLegBurnAmount(display, quote.floorAtomic).toString()
  const output = leg === "gas" ? "ETH" : input.fundsAsset
  const localId = `capture-fresh-${leg}-${++sequence}`
  const operationId = `capture-fresh-op-${sequence}`
  await store.create({
    localId,
    operationId,
    recipient: input.recipient,
    amount: display,
    tokenSymbol: "DAI",
    recipientProvenance: "saved-recipient",
    phase: "submitting",
    startTime: Date.now(),
    relayerTip: WITHDRAW_RELAYER_TIP.toString(),
    fpcFundingCut: DEMO_FPC_FUNDING_CUT.toString(),
    recipientAlias: input.recipientAlias,
    groupId,
    groupLeg: leg,
    rawAmount,
    ...(output !== "DAI"
      ? {
          swapOutput: output,
          swapEscrow: SIPA,
          swapEstimatedOut: quote.amountOut.toString(),
          swapOutputDecimals: quote.decimals,
          swapRelayerTip: quote.relayerTip.toString(),
        }
      : {}),
  })
  return inOperation(
    "withdraw",
    `$${display} to ${input.recipientAlias?.trim() || "Ethereum"} (${index} of 2)`,
    async () => {
      onStage({ leg, index, stage: "building" })
      try {
        // Signing on the gas leg only: the real flow's one ceremony covers both burns.
        await operation(
          `withdraw-fresh-${leg}`,
          (stage) => onStage({ leg, index, stage }),
          leg === "gas",
        )
        return await store.markMined(localId, TX_HASH, 4212, rawAmount, WITHDRAW_RELAYER_TIP.toString())
      } catch (error) {
        await store.patch(localId, { phase: "failed", error: String(error) })
        throw error
      }
    },
    undefined,
    operationId,
  )
}

/** Both legs under one group, gas first — the same sequence the real gateway commits. */
export const submitFreshAddressWithdrawal: typeof actual.submitFreshAddressWithdrawal = async (
  deps,
  input,
  onStage,
) => {
  if (!fixtureState()) return actual.submitFreshAddressWithdrawal(deps, input, onStage)
  const verdict = await deps.screener.screen(input.recipient)
  if (!verdict.compliant) throw new Error("This address cannot receive withdrawals")
  const groupId = actual.newWithdrawalGroupId()
  const gas = await captureLeg(input, groupId, "gas", onStage)
  const funds = await captureLeg(input, groupId, "funds", onStage)
  return { groupId, gas, funds }
}
