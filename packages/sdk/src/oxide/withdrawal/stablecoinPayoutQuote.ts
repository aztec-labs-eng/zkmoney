// The wallet's terms for a USDC or USDT payout: where the stablecoin withdrawal executor swaps, the `minOut` buffer
// under its quote, and the quote itself, which oxide-client reads off the executor.
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { MAINNET_DAI, MAINNET_USDC, MAINNET_USDT } from "@oxide/l1-contracts/deposit_tokens.js"
import { quoteStablecoinWithdrawal } from "@oxide/oxide-client/executors/stablecoin_withdrawal_quote.js"
import type { Address, PublicClient } from "viem"
import { bufferedMinOut } from "../holdings/moveQuote.js"

const OUTPUT_TOKENS = { USDC: MAINNET_USDC, USDT: MAINNET_USDT } as const

/** USDC and USDT have 6 decimals on mainnet, where alone the executor swaps. */
export const STABLECOIN_PAYOUT_DECIMALS = 6

/**
 * How far under the quote a payout's `minOut` sits: the PSM's fee or the pool's price can move while the burn is
 * proven, and a release under `minOut` waits for `recover`.
 */
export const STABLECOIN_PAYOUT_BUFFER_BPS = 50n

/** The `minOut` a payout the quote priced at `expectedOut` commits to. */
export function stablecoinPayoutMinOut(expectedOut: bigint): bigint {
  return bufferedMinOut(expectedOut, STABLECOIN_PAYOUT_BUFFER_BPS)
}

/**
 * Whether a deployment's stablecoin withdrawal executor swaps to USDC and USDT: only one that pays mainnet DAI does.
 */
export function stablecoinSwapsOffered(tuple: {
  stablecoinWithdrawalExecutor?: string
  token?: string
}): boolean {
  return (
    !!tuple.stablecoinWithdrawalExecutor &&
    tuple.token !== undefined &&
    EthAddress.fromString(tuple.token).equals(MAINNET_DAI)
  )
}

export interface StablecoinPayoutQuoteArgs {
  /** The deployment's stablecoin withdrawal executor, which pays mainnet DAI. */
  executor: Address
  /** The portal's asset, DAI. */
  token: Address
  output: "USDC" | "USDT"
  /** What the burn withdraws, before the prover tip. */
  amount: bigint
  proverTip: bigint
  relayerTip: bigint
  recipient: Address
}

/**
 * The USDC or USDT the recipient would get, in its decimals, were the release run now. Throws when the swap reverts:
 * the PSM is halted or short of USDC, or the pool cannot fill.
 */
export async function quoteStablecoinPayout(
  client: Pick<PublicClient, "simulateBlocks" | "readContract">,
  args: StablecoinPayoutQuoteArgs,
): Promise<bigint> {
  const { amountOut } = await quoteStablecoinWithdrawal(client, {
    executor: {
      address: EthAddress.fromString(args.executor),
      asset: EthAddress.fromString(args.token),
    },
    recipient: EthAddress.fromString(args.recipient),
    amount: args.amount,
    proverTip: args.proverTip,
    relayerTip: args.relayerTip,
    outputToken: OUTPUT_TOKENS[args.output],
  })
  return amountOut
}
