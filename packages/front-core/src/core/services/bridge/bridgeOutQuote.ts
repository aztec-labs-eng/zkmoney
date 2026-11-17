/**
 * A bridge-out as the withdraw flow prices it: the ask, its answer, and the floor and decimals a
 * quote names. The quotes themselves are read on each platform.
 */
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  acrossBridgeRoute,
  type BridgeOutProviderId,
  type BridgeOutQuote,
  type BridgeOutToken,
} from "@obsidion/sdk"
import type { Address } from "viem"
import { ACROSS_INPUT_DECIMALS } from "./withdrawalAmounts"

/** The chain a bridge-out lands on, as the flow reads it. */
export interface BridgeOutDestination {
  chainId: number
  name: string
  /** Minutes the bridge takes to land. */
  etaMinutes: number
}

/** A chain a withdrawal of L2 `l2Token` can land on, the bridge that carries it, and the tokens it delivers there. */
export interface BridgeOutChain {
  provider: BridgeOutProviderId
  l2Token: string
  chain: BridgeOutDestination
  tokens: { symbol: BridgeOutToken; address: Address }[]
}

/** Scales Across's input units to DAI's 18 decimals. */
export const ACROSS_INPUT_TO_DAI = 10n ** BigInt(18 - ACROSS_INPUT_DECIMALS)

/** The decimals of what Across lands: the token on that chain, 18 for USDC and USDT on BNB. */
export const bridgeOutDecimals = (token: BridgeOutToken, chainId: number): number =>
  acrossBridgeRoute(token, chainId)?.acrossOutputTokenDecimals ?? ACROSS_INPUT_DECIMALS

/** The least burn a bridge-out clears: the withdrawal's fee and tips, then what the bridge costs. */
export const bridgeFloor = (
  quote: { withdrawalFee: bigint; proverTip: bigint },
  bridgeCost: bigint,
): bigint => quote.withdrawalFee + WITHDRAW_RELAYER_TIP + quote.proverTip + bridgeCost

/**
 * A bridge-out to price: `amount` DAI of L2 `l2Token`'s deployment to `token` on `chainId` over
 * `provider`, `proverTip` paid out of the burn.
 */
export interface BridgeOutAsk {
  provider: BridgeOutProviderId
  l2Token: string
  chainId: number
  token: BridgeOutToken
  amount: bigint
  proverTip: bigint
}

/** A bridge-out's quote, with the withdrawal fee and prover tip it was priced on. */
export type BridgeOutPriced = BridgeOutQuote & { withdrawalFee: bigint; proverTip: bigint }

/** A priced bridge-out, or a refusal naming the least burn that clears. */
export type BridgeOutAnswer =
  | { quote: BridgeOutPriced; below?: undefined }
  | { below: true; floor: bigint; quote?: undefined }

/** What a bridge-out pays and lands, chosen and priced before the burn. */
export interface BridgeOutChoice {
  chain: BridgeOutDestination
  token: BridgeOutToken
  quote: BridgeOutPriced
}

/**
 * The least burn an answer names: a refusal's floor, else the quote's own escrow tip and Across
 * fee, near the floor's as both are mostly gas.
 */
export const answerFloor = (answer: BridgeOutAnswer): bigint =>
  answer.below
    ? answer.floor
    : bridgeFloor(
        answer.quote,
        answer.quote.tip.relayerTip + answer.quote.acrossFee * ACROSS_INPUT_TO_DAI,
      )

/** How far a send's fresh quote may land below the review's before the review shows it. */
export const BRIDGE_OUT_REPRICE_PERCENT = 1n

/**
 * The quote a send burns: `fresh`, read at the send, unless it refuses or lands less than
 * `reviewed` beyond {@link BRIDGE_OUT_REPRICE_PERCENT}.
 */
export const bridgeOutSendable = (
  reviewed: Pick<BridgeOutQuote, "minReceived">,
  fresh: BridgeOutAnswer,
): BridgeOutPriced | undefined =>
  fresh.quote &&
  fresh.quote.minReceived * 100n >= reviewed.minReceived * (100n - BRIDGE_OUT_REPRICE_PERCENT)
    ? fresh.quote
    : undefined
