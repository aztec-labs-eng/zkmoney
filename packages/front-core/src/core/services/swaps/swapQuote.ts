import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { uniswapV3Path } from "@oxide/l1-contracts/multi_step_executor.js"
import { bridgeSwapAmountIn } from "@oxide/oxide-client/executors/bridge_swap.js"
import { parseAbi, type Address, type Hex, type PublicClient } from "viem"
import { swapAsset, type BridgeSwaps } from "./swapDeployment"

const BPS = 10_000n

/** How far below the quoted output a swap may settle before its finalization reverts: 0.5%. */
export const DEFAULT_SWAP_SLIPPAGE_BPS = 50n

/** The wallet's own cut of a swap, in basis points of the amount, and who receives it. Zero by default. */
export interface WalletSwapFee {
  bps: bigint
  recipient?: Address
}

export const NO_WALLET_SWAP_FEE: WalletSwapFee = { bps: 0n }

export interface SwapQuote {
  from: string
  to: string
  /** What leaves the source balance, in the source token's base units. */
  amount: bigint
  /** The source executor's protocol fee, source units. */
  withdrawalFee: bigint
  /** What the relayer that finalizes the swap on L1 is paid, source units. */
  relayerTip: bigint
  /** The wallet's fee, source units. */
  walletFee: bigint
  walletFeeRecipient?: Address
  /** What the route swaps: the amount less every fee. */
  amountIn: bigint
  /** What the route pays now for `amountIn`, destination units. */
  expectedOut: bigint
  /** The least the swap may land with, destination units. */
  minOut: bigint
  slippageBps: bigint
  path: Hex
}

export class SwapFeeError extends Error {
  constructor(readonly fees: bigint) {
    super("This amount does not cover the swap's fees.")
  }
}

const QUOTER_V2_ABI = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
])

export interface SwapQuoteDeps {
  client: Pick<PublicClient, "simulateContract">
  swaps: BridgeSwaps
  /** The `FEE` of a source executor; immutable, so a front reads it once. */
  executorFee: (executor: Address) => Promise<bigint>
  /** The relayer tip a swap out of `role` offers, in that bridge's token. */
  relayerTip: (role: string) => Promise<bigint>
  walletFee?: WalletSwapFee
  slippageBps?: bigint
}

/** The Uniswap V3 path a swap from `from` to `to` routes through. */
export function swapPath(swaps: BridgeSwaps, from: string, to: string): Hex {
  return uniswapV3Path([swapAsset(swaps, from).token, swapAsset(swaps, to).token], [swaps.poolFee])
}

/** Prices a swap of `amount` from the bridge in role `from` to the bridge in role `to`, on L1, before the burn. */
export async function quoteSwap(
  deps: SwapQuoteDeps,
  from: string,
  to: string,
  amount: bigint,
): Promise<SwapQuote> {
  if (from === to) throw new Error("A swap needs two different balances")
  const source = swapAsset(deps.swaps, from)
  const walletFee = deps.walletFee ?? NO_WALLET_SWAP_FEE
  const slippageBps = deps.slippageBps ?? DEFAULT_SWAP_SLIPPAGE_BPS
  const [withdrawalFee, relayerTip] = await Promise.all([
    deps.executorFee(source.executor),
    deps.relayerTip(from),
  ])
  const walletFeeAmount = walletFee.recipient ? (amount * walletFee.bps) / BPS : 0n
  const amountIn = bridgeSwapAmountIn({
    executor: { address: EthAddress.fromString(source.executor), fee: withdrawalFee },
    amount,
    proverTip: 0n,
    relayerTip,
    feeTransfer: { amount: walletFeeAmount, recipient: walletFee.recipient ?? source.executor },
  })
  if (amountIn <= 0n) throw new SwapFeeError(withdrawalFee + relayerTip + walletFeeAmount)
  const path = swapPath(deps.swaps, from, to)
  const { result } = await deps.client.simulateContract({
    address: deps.swaps.quoter,
    abi: QUOTER_V2_ABI,
    functionName: "quoteExactInput",
    args: [path, amountIn],
  })
  const expectedOut = result[0]
  return {
    from,
    to,
    amount,
    withdrawalFee,
    relayerTip,
    walletFee: walletFeeAmount,
    ...(walletFeeAmount > 0n ? { walletFeeRecipient: walletFee.recipient } : {}),
    amountIn,
    expectedOut,
    minOut: (expectedOut * (BPS - slippageBps)) / BPS,
    slippageBps,
    path,
  }
}

/** Every fee of a swap together, in source units: what leaves the balance and is not swapped. */
export const swapFees = (quote: Pick<SwapQuote, "withdrawalFee" | "relayerTip" | "walletFee">) =>
  quote.withdrawalFee + quote.relayerTip + quote.walletFee
