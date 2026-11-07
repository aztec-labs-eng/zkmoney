import { Fr } from "@aztec-labs/aztec.js/fields"
import type { ConfigBridgeChain } from "@obsidion/config-client"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  acrossBelowFee,
  readyValue,
  WalletError,
  deriveSwapEscrowRecoverySalt,
  type WithdrawalRecord,
} from "@obsidion/front-core"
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
import type { WebWalletConfig } from "../../config/env"
import { l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { usdBalance } from "../../ui/format"
import { profileBridge } from "../../session/walletChains"
import type { PageFacts } from "../../session/pageChain"
import { assertWithinWithdrawalLimit } from "../limits/withdrawalLimit"
import { runOperation } from "../operations/operations"
import {
  burnContext,
  runSponsoredBurn,
  sessionSwapRecoverer,
  type SwapRecoverer,
  type WithdrawDeps,
  type WithdrawStage,
} from "./withdrawGateway"
import { withdrawalExecutor } from "./withdrawalFee"
import { accountKitOf, type Chain } from "../../session/session"

type BridgeConfig = Pick<WebWalletConfig, "bridge">

/** A chain a withdrawal can land on, and the tokens Across delivers there. */
export interface BridgeOutChain {
  chain: ConfigBridgeChain
  tokens: { symbol: BridgeOutToken; address: Address }[]
}

/** Oxide's Across escrow factory: the pinned manifest's, else the profile's. */
export function acrossEscrowFactory(
  config: BridgeConfig,
  tuple: Pick<OxideEnvTuple, "acrossBridgeEscrowFactory">,
): Address | undefined {
  const bridge = profileBridge(config)
  if (bridge?.provider !== "across") return undefined
  return (tuple.acrossBridgeEscrowFactory ?? bridge.escrowFactory) as Address | undefined
}

const requireAcrossEscrowFactory = (config: BridgeConfig, tuple: OxideEnvTuple): Address => {
  const factory = acrossEscrowFactory(config, tuple)
  if (!factory)
    throw new WalletError("config.invalid", "No Across escrow factory for this deployment")
  return factory
}

/**
 * The profile's destinations Across can serve from oxide's escrow: none without an escrow factory,
 * and only the tokens oxide's route table delivers to that chain.
 */
export function bridgeOutChains(
  config: BridgeConfig,
  tuple: Pick<OxideEnvTuple, "acrossBridgeEscrowFactory">,
): BridgeOutChain[] {
  const bridge = profileBridge(config)
  if (!bridge || bridge.provider !== "across" || !acrossEscrowFactory(config, tuple)) return []
  return bridge.chains
    .map((chain) => ({
      chain,
      tokens: chain.out
        .filter((token) => acrossBridgeRoute(token.symbol, chain.chainId))
        .map((token) => ({ symbol: token.symbol, address: token.address as Address })),
    }))
    .filter((route) => route.tokens.length > 0)
}

const acrossApiUrl = (config: BridgeConfig) => {
  const bridge = profileBridge(config)
  return bridge?.provider === "across" ? bridge.apiUrl : undefined
}

/** Any address will do: the simulation only prices the relayer's run. */
const QUOTE_SENDER = `0x${"5e".repeat(20)}` as Address

/** An amount too small to bridge: `floor` is the least burn whose escrow can pay its relayer. */
export class BridgeBelowFloorError extends Error {
  constructor(readonly floor: bigint) {
    super(`below the bridge floor of ${floor}`)
  }
}

/**
 * What a refusal of too small an amount names, in DAI units: the escrow relayer's tip ("relayerTip
 * (T) must be below the escrow funding"), or, before that tip is priced, Across's own fee or minimum
 * in its USDC/USDT input ("… Across minDeposit (M)", "… must be above acrossFee (F)", "Bridge amount
 * A is too low to cover bridge fees F"), which leaves the escrow tip out of the floor.
 */
export function belowFloorCost(e: unknown): bigint | undefined {
  const message = e instanceof Error ? e.message : ""
  const tip = /^relayerTip \((\d+)\) must be below the escrow funding/.exec(message)?.[1]
  if (tip !== undefined) return BigInt(tip)
  const across =
    /below the Across minDeposit \((\d+)\)/.exec(message)?.[1] ??
    /must be above acrossFee \((\d+)\)/.exec(message)?.[1] ??
    acrossBelowFee(e)?.fee.toString()
  return across === undefined ? undefined : BigInt(across) * ACROSS_INPUT_TO_DAI
}

/** Across's input on Ethereum, USDC or USDT. Its fee is in these units. */
export const ACROSS_INPUT_DECIMALS = 6
/** Scales Across's input units to DAI's 18 decimals. */
export const ACROSS_INPUT_TO_DAI = 10n ** 12n

/** The decimals of what Across lands: the token on that chain, 18 for USDC and USDT on BNB. */
export const bridgeOutDecimals = (token: BridgeOutToken, chainId: number): number =>
  acrossBridgeRoute(token, chainId)?.acrossOutputTokenDecimals ?? ACROSS_INPUT_DECIMALS

/** The least burn a bridge-out clears: the withdrawal's fee and tips, then what the bridge costs. */
export const bridgeFloor = (
  quote: { withdrawalFee: bigint; proverTip: bigint },
  bridgeCost: bigint,
): bigint => quote.withdrawalFee + WITHDRAW_RELAYER_TIP + quote.proverTip + bridgeCost

/** What a bridge-out of `amount` DAI costs and lands, priced on L1 and with Across. */
export async function quoteBridgeOut(
  { config, chain }: PageFacts,
  args: {
    chainId: number
    token: BridgeOutToken
    amount: bigint
    /** Paid to the first prover, out of the burn. */
    proverTip?: bigint
  },
): Promise<BridgeOutQuote & { withdrawalFee: bigint; proverTip: bigint }> {
  const proverTip = args.proverTip ?? 0n
  const tuple = await readyValue(chain.oxideTuple)
  const route = acrossBridgeRoute(args.token, args.chainId)
  if (!route) throw new WalletError("invariant", "Across has no route there")
  const { fee: withdrawalFee } = await withdrawalExecutor(chain, tuple)
  const quote = await quoteAcrossBridgeOnWithdraw(
    l1PublicClient(config),
    {
      acrossBridgeEscrowFactory: requireAcrossEscrowFactory(config, tuple),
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
      acrossApiUrl: acrossApiUrl(config),
    },
  ).catch((e: unknown) => {
    const cost = belowFloorCost(e)
    throw cost === undefined
      ? e
      : new BridgeBelowFloorError(bridgeFloor({ withdrawalFee, proverTip }, cost))
  })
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
  { config, chain }: PageFacts,
  deps: Pick<Chain, "wallet" | "contractService">,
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
  if (!route) throw new WalletError("invariant", "Across has no route there")
  const factory = requireAcrossEscrowFactory(config, tuple)
  const l2Broadcaster = requireTupleField(tuple, "l2Broadcaster")
  const [executor, broadcaster] = await Promise.all([
    withdrawalExecutor(chain, tuple),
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
      swapOutputDecimals: route.acrossOutputTokenDecimals,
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
    deps.session,
    { operationId: nextOperationId("withdraw"), flow: "withdraw", summary },
    async (op) => {
      onStage("building")
      const kit = { ...deps, ...(await accountKitOf(deps.session)) }
      const { decimals } = await kit.tokenService.fetchTokenInformation()
      const amount = parseUnits(args.amountDisplay, decimals)
      const { page } = deps.session
      assertWithinWithdrawalLimit(amount, await readyValue(page.chain.currentTxAmountCap))
      const ctx = await burnContext(kit, args.recipient)
      const leg = await planBridgeLeg(page, kit, ctx.tuple, {
        ...args,
        from: kit.account.getAddress(),
        amount,
        recoverer: await sessionSwapRecoverer(deps.session, ctx.tuple),
      })
      const { record } = await runSponsoredBurn(
        op,
        kit,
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
