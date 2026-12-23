import { deploymentOfTuples, type PinnedOxideDeployment } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

const FEATURE = "fea-verified-capture"

/** The features document's `verifiedDeposits`, naming the Oxide feature below. */
export const VERIFIED_PROFILE = { oxide: { verified: FEATURE }, domain: "capture.invalid" }

/** The demo's bridge with a verification and the Oxide feature that binds it for verified deposits. */
export const verifiedTuple = (tuple: OxideEnvTuple): OxideEnvTuple => ({
  ...tuple,
  verification: {
    // L2 addresses are field elements, so each leads with a small byte.
    depositAuth: `0x0d${"d1".repeat(31)}`,
    // The wallet takes tier 0, so a bridge without it has no verified route.
    tiers: [
      {
        tier: 0,
        credentials: `0x0c${"c1".repeat(31)}`,
        policyId: "0",
        depositLimit: "50000000000000000000000",
      },
    ],
  },
  features: [
    ...(tuple.features ?? []),
    {
      id: FEATURE,
      project: "verified",
      bridges: { dai: tuple.bridgeId! },
      contracts: {
        depositSIPAFactory: "0x5e5f000000000000000000000000000000000fac",
        depositSIPAFactoryImplementation: "0x5e5f000000000000000000000000000000000e0e",
      },
      variables: {},
    },
  ],
})

/** The deployment of {@link verifiedTuple}'s bridge. */
export function verifiedDeployment(tuple: OxideEnvTuple): PinnedOxideDeployment {
  const deployment = deploymentOfTuples([verifiedTuple(tuple)])
  return { deployment, pinned: deployment.bridges[0]!, timestampMs: 0 }
}
