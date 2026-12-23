/** The verifiedDeposits feature's payload and the bridge its role binds. Mock addresses only. */
import { describe, expect, it } from "vitest"
import type { OxideDeployment } from "@obsidion/core/oxide"
import type { OxideEnvTuple, OxideVerification } from "@obsidion/core/types"
import { parseFeaturesDocument, resolveFeatureRoles } from "../../src/index.js"

const MOCK_FACTORY = `0x${"b1".repeat(20)}`
const MOCK_IMPLEMENTATION = `0x${"b3".repeat(20)}`

function document(verifiedDeposits: object) {
  return {
    schemaVersion: "1",
    profileId: "mock-v1",
    network: "testnet",
    features: {
      verifiedDeposits: { oxide: { verified: "mock-verified-feature" }, ...verifiedDeposits },
    },
  }
}

const deployment = (verification?: OxideVerification): OxideDeployment => ({
  label: "mock",
  rollupVersion: "1",
  bridges: [
    {
      id: "mock-dai-bridge",
      underlying: "0x01",
      token: "0x01",
      portal: "0x02",
      l2Token: "0x03",
      tuple: { verification } as OxideEnvTuple,
    },
  ],
  features: [
    {
      id: "mock-verified-feature",
      project: "verified",
      contracts: {
        depositSIPAFactory: MOCK_FACTORY,
        depositSIPAFactoryImplementation: MOCK_IMPLEMENTATION,
      },
      bridges: { dai: "mock-dai-bridge" },
      variables: {},
    },
  ],
})

describe("the verifiedDeposits feature", () => {
  it("reads the request's service domain and dev mode, and refuses a domain that is a URL", () => {
    const { verifiedDeposits } = parseFeaturesDocument(
      document({ domain: "zk.money", devMode: true }),
    ).features
    expect(verifiedDeposits).toMatchObject({ domain: "zk.money", devMode: true })
    expect(() => parseFeaturesDocument(document({ domain: "https://zk.money" }))).toThrow(/domain/)
  })

  it.each<[string, OxideVerification | undefined, string | undefined]>([
    [
      "a bridge with verification",
      {
        depositAuth: `0x${"d1".repeat(32)}`,
        tiers: [
          {
            tier: 0,
            credentials: `0x${"c1".repeat(32)}`,
            policyId: "0",
            depositLimit: "20000000000000000000000",
          },
        ],
      },
      undefined,
    ],
    ["a bridge with no verification", undefined, "role.missingVerification"],
  ])("turns on only when its role binds %s", (_, verification, problem) => {
    const { features, problems } = resolveFeatureRoles(
      parseFeaturesDocument(document({ domain: "zk.money" })).features,
      deployment(verification),
    )
    expect(features.verifiedDeposits?.oxide.verified.id).toBe(
      problem ? undefined : "mock-verified-feature",
    )
    expect(problems.map((p) => p.code)).toEqual(problem ? [problem] : [])
  })
})
