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
} from "@obsidion/sdk"
import { parseUnits, type Address, type Hex } from "viem"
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
  type WithdrawDeps,
  type WithdrawStage,
} from "./withdrawGateway"
import { withdrawalExecutor } from "./withdrawalFee"

/** A chain a withdrawal can land on, and the tokens Across delivers there. */
export interface BridgeOutChain {
  chain: ConfigBridgeChain
  tokens: { symbol: BridgeOutToken; address: Address }[]
}

/**
 * The profile's destinations Across can serve from oxide's escrow: none until the pinned manifest
 * names the escrow factory, and only the tokens oxide's route table delivers to that chain.
 */
export function bridgeOutChains(
  tuple: Pick<OxideEnvTuple, "acrossBridgeEscrowFactory">,
): BridgeOutChain[] {
  const bridge = profileBridge()
  if (!bridge || bridge.provider !== "across" || !tuple.acrossBridgeEscrowFactory) return []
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
}): Promise<BridgeOutQuote & { withdrawalFee: bigint }> {
  const tuple = await getOxideTuple(getConfig())
  const route = acrossBridgeRoute(args.token, args.chainId)
  if (!route) throw new Error("Across has no route there")
  const { fee: withdrawalFee } = await withdrawalExecutor(tuple)
  const quote = await quoteAcrossBridgeOnWithdraw(
    l1PublicClient(getConfig()),
    {
      acrossBridgeEscrowFactory: requireTupleField(tuple, "acrossBridgeEscrowFactory") as Address,
      operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
      dai: requireTupleField(tuple, "token") as Address,
      withdrawalSubsidy: requireTupleField(tuple, "withdrawalSubsidy") as Address,
    },
    {
      route,
      amount: args.amount,
      withdrawalFee,
      withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
      proverTip: 0n,
      escrowFunding: args.amount - withdrawalFee - WITHDRAW_RELAYER_TIP,
      sender: QUOTE_SENDER,
      acrossApiUrl: acrossApiUrl(),
    },
  )
  return { ...quote, withdrawalFee }
}

/**
 * A withdrawal that lands on another chain: the burn pays a counterfactual Across escrow, which
 * swaps the DAI on Curve and deposits it to Across for `recipient`. The escrow's recovery salt
 * comes from this wallet's secret, so a refund can be recovered from a restored wallet.
 */
export function submitBridgeOut(
  deps: WithdrawDeps,
  args: {
    recipient: Address
    recipientAlias?: string
    amountDisplay: string
    chain: ConfigBridgeChain
    token: BridgeOutToken
    quote: BridgeOutQuote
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
      const route = acrossBridgeRoute(args.token, args.chain.chainId)
      if (!route) throw new Error("Across has no route there")
      const factory = requireTupleField(ctx.tuple, "acrossBridgeEscrowFactory") as Address
      const l2Broadcaster = requireTupleField(ctx.tuple, "l2Broadcaster")
      const [recoverer, executor, broadcaster] = await Promise.all([
        ownSwapRecoverer(ctx.tuple),
        withdrawalExecutor(ctx.tuple),
        registerBroadcaster(deps.wallet, deps.contractService, l2Broadcaster),
      ])
      const nonce = Fr.random().toString() as Hex
      const built = buildAcrossBridgeOut({
        broadcaster,
        l2Broadcaster,
        factory,
        dai: requireTupleField(ctx.tuple, "token") as Address,
        portal: requireTupleField(ctx.tuple, "portal") as Address,
        executor: { address: executor.address, fee: executor.fee },
        from: deps.account.getAddress(),
        amount,
        withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
        proverTip: 0n,
        route,
        recipient: args.recipient,
        acrossFee: args.quote.acrossFee,
        relayerTip: args.quote.tip.relayerTip,
        recovery: {
          account: recoverer.account,
          salt: deriveSwapEscrowRecoverySalt(recoverer.secret, nonce),
        },
        nonce,
      })
      const { record } = await runSponsoredBurn(
        op,
        deps,
        ctx,
        {
          recipient: args.recipient,
          recipientAlias: args.recipientAlias,
          amount,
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
          options: { escrow: built.escrowOptions },
        },
        onStage,
      )
      return record
    },
  )
}
