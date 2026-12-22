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

export const stablecoinPayoutDecimals = (output: "DAI" | "USDC" | "USDT"): number =>
  output === "DAI" ? DEFAULT_DECIMALS : 6

export const STABLECOIN_PAYOUT_BUFFER_BPS = 50n

export function stablecoinPayoutMinOut(expectedOut: bigint): bigint {
  return bufferedMinOut(expectedOut, STABLECOIN_PAYOUT_BUFFER_BPS)
}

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
  executor: Address
  token: Address
  output: "DAI" | "USDC" | "USDT"
  daiForGas?: bigint
  amount: bigint
  proverTip: bigint
  relayerTip: bigint
  recipient: Address
}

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
