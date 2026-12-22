// The wallet's terms for a payout the stablecoin withdrawal executor swaps: where it swaps, the `minOut` buffer under
// its quote, and the quote itself, which oxide-client reads off the executor.
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  MAINNET_CHAIN_ID,
  MAINNET_DAI,
  MAINNET_USDC,
  MAINNET_USDT,
} from "@obsidion/l1-contracts/deposit_tokens.js"
import {
  quoteStablecoinWithdrawal,
  type StablecoinWithdrawalQuote,
} from "@obsidion/app-client/executors/stablecoin_withdrawal_quote.js"
import type { Address, PublicClient } from "viem"
import { bufferedMinOut } from "../holdings/moveQuote.js"

const OUTPUT_TOKENS = { USDC: MAINNET_USDC, USDT: MAINNET_USDT } as const

/** The decimals of what a payout pays: USDC and USDT have 6 on mainnet, where alone the executor swaps. */
export const stablecoinPayoutDecimals = (output: "DAI" | "USDC" | "USDT"): number =>
  output === "DAI" ? DEFAULT_DECIMALS : 6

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
 * Whether a deployment's stablecoin withdrawal executor swaps to USDC and USDT: only one that pays mainnet DAI on
 * mainnet does, since the executor refuses a swap on any other chain.
 */
export function stablecoinSwapsOffered(tuple: {
  stablecoinWithdrawalExecutor?: string
  token?: string
  chainId?: string
}): boolean {
  return (
    tuple.chainId === MAINNET_CHAIN_ID.toString() &&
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
  output: "DAI" | "USDC" | "USDT"
  /** DAI the executor swaps to ETH for the recipient first. */
  daiForGas?: bigint
  /** What the burn withdraws, before the prover tip. */
  amount: bigint
  proverTip: bigint
  relayerTip: bigint
  recipient: Address
}

/**
 * What the recipient would get were the release run now, in the output's decimals, and the ETH its gas share buys. A
 * gas share the pool skips now is priced as paid, so a `minOut` off the quote holds either way. Throws when the release
 * reverts: the PSM is halted or short of USDC, a pool cannot fill, or the price feed is stale.
 */
export function quoteStablecoinPayout(
  client: Pick<PublicClient, "simulateBlocks" | "readContract">,
  args: StablecoinPayoutQuoteArgs,
): Promise<StablecoinWithdrawalQuote> {
  return quoteStablecoinWithdrawal(client, {
    executor: {
      address: EthAddress.fromString(args.executor),
      asset: EthAddress.fromString(args.token),
    },
    recipient: EthAddress.fromString(args.recipient),
    amount: args.amount,
    proverTip: args.proverTip,
    relayerTip: args.relayerTip,
    ...(args.output === "DAI" ? {} : { outputToken: OUTPUT_TOKENS[args.output] }),
    daiForGas: args.daiForGas ?? 0n,
  })
}
