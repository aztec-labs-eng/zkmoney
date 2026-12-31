/** The faster option's reads: this device's burn timing, the burn's checkpoint and its price. */
import {
  l1PublicClient,
  relayQuoteReads,
  type PageChainConfig,
  type PageChainCore,
} from "../page/pageChain"
import { service, type Service } from "../runtime/service"
import {
  WithdrawalSpeedupEstimator,
  type WithdrawalSpeedupEstimate,
} from "../../core/services/bridge/withdrawalSpeedup"
import type { BurnDurations } from "./burnDurations"
import {
  priceFasterWithdrawal,
  priceLatencyTip,
  readEthUsd,
  readRelayQuote,
  type ObsidionWallet,
  type RelayQuote,
} from "@obsidion/sdk"
import { burnLanding } from "./burnTiming"

/**
 * One quote's reads: where the burn lands in its epoch, what a faster withdrawal costs for its
 * checkpoint, and the latency tip that pays the checkpoint's prover.
 */
export interface FasterWithdrawalQuote {
  estimate: WithdrawalSpeedupEstimate
  /** What the faster option costs the user, in units of the burned token. */
  proverTip: bigint
  /** The AZTEC a release request offers the checkpoint's prover at the L1 fees read now. */
  latencyTip: bigint
  /** The most latency tip the account's rail lets a request offer. */
  maxLatencyTip: bigint
  /** The fees that priced both, which price the release request too. */
  relay: RelayQuote
}

/** The page's estimator over its wallet's node: it keeps the proof-latency calibration across flows. */
export const pageSpeedupEstimator = (
  wallet: Service<ObsidionWallet>,
  config: Pick<PageChainConfig, "l1Chain" | "l1RpcUrl">,
  now: () => number,
): Service<WithdrawalSpeedupEstimator> =>
  service(
    "speedupEstimator",
    { from: [wallet], retry: "manual" },
    async ([wallet]) =>
      new WithdrawalSpeedupEstimator(
        { node: wallet.node, publicClient: l1PublicClient(config) },
        { now: () => Math.floor(now() / 1000) },
      ),
  )

/** The offer's reads, a demo page's in place of {@link loadFasterWithdrawal}. */
export type LoadFasterWithdrawal = () => Promise<FasterWithdrawalQuote>

/** What the offer reads through the session: the estimator, the node and the rail's latency cap. */
export interface FasterWithdrawalReads {
  estimator: Pick<WithdrawalSpeedupEstimator, "estimate">
  wallet: Pick<ObsidionWallet, "node">
  /** The most latency tip the rail that pays the account's burns lets a request offer. */
  maxLatencyTip(): Promise<bigint>
}

/** The offer's reads: this device's burn timing, the burn's checkpoint, its price and its latency tip. */
export const loadFasterWithdrawal = async (
  durations: BurnDurations,
  page: {
    config: Pick<PageChainConfig, "l1ChainId">
    chain: Pick<PageChainCore, "l1Client" | "claimBaseFee">
  },
  { estimator, wallet, maxLatencyTip }: FasterWithdrawalReads,
): Promise<FasterWithdrawalQuote> => {
  const { config, chain } = page
  const estimate = await estimator.estimate(await burnLanding(durations))
  const checkpoints = BigInt(estimate.checkpointIndex)
  const [usdPerEth, relay, cap] = await Promise.all([
    readEthUsd(chain.l1Client(), BigInt(config.l1ChainId)),
    readRelayQuote(wallet.node, relayQuoteReads(chain)),
    maxLatencyTip(),
  ])
  return {
    estimate,
    proverTip: priceFasterWithdrawal(relay.inputs, checkpoints, usdPerEth),
    latencyTip: priceLatencyTip(relay.inputs, checkpoints),
    maxLatencyTip: cap,
    relay,
  }
}
