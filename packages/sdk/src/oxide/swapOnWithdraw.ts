import { Fr } from "@aztec/aztec.js/fields"
import type { ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { EthAddress } from "@aztec/foundation/eth-address"
import {
  MockUniversalRouterAbi,
  OxidePortalAbi,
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

/** Everything the portal and the escrow take out of a burn before the swap runs. */
export interface SwapDeductions {
  processorTip: bigint
  proverTip: bigint
  /**
   * `OxidePortal.FPC_FUNDING_CUT` — skimmed to `FPC_FUNDER` on release, so the escrow never sees
   * it. Read it off the portal (`readFpcFundingCut`); the value is capped at the net amount and
   * zeroed once the portal is frozen, so using it uncapped only ever understates the output.
   */
  fpcFundingCut: bigint
  /** DAI the escrow pays whoever completes the swap. */
  relayerTip: bigint
}

/**
 * What the escrow actually swaps: the burn minus every deduction ahead of it. The portal pays the
 * tips and the FPC cut out of the burned amount, then the escrow holds back its relayer tip, so
 * this — not the typed amount — is the quote's exact input and the amount the route must be able
 * to fill.
 */
export function swapInputAmount(amount: bigint, deductions: SwapDeductions): bigint {
  return (
    amount -
    deductions.processorTip -
    deductions.proverTip -
    deductions.fpcFundingCut -
    deductions.relayerTip
  )
}

export function planSwapOnWithdraw(args: {
  swapEscrowFactory: Address
  output: SwapOnWithdrawOutput
  /** Final L1 recipient of the swap output (must accept ETH on the ETH route). */
  l1Recipient: Address
  /** Signs the escrow's recovery call for funds the route cannot deliver. Defaults to the
   *  recipient, who is already the party entitled to the output. Must be nonzero. */
  recoveryAddress?: Address
  /** The gross burn amount, raw token units. */
  amount: bigint
  processorTip: bigint
  proverTip: bigint
  fpcFundingCut: bigint
  /** DAI the escrow pays whoever completes the swap. */
  relayerTip: bigint
  /** Test seam; defaults to fresh wallet randomness (what makes each escrow unlinkable). */
  nonce?: Hex
}): SwapOnWithdrawPlan {
  // The factory executes only once the escrow balance EXCEEDS the tip, so a swap input at or below
  // zero leaves the operation deferring forever.
  const swapInput = swapInputAmount(args.amount, args)
  if (swapInput <= 0n) {
    throw new Error(
      `planSwapOnWithdraw: nothing left to swap — amount ${args.amount} minus processorTip ` +
        `${args.processorTip}, proverTip ${args.proverTip}, fpcFundingCut ${args.fpcFundingCut} ` +
        `and relayerTip ${args.relayerTip} leaves ${swapInput}`,
    )
  }
  const escrowArgs: SwapEscrowArgs = {
    route: swapRouteForOutput(args.output),
    recipient: args.l1Recipient,
    recoveryAddress: args.recoveryAddress ?? args.l1Recipient,
    relayerTip: args.relayerTip,
    nonce: args.nonce ?? (Fr.random().toString() as Hex),
  }
  return {
    escrow: predictSwapEscrowAddressLocally(args.swapEscrowFactory, escrowArgs),
    escrowArgs,
    deployCalldata: encodeSwapEscrowDeploy(escrowArgs),
  }
}

/**
 * The portal's FPC funding cut, one of the deductions a swap quote has to net out. An immutable, so
 * this is a one-time read per deployment.
 */
export async function readFpcFundingCut(
  publicClient: PublicClient,
  portal: Address,
): Promise<bigint> {
  return (await publicClient.readContract({
    address: portal,
    abi: OxidePortalAbi,
    functionName: "FPC_FUNDING_CUT",
  })) as bigint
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
