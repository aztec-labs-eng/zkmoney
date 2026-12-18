/** The faster option's reads: this device's burn timing, the burn's checkpoint and its tip. */
import { l1PublicClient, type PageChainConfig, type PageChainCore } from "../page/pageChain"
import { service, type Service } from "../runtime/service"
import {
  WithdrawalSpeedupEstimator,
  type WithdrawalSpeedupEstimate,
} from "../../core/services/bridge/withdrawalSpeedup"
import type { BurnDurations } from "./burnDurations"
import {
  quoteWithdrawalProverTip,
  type ObsidionWallet,
  type ProverTipQuote,
  type TipTokenPrice,
} from "@obsidion/sdk"
import type { Address } from "viem"
import { burnLanding } from "./burnTiming"

/** One quote's reads: where the burn lands in its epoch, and the tip for its checkpoint. */
export interface FasterWithdrawalQuote {
  estimate: WithdrawalSpeedupEstimate
  quote: ProverTipQuote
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

/**
 * The bridge a tipped burn leaves through: the tuple that names its prover subsidy, and how the
 * prover's oracle values its token on the L1 chain, an 18-dec dollar token when unset.
 */
export interface FasterBridge {
  tuple: (signal: AbortSignal) => Promise<{ proverSubsidy?: string }>
  token?: (chainId: bigint) => TipTokenPrice
}

/** The offer's reads, a demo page's in place of {@link loadFasterWithdrawal}. */
export type LoadFasterWithdrawal = (signal: AbortSignal) => Promise<FasterWithdrawalQuote>

/**
 * The offer's reads: this device's burn timing, the burn's checkpoint and the tip for it, in
 * `bridge`'s token. The deployment's own bridge when `bridge` is unset.
 */
export const loadFasterWithdrawal = async (
  durations: BurnDurations,
  page: {
    config: Pick<PageChainConfig, "l1ChainId">
    chain: Pick<PageChainCore, "oxideTuple" | "l1Client">
  },
  estimator: Pick<WithdrawalSpeedupEstimator, "estimate">,
  signal: AbortSignal,
  bridge: FasterBridge = { tuple: (s) => page.chain.oxideTuple.read(s) },
): Promise<FasterWithdrawalQuote> => {
  const { config, chain } = page
  const tuple = await bridge.tuple(signal)
  const estimate = await estimator.estimate(await burnLanding(durations))
  const chainId = BigInt(config.l1ChainId)
  const quote = await quoteWithdrawalProverTip(chain.l1Client(), {
    chainId,
    proverSubsidy: tuple.proverSubsidy as Address | undefined,
    checkpointCount: BigInt(estimate.checkpointIndex),
    ...(bridge.token ? { token: bridge.token(chainId) } : {}),
  })
  return { estimate, quote }
}
