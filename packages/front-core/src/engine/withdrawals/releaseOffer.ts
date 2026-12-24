import {
  priceLatencyTip,
  readRelayQuote,
  relayDeadline,
  type ObsidionWallet,
  type RelayQuote,
  type ReleaseOffer,
} from "@obsidion/sdk"
import type { Address } from "viem"
import type { WithdrawalSpeedupEstimate } from "../../core/services/bridge/withdrawalSpeedup"
import type { PageChainCore } from "../page/pageChain"
import { FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS } from "./fasterWithdrawal"

/** Where a faster burn lands: its checkpoint, and when it is finalizable without a tip. */
export type FasterBurn = Pick<WithdrawalSpeedupEstimate, "checkpointIndex" | "standardAt">

/**
 * The latency tip of a faster burn's release request, priced at `quote`. It is due only for a proof
 * that lands `FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS` ahead of the standard one, so a proof that
 * comes anyway earns nothing, and never after the request's own deadline.
 */
export function fasterLatency(
  burn: FasterBurn,
  quote: RelayQuote,
): NonNullable<ReleaseOffer["latency"]> {
  const due = BigInt(Math.floor(burn.standardAt)) - BigInt(FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS)
  const last = relayDeadline(quote.chainNow)
  return {
    tip: priceLatencyTip(quote.inputs, BigInt(burn.checkpointIndex)),
    deadline: due < last ? due : last,
  }
}

/**
 * What a burn that leaves `portal` offers its release: the L1 fees and chain time read now, the
 * portal's domain, and the latency tip of a `faster` burn.
 */
export async function readReleaseOffer(
  deps: {
    wallet: Pick<ObsidionWallet, "node">
    chain: Pick<PageChainCore, "l1Client" | "portalDomain">
  },
  portal: Address,
  faster?: FasterBurn,
): Promise<ReleaseOffer> {
  const [quote, domain] = await Promise.all([
    readRelayQuote(deps.wallet.node, deps.chain.l1Client()),
    deps.chain.portalDomain(portal).read(),
  ])
  return { quote, domain, latency: faster && fasterLatency(faster, quote) }
}
