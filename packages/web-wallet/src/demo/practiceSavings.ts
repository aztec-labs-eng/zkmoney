import { deploymentOfTuples } from "@obsidion/core/oxide"
import type { PrimedReads } from "../app/pageChain"
import { DEMO_OXIDE_TUPLE } from "../dev/demoFixtures"

export const practiceShares = {
  ...DEMO_OXIDE_TUPLE,
  bridgeId: "brg-practice-shares",
  portal: `0x${"da".repeat(20)}`,
  token: `0x${"dc".repeat(20)}`,
  l2Token: `0x${"0a".repeat(32)}`,
}

export function practiceReads(now: number): PrimedReads {
  const feature = {
    id: "fea-practice-savings",
    project: "sky",
    bridges: { dai: DEMO_OXIDE_TUPLE.bridgeId!, sUsds: practiceShares.bridgeId },
    contracts: {
      skyEscrowFactory: `0x${"de".repeat(20)}`,
      skyWithdrawalExecutor: `0x${"df".repeat(20)}`,
    },
    variables: {},
  }
  const tuple = { ...DEMO_OXIDE_TUPLE, features: [...DEMO_OXIDE_TUPLE.features!, feature] }
  const deployment = deploymentOfTuples([tuple, practiceShares])
  return {
    tuple,
    deployment: { deployment, pinned: deployment.bridges[0]!, timestampMs: now },
    holdingPrice: {
      sharePrice: 10n ** 18n,
      shareDecimals: 18,
      shareSymbol: "sDAI",
      assetDecimals: 18,
      assetSymbol: "DAI",
      rate: 32n * 10n ** 15n,
      readAt: now,
    },
  }
}
