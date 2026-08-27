import { Fr } from "@aztec/aztec.js/fields"
import type { ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { EthAddress } from "@aztec/foundation/eth-address"
import {
  MockUniversalRouterAbi,
  SwapEscrowAbi,
  SwapEscrowFactoryAbi,
  SwapRoute,
  encodeSwapEscrowDeploy,
  predictSwapEscrowAddressLocally,
  type SwapEscrowArgs,
} from "@oxide/l1-contracts"
import { encodeL1OperationCalldata } from "@oxide/oxide-lib/l1_operation_calldata.js"
import type { Address, Hex, PublicClient } from "viem"
import type { SIPABroadcasterContract } from "@obsidion/contracts"
import type { SwapOnWithdrawOutput, SwapOnWithdrawQuote } from "./swapOnWithdrawQuote.js"

/**
 * The two halves of oxide's swap-on-withdraw, planned client-side: the withdrawal burns to a
 * counterfactual `SwapEscrow` whose CREATE2 address commits to `(route, recipient, relayerTip,
 * nonce)`, and a SIPABroadcaster L1-operation broadcast tells relayers to deploy that escrow and
 * run the swap once the withdrawal lands on L1.
 *
 * Port of oxide-client's `buildSwapOnWithdraw` over the wallet's own SIPABroadcaster binding —
 * the vendored original imports `@oxide/noir-contracts.js`, which the wallet build excludes
 * (see `scripts/build-oxide-tee.mjs`). Like the original, both halves ride ONE L2 tx: the
 * broadcast joins the sponsored burn batch as a TEE-unsigned call — `[authorize_intents,
 * withdraw, broadcast, publish_da]` fills `MAX_SPONSORED_CALLS` exactly (see `withdrawGateway`
 * in web-wallet).
 */
export interface SwapOnWithdrawPlan {
  /** The counterfactual escrow the withdrawal must burn to. */
  escrow: Address
  /** The values the escrow address commits to. Persist them with the withdrawal record: they
   *  rebuild the factory `deploy` call if the broadcast ever has to be re-sent by hand (relayers
   *  only retain its calldata for the submitted→finalized window). */
  escrowArgs: SwapEscrowArgs
  /** `SwapEscrowFactory.deploy(escrowArgs)` calldata — the broadcast payload. */
  deployCalldata: Hex
}

const ROUTE_BY_OUTPUT: Record<SwapOnWithdrawOutput, SwapRoute> = {
  USDC: SwapRoute.USDC,
  USDT: SwapRoute.USDT,
  ETH: SwapRoute.ETH,
}

export function swapRouteForOutput(output: SwapOnWithdrawOutput): SwapRoute {
  return ROUTE_BY_OUTPUT[output]
}

export function planSwapOnWithdraw(args: {
  swapEscrowFactory: Address
  output: SwapOnWithdrawOutput
  /** Final L1 recipient of the swap output (must accept ETH on the ETH route). */
  l1Recipient: Address
  /** The gross burn amount, raw token units. */
  amount: bigint
  processorTip: bigint
  proverTip: bigint
  /** DAI the escrow pays whoever completes the swap. */
  relayerTip: bigint
  /** Test seam; defaults to fresh wallet randomness (what makes each escrow unlinkable). */
  nonce?: Hex
}): SwapOnWithdrawPlan {
  // The escrow receives `amount - processorTip - proverTip`; the factory only executes once that
  // balance exceeds the tip, so a tip at or above the funding would leave the swap deferring forever.
  const escrowFunding = args.amount - args.processorTip - args.proverTip
  if (args.relayerTip >= escrowFunding) {
    throw new Error(
      `planSwapOnWithdraw: relayerTip (${args.relayerTip}) must be below the escrow funding of ` +
        `amount - processorTip - proverTip (${escrowFunding})`,
    )
  }
  const escrowArgs: SwapEscrowArgs = {
    route: swapRouteForOutput(args.output),
    recipient: args.l1Recipient,
    relayerTip: args.relayerTip,
    nonce: args.nonce ?? (Fr.random().toString() as Hex),
  }
  return {
    escrow: predictSwapEscrowAddressLocally(args.swapEscrowFactory, escrowArgs),
    escrowArgs,
    deployCalldata: encodeSwapEscrowDeploy(escrowArgs),
  }
}

const OUTPUT_TOKEN_GETTER: Record<SwapOnWithdrawOutput, "USDC" | "USDT" | "WETH"> = {
  USDC: "USDC",
  USDT: "USDT",
  ETH: "WETH",
}

/**
 * Sandbox estimate: ask the deployed `MockUniversalRouter` what it pays. Its payout rule is
 * `amountIn * rate(tokenOut) / 1e18`, so the estimate matches the executed swap to the wei. The
 * router and output tokens are read off the factory's escrow implementation — no configuration
 * beyond the factory address. Sandbox-only: the real UniversalRouter has no `rate` getter.
 */
export async function sandboxSwapOnWithdrawQuote(
  publicClient: PublicClient,
  swapEscrowFactory: Address,
  output: SwapOnWithdrawOutput,
  amountInAtomic: bigint,
): Promise<SwapOnWithdrawQuote> {
  if (amountInAtomic <= 0n) {
    throw new RangeError("Swap quote input must be greater than zero")
  }
  const implementation = (await publicClient.readContract({
    address: swapEscrowFactory,
    abi: SwapEscrowFactoryAbi,
    functionName: "IMPLEMENTATION",
  })) as Address
  const readImpl = (functionName: string) =>
    publicClient.readContract({
      address: implementation,
      abi: SwapEscrowAbi,
      functionName,
    } as never) as Promise<Address>
  const [router, tokenOut] = await Promise.all([
    readImpl("UNISWAP_UNIVERSAL_ROUTER"),
    readImpl(OUTPUT_TOKEN_GETTER[output]),
  ])
  const rate = (await publicClient.readContract({
    address: router,
    abi: MockUniversalRouterAbi,
    functionName: "rate",
    args: [tokenOut],
  })) as bigint
  // The sandbox mock outputs are 18-dp TestERC20s (deploySandboxOxide), and the ETH route pays
  // native 18-dp ETH.
  return { amountOut: (amountInAtomic * rate) / 10n ** 18n, decimals: 18 }
}

/**
 * The L1-operation broadcast completing a swap plan: `SwapEscrowFactory` is the target, the
 * withdrawn token is the relayer's payout, the escrow `deploy` calldata is the payload. The
 * encoder owns the tier→method mapping; dispatching on `tier.method` is the same call
 * oxide-client's `broadcastL1Operation` makes.
 */
export function swapBroadcastCall(
  broadcaster: SIPABroadcasterContract,
  plan: Pick<SwapOnWithdrawPlan, "deployCalldata">,
  addresses: { swapEscrowFactory: Address; dai: Address },
): ContractFunctionInteraction {
  const { tier, bytesLen, fields } = encodeL1OperationCalldata(
    Buffer.from(plan.deployCalldata.slice(2), "hex"),
  )
  const method = (broadcaster.methods as Record<string, (...a: unknown[]) => unknown>)[tier.method]
  return method!(
    EthAddress.fromString(addresses.swapEscrowFactory),
    EthAddress.fromString(addresses.dai),
    bytesLen,
    fields,
  ) as ContractFunctionInteraction
}
