/** A deployment whose DAI bridge takes verified deposits, for tests of the verified rail. */
import type { Address } from "viem"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import { selectVerifiedRoutes } from "@obsidion/front-core/headless"

/** The one coin the verified route takes. */
export const VERIFIED_TOKEN = `0x${"d".repeat(40)}` as Address
const FEATURE = "fea-verified"
const PORTAL = `0x${"a9".repeat(20)}`
/** The features document's `verifiedDeposits` that names the deployment's verified feature. */
export const VERIFIED_PROFILE = { oxide: { verified: FEATURE }, domain: "zk.money" }
/** A deployment whose DAI bridge takes verified deposits. */
export const VERIFIED_DEPLOYMENT = pinnedOxideDeployment(
  {
    schemaVersion: "5",
    deployments: [
      {
        label: "sandbox",
        deployedAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        chainId: "31337",
        rollupVersion: "1",
        enclaveUrl: "http://localhost:5071/rpc",
        forwardingTable: `0x${"fb".repeat(20)}`,
        bridges: [
          {
            key: "dai",
            bridgeId: "brg-dai",
            token: VERIFIED_TOKEN,
            portal: PORTAL,
            l2Token: `0x${"1d".repeat(32)}`,
            verification: {
              depositAuth: `0x${"d1".repeat(32)}`,
              tiers: [
                {
                  tier: 0,
                  credentials: `0x${"0c".repeat(32)}`,
                  policyId: "0",
                  depositLimit: "50000000000000000000000",
                },
              ],
            },
          },
        ],
        features: {
          [FEATURE]: {
            project: "verified",
            bridges: { dai: "brg-dai" },
            contracts: {
              depositSIPAFactory: `0x${"5f".repeat(20)}`,
              depositSIPAFactoryImplementation: `0x${"5e".repeat(20)}`,
            },
          },
        },
      },
    ],
  },
  { portal: PORTAL },
)
export const VERIFIED_ROUTES = selectVerifiedRoutes(
  VERIFIED_DEPLOYMENT.deployment,
  VERIFIED_PROFILE,
)!
/** The verified deployment with its tier's limit at `limit`. */
export const tierAt = (limit: bigint) => {
  const { deployment } = VERIFIED_DEPLOYMENT
  const bridges = deployment.bridges.map((bridge) => {
    const { verification } = bridge.tuple
    const tiers = verification?.tiers.map((tier) => ({ ...tier, depositLimit: `${limit}` }))
    return { ...bridge, tuple: { ...bridge.tuple, verification: { ...verification, tiers } } }
  })
  return { ...VERIFIED_DEPLOYMENT, deployment: { ...deployment, bridges } }
}
