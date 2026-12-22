import { WalletError } from "@obsidion/core/errors"
import { nextOperationId } from "@obsidion/sdk"
import type { WithdrawalProvenance, WithdrawalRecord } from "@obsidion/front-core/headless"
import type { Address } from "viem"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { assertWithinWithdrawalLimit } from "../../limits/withdrawalLimit"
import { runOperation } from "../../operations/operations"
import { flowCancelled } from "../../operations/flowCancelled"
import { usdBalance } from "../../format"
import type { WithdrawalReceiveAsset } from "../../withdraw/withdrawAssets"
import {
  burnContext,
  sessionSwapRecoverer,
  planPayoutLeg,
  splitLeg,
  runSponsoredBurn,
  type SwapCommit,
  type WithdrawDeps,
  type WithdrawStage,
} from "./withdrawGateway"
import { accountKitOf } from "@obsidion/front-core/headless"

export interface FreshQuote extends SwapCommit {
  floorAtomic: bigint
  proverTip?: bigint
}

export interface FreshWithdrawalInput {
  recipient: Address
  recipientAlias?: string
  recipientProvenance?: WithdrawalProvenance
  amountAtomic: bigint
  burnAtomic: bigint
  gasAtomic: bigint
  fundsAsset: WithdrawalReceiveAsset
  quote: FreshQuote
}

export function freshDaiForGas(fundsAsset: WithdrawalReceiveAsset, gasAtomic: bigint): bigint {
  return fundsAsset === "ETH" ? 0n : gasAtomic
}

export async function submitFreshAddressWithdrawal(
  deps: WithdrawDeps,
  input: FreshWithdrawalInput,
  onStage: (stage: WithdrawStage) => void,
): Promise<WithdrawalRecord> {
  const { recipient, recipientAlias, fundsAsset, quote } = input
  const kit = { ...deps, ...(await accountKitOf(deps.session)) }
  const amount = input.burnAtomic
  const daiForGas = freshDaiForGas(fundsAsset, input.gasAtomic)
  const funds = usdBalance(formatUnits(input.amountAtomic, DEFAULT_DECIMALS))
  const summary = `${funds} to ${recipientAlias?.trim() || "Ethereum"}`
  const operation = { operationId: nextOperationId("withdraw"), flow: "withdraw" as const, summary }
  const { record } = await runOperation(
    deps.session,
    flowCancelled(deps.session.page.platform),
    operation,
    async (op) => {
      onStage("building")
      assertWithinWithdrawalLimit(amount, await deps.session.page.chain.currentTxAmountCap.read())
      if (daiForGas > 0n) {
        const code = await deps.session.page.chain.l1Client().getCode({ address: recipient })
        if (code && code !== "0x") throw new WalletError("withdraw.gasShareToContract", recipient)
      }
      const ctx = await burnContext(kit, recipient)
      const { proverTip = 0n } = quote
      const recoverer = await sessionSwapRecoverer(deps.session, ctx.tuple)
      const leg = await planPayoutLeg(
        deps.session.page.chain,
        async () => recoverer,
        fundsAsset,
        recipient,
        amount,
        quote,
        ctx.tuple,
        proverTip,
        daiForGas,
      )
      const burn = {
        recipient,
        recipientAlias,
        recipientProvenance: input.recipientProvenance,
        amount,
        ...splitLeg(leg),
        proverTip,
      }
      return runSponsoredBurn(op, kit, ctx, burn, onStage)
    },
  )
  return record
}
