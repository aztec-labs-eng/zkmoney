/**
 * The fresh-address withdrawal: one sponsored burn to one pasted L1 address, which lands the funds
 * as the picked asset and a share of ETH for gas, so the address can spend without anyone funding
 * it. On the DAI, USDC and USDT routes the stablecoin withdrawal executor swaps the gas share to ETH
 * (`daiForGas`) before its route; the ETH route has no gas share. DAI with no gas share is a direct
 * withdrawal. The burn is one withdrawal under the per-withdrawal limit, gas share included.
 */
import { WalletError } from "@obsidion/core/errors"
import { nextOperationId } from "@obsidion/sdk"
import type { WithdrawalRecord } from "@obsidion/front-core/headless"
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
import { relaysExits } from "./relayExit"

/** What the confirmed quote commits to: the escrow tip, the estimate the record keeps, and the route's floor. */
export interface FreshQuote extends SwapCommit {
  floorAtomic: bigint
  /** The burn's prover tip, inside `floorAtomic`. */
  proverTip?: bigint
}

export interface FreshWithdrawalInput {
  recipient: Address
  recipientAlias?: string
  /** From, in DAI base units: what leaves before the gas share, fees inside it. */
  amountAtomic: bigint
  /** The whole burn: From, the gas share and what the gas adds to the fee. */
  burnAtomic: bigint
  /** The share the executor swaps to ETH. */
  gasAtomic: bigint
  /** What the funds land as; the gas share always lands as ETH. */
  fundsAsset: WithdrawalReceiveAsset
  quote: FreshQuote
}

/** The DAI the executor swaps to ETH for gas. The ETH route already pays ETH, so it takes none. */
export function freshDaiForGas(fundsAsset: WithdrawalReceiveAsset, gasAtomic: bigint): bigint {
  return fundsAsset === "ETH" ? 0n : gasAtomic
}

/** The burn as one operation, checked against the limit before it is screened or signed. */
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
      // The subsidy pays no release whose gas share goes to an address with code.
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
      const { swap, stablecoin } = splitLeg(leg)
      // A swap escrow's run cannot wait for a relayed release, so a burn that pays one broadcasts.
      const relayExit = swap ? undefined : relaysExits(ctx.tuple, deps)
      const burn = {
        recipient,
        recipientAlias,
        amount,
        swap,
        stablecoin,
        swapCommit: swap && quote,
        // A relayed burn offers no prover tip.
        proverTip: relayExit ? 0n : proverTip,
        relayExit,
      }
      return runSponsoredBurn(op, kit, ctx, burn, onStage)
    },
  )
  return record
}
