/** The verified route a features document binds in the pinned deployment, from its manifest. */
import { describe, expect, it } from "vitest"
import { pinnedOxideDeployment, sipaGenerations } from "@obsidion/core/oxide"
import { verifiedSipaSet } from "../../../src/oxide/sipaRows"
import {
  selectVerifiedRoutes,
  type VerifiedDepositsProfile,
} from "../../../src/engine/verified/verifiedRoutes"

const l1 = (byte: string) => `0x${byte.repeat(20)}`
const l2 = (byte: string) => `0x${byte.repeat(32)}`
const DAI_PORTAL = l1("a1")
const TABLE = l1("fb")
const FACTORY = l1("5f")
const IMPLEMENTATION = l1("5e")
const FEATURE = "fea-verified-sandbox"
const PROFILE: VerifiedDepositsProfile = { oxide: { verified: FEATURE }, domain: "zk.money" }
const VERIFICATION = {
  depositAuth: l2("d1"),
  tiers: [
    { tier: 0, credentials: l2("c1"), policyId: "0", depositLimit: "20000000000000000000000" },
    { tier: 1, credentials: l2("c2"), policyId: "1", depositLimit: "50000000000000000000000" },
  ],
} as const
const [TIER_0, TIER_1] = VERIFICATION.tiers

const bridge = (key: string, portal: string, byte: string) => ({
  key,
  bridgeId: `brg-${key}-sandbox`,
  token: l1(byte),
  portal,
  l2Token: l2(byte),
})

/**
 * A deployment whose DAI bridge has a `verification` that lists `tiers` when `verified`, and the
 * feature binding it.
 */
function deployment({
  verified = true,
  tiers = VERIFICATION.tiers,
  feature = {},
  table = TABLE,
  revisions = [],
}: {
  verified?: boolean
  tiers?: readonly object[]
  feature?: object
  table?: string
  revisions?: readonly object[]
} = {}) {
  const verification = { ...VERIFICATION, tiers }
  const manifest = {
    schemaVersion: "5",
    deployments: [
      {
        label: "sandbox",
        deployedAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        chainId: "31337",
        rollupVersion: "1",
        enclaveUrl: "http://localhost:5071/rpc",
        forwardingTable: table,
        revisions,
        bridges: [
          { ...bridge("dai", DAI_PORTAL, "d0"), ...(verified && { verification }) },
          bridge("usdc", l1("b1"), "e0"),
        ],
        features: {
          [FEATURE]: {
            project: "verified",
            bridges: { dai: "brg-dai-sandbox" },
            contracts: {
              depositSIPAFactory: FACTORY,
              depositSIPAFactoryImplementation: IMPLEMENTATION,
            },
            ...feature,
          },
        },
      },
    ],
  }
  return pinnedOxideDeployment(manifest, { portal: DAI_PORTAL }).deployment
}

describe("selectVerifiedRoutes", () => {
  it("routes to the bound bridge and its tier 0, on the deployment's own table", () => {
    const route = selectVerifiedRoutes(deployment(), PROFILE)
    expect(route).toMatchObject({
      bridge: {
        portal: DAI_PORTAL,
        verification: { depositAuth: VERIFICATION.depositAuth, ...TIER_0 },
      },
      sipaFactory: FACTORY,
      depositImplementation: IMPLEMENTATION,
      forwardingTable: TABLE,
    })
  })

  it("keeps the factory a redeploy replaced as an earlier set of the verified one", () => {
    const [factory, implementation] = [l1("4f"), l1("4e")]
    const contracts = {
      depositSIPAFactory: factory,
      depositSIPAFactoryImplementation: implementation,
    }
    const revisions = [
      { updatedAt: "2026-11-01T00:00:00.000Z", features: { [FEATURE]: { contracts } } },
    ]
    const route = selectVerifiedRoutes(deployment({ revisions }), PROFILE)!

    expect(sipaGenerations(verifiedSipaSet(route.bridge.tuple, route))).toEqual([
      expect.objectContaining({ depositSIPAFactory: FACTORY }),
      {
        depositSIPAFactory: factory,
        depositSIPAImplementation: implementation,
        forwardingTable: TABLE,
      },
    ])
  })

  it.each<[string, ReturnType<typeof deployment>, VerifiedDepositsProfile | undefined]>([
    ["the feature is off", deployment(), undefined],
    [
      "the deployment lists no such Oxide feature",
      deployment(),
      { ...PROFILE, oxide: { verified: "gone" } },
    ],
    ["the bound bridge has no verification", deployment({ verified: false }), PROFILE],
    [
      "the Oxide feature is another project's",
      deployment({ feature: { project: "swap" } }),
      PROFILE,
    ],
    [
      "the Oxide feature names no implementation",
      deployment({ feature: { contracts: { depositSIPAFactory: FACTORY } } }),
      PROFILE,
    ],
    ["the forwarding table is the zero address", deployment({ table: l1("00") }), PROFILE],
    ["the forwarding table is no address", deployment({ table: "0xtable" }), PROFILE],
    ["the bound bridge has no tier 0", deployment({ tiers: [TIER_1] }), PROFILE],
  ])("is null when %s", (_, pinned, profile) => {
    expect(selectVerifiedRoutes(pinned, profile)).toBeNull()
  })
})
