import { Fr } from "@aztec-labs/aztec.js/fields"
import type { ConfigBridgeChain } from "@obsidion/config-client"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { deriveSwapEscrowRecoverySalt, type WithdrawalRecord } from "@obsidion/front-core"
import {
  acrossBridgeRoute,
  buildAcrossBridgeOut,
  nextOperationId,
  quoteAcrossBridgeOnWithdraw,
  registerBroadcaster,
  type BridgeOutQuote,
  type BridgeOutToken,
  type WithdrawalOptions,
} from "@obsidion/sdk"
import { parseUnits, type Address, type Hex } from "viem"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { usdBalance } from "../../ui/format"
import { profileBridge } from "../deposit/bridgeChains"
import { assertWithinWithdrawalLimit } from "../limits/withdrawalLimit"
import { runOperation } from "../operations/operations"
import { currentTxAmountCap } from "../token/oxideToken"
import {
  burnContext,
  ownSwapRecoverer,
  runSponsoredBurn,
  type SwapRecoverer,
  type WithdrawDeps,
  type WithdrawStage,
} from "./withdrawGateway"
import { withdrawalExecutor } from "./withdrawalFee"

/** A chain a withdrawal can land on, and the tokens Across delivers there. */
export interface BridgeOutChain {
  chain: ConfigBridgeChain
  tokens: { symbol: BridgeOutToken; address: Address }[]
}

/** Oxide's Across escrow factory: the pinned manifest's, else the profile's. */
export function acrossEscrowFactory(
  tuple: Pick<OxideEnvTuple, "acrossBridgeEscrowFactory">,
): Address | undefined {
  const bridge = profileBridge()
  if (bridge?.provider !== "across") return undefined
  return (tuple.acrossBridgeEscrowFactory ?? bridge.escrowFactory) as Address | undefined
}

const requireAcrossEscrowFactory = (tuple: OxideEnvTuple): Address => {
  const factory = acrossEscrowFactory(tuple)
  if (!factory) throw new Error("No Across escrow factory for this deployment")
  return factory
}

/**
 * The profile's destinations Across can serve from oxide's escrow: none without an escrow factory,
 * and only the tokens oxide's route table delivers to that chain.
 */
export function bridgeOutChains(
  tuple: Pick<OxideEnvTuple, "acrossBridgeEscrowFactory">,
): BridgeOutChain[] {
  const bridge = profileBridge()
  if (!bridge || bridge.provider !== "across" || !acrossEscrowFactory(tuple)) return []
  return bridge.chains
    .map((chain) => ({
      chain,
      tokens: chain.out
        .filter((token) => acrossBridgeRoute(token.symbol, chain.chainId))
        .map((token) => ({ symbol: token.symbol, address: token.address as Address })),
    }))
    .filter((route) => route.tokens.length > 0)
}

const acrossApiUrl = () => {
  const bridge = profileBridge()
  return bridge?.provider === "across" ? bridge.apiUrl : undefined
}

/** Any address will do: the simulation only prices the relayer's run. */
const QUOTE_SENDER = `0x${"5e".repeat(20)}` as Address

/** What a bridge-out of `amount` DAI costs and lands, priced on L1 and with Across. */
export async function quoteBridgeOut(args: {
  chainId: number
  token: BridgeOutToken
  amount: bigint
  /** Paid to the first prover, out of the burn. */
  proverTip?: bigint
}): Promise<BridgeOutQuote & { withdrawalFee: bigint; proverTip: bigint }> {
  const proverTip = args.proverTip ?? 0n
  const tuple = await getOxideTuple(getConfig())
  const route = acrossBridgeRoute(args.token, args.chainId)
  if (!route) throw new Error("Across has no route there")
  const { fee: withdrawalFee } = await withdrawalExecutor(tuple)
  const quote = await quoteAcrossBridgeOnWithdraw(
    l1PublicClient(getConfig()),
    {
      acrossBridgeEscrowFactory: requireAcrossEscrowFactory(tuple),
      operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
      dai: requireTupleField(tuple, "token") as Address,
      withdrawalSubsidy: requireTupleField(tuple, "withdrawalSubsidy") as Address,
    },
    {
      route,
      amount: args.amount,
      withdrawalFee,
      withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
      proverTip,
      escrowFunding: args.amount - withdrawalFee - WITHDRAW_RELAYER_TIP - proverTip,
      sender: QUOTE_SENDER,
      acrossApiUrl: acrossApiUrl(),
    },
  )
  return { ...quote, withdrawalFee, proverTip }
}

/** What a bridge-out pays and lands, chosen and priced before the burn. */
export interface BridgeOutChoice {
  chain: ConfigBridgeChain
  token: BridgeOutToken
  quote: BridgeOutQuote
}

/**
 * The bridge leg of a burn from `tuple`: the escrow the burn pays, what its record keeps, and the
 * sdk options that broadcast the escrow's run. `recoverer` takes back what Across refunds.
 */
export async function planBridgeLeg(
  deps: Pick<WithdrawDeps, "wallet" | "contractService">,
  tuple: OxideEnvTuple,
  args: BridgeOutChoice & {
    from: AztecAddress
    amount: bigint
    recipient: Address
    proverTip?: bigint
    recoverer: SwapRecoverer
  },
): Promise<{
  record: Partial<WithdrawalRecord>
  escrow: NonNullable<WithdrawalOptions["escrow"]>
}> {
  const route = acrossBridgeRoute(args.token, args.chain.chainId)
  if (!route) throw new Error("Across has no route there")
  const factory = requireAcrossEscrowFactory(tuple)
  const l2Broadcaster = requireTupleField(tuple, "l2Broadcaster")
  const [executor, broadcaster] = await Promise.all([
    withdrawalExecutor(tuple),
    registerBroadcaster(deps.wallet, deps.contractService, l2Broadcaster),
  ])
  const nonce = Fr.random().toString() as Hex
  const built = buildAcrossBridgeOut({
    broadcaster,
    l2Broadcaster,
    factory,
    dai: requireTupleField(tuple, "token") as Address,
    portal: requireTupleField(tuple, "portal") as Address,
    executor: { address: executor.address, fee: executor.fee },
    from: args.from,
    amount: args.amount,
    withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
    proverTip: args.proverTip ?? 0n,
    route,
    recipient: args.recipient,
    acrossFee: args.quote.acrossFee,
    relayerTip: args.quote.tip.relayerTip,
    recovery: {
      account: args.recoverer.account,
      salt: deriveSwapEscrowRecoverySalt(args.recoverer.secret, nonce),
    },
    nonce,
  })
  return {
    escrow: built.escrowOptions,
    record: {
      swapOutput: args.token,
      swapEscrow: built.escrow,
      swapEscrowFactory: factory,
      bridgeOut: {
        chainId: args.chain.chainId,
        chainName: args.chain.name,
        minReceived: args.quote.minReceived.toString(),
        acrossFee: args.quote.acrossFee.toString(),
        nonce,
        recoveryCommitment: built.escrowArgs.recoveryCommitment as Hex,
        relayerTip: args.quote.tip.relayerTip.toString(),
      },
    },
  }
}

/**
 * A withdrawal that lands on another chain: the burn pays a counterfactual Across escrow, which
 * swaps the DAI on Curve and deposits it to Across for `recipient`. The escrow's recovery salt
 * comes from this wallet's secret, so a refund can be recovered from a restored wallet.
 */
export function submitBridgeOut(
  deps: WithdrawDeps,
  args: BridgeOutChoice & {
    recipient: Address
    recipientAlias?: string
    amountDisplay: string
    proverTip?: bigint
  },
  onStage: (stage: WithdrawStage) => void,
): Promise<WithdrawalRecord> {
  const summary = `${usdBalance(args.amountDisplay)} to ${args.chain.name}`
  return runOperation(
    { operationId: nextOperationId("withdraw"), flow: "withdraw", summary },
    async (op) => {
      onStage("building")
      const { decimals } = await deps.tokenService.fetchTokenInformation()
      const amount = parseUnits(args.amountDisplay, decimals)
      assertWithinWithdrawalLimit(amount, await currentTxAmountCap())
      const ctx = await burnContext(deps, args.recipient)
      const leg = await planBridgeLeg(deps, ctx.tuple, {
        ...args,
        from: deps.account.getAddress(),
        amount,
        recoverer: await ownSwapRecoverer(ctx.tuple),
      })
      const { record } = await runSponsoredBurn(
        op,
        deps,
        ctx,
        {
          recipient: args.recipient,
          recipientAlias: args.recipientAlias,
          amount,
          record: leg.record,
          options: { escrow: leg.escrow },
          proverTip: args.proverTip,
        },
        onStage,
      )
      return record
    },
  )
}
