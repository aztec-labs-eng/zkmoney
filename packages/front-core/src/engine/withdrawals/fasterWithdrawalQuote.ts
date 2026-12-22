import { l1PublicClient, type PageChainConfig, type PageChainCore } from "../page/pageChain"
import { service, type Service } from "../runtime/service"
import {
  WithdrawalSpeedupEstimator,
  type WithdrawalSpeedupEstimate,
} from "../../core/services/bridge/withdrawalSpeedup"
import type { BurnDurations } from "./burnDurations"
import { quoteWithdrawalProverTip, type ObsidionWallet, type ProverTipQuote } from "@obsidion/sdk"
import type { Address } from "viem"
import { burnLanding } from "./burnTiming"

export interface FasterWithdrawalQuote {
  estimate: WithdrawalSpeedupEstimate
  quote: ProverTipQuote
}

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

export type LoadFasterWithdrawal = (signal: AbortSignal) => Promise<FasterWithdrawalQuote>

export const loadFasterWithdrawal = async (
  durations: BurnDurations,
  page: {
    config: Pick<PageChainConfig, "l1ChainId">
    chain: Pick<PageChainCore, "oxideTuple" | "l1Client">
  },
  estimator: Pick<WithdrawalSpeedupEstimator, "estimate">,
  signal: AbortSignal,
): Promise<FasterWithdrawalQuote> => {
  const { config, chain } = page
  const tuple = await chain.oxideTuple.read(signal)
  const estimate = await estimator.estimate(await burnLanding(durations))
  const quote = await quoteWithdrawalProverTip(chain.l1Client(), {
    chainId: BigInt(config.l1ChainId),
    proverSubsidy: tuple.proverSubsidy as Address | undefined,
    checkpointCount: BigInt(estimate.checkpointIndex),
  })
  return { estimate, quote }
}
