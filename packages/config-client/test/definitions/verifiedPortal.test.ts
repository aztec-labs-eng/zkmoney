/** The verifiedPortal feature's payload and the verified bridge it binds. Mock addresses throughout. */
import { describe, expect, it } from "vitest"
import type { OxideDeployment, OxideVerifiedBridge } from "@obsidion/core/oxide"
import { parseFeaturesDocument, verifiedPortalRoutes } from "../../src/index.js"

const MOCK_FACTORY = `0x${"b1".repeat(20)}`
const MOCK_TABLE = `0x${"b2".repeat(20)}`
const MOCK_IMPLEMENTATION = `0x${"b3".repeat(20)}`
const PLAIN_TABLE = `0x${"b4".repeat(20)}`

function document(verifiedPortal: object) {
  return {
    schemaVersion: "1",
    profileId: "mock-v1",
    network: "testnet",
    features: {
      verifiedPortal: { oxide: { verified: "mock-verified-feature" }, ...verifiedPortal },
    },
  }
}

const bridge = (id: string) => ({
  id,
  underlying: "0x01",
  token: "0x01",
  portal: "0x02",
  l2Token: "0x03",
  tuple: {} as OxideDeployment["bridges"][number]["tuple"],
})

const deployment: OxideDeployment = {
  label: "mock",
  rollupVersion: "1",
  forwardingTable: PLAIN_TABLE,
  bridges: [bridge("mock-plain-bridge")],
  verifiedBridges: [
    { ...bridge("mock-verified-bridge"), verification: {} as OxideVerifiedBridge["verification"] },
  ],
  features: ["mock-verified-bridge", "mock-plain-bridge"].map((verified) => ({
    id: verified === "mock-verified-bridge" ? "mock-verified-feature" : "mock-plain-feature",
    project: "verified",
    contracts: {
      depositSIPAFactory: MOCK_FACTORY,
      forwardingTable: MOCK_TABLE,
      depositSIPAImplementation: MOCK_IMPLEMENTATION,
    },
    bridges: { verified },
    variables: {},
  })),
}

describe("the verifiedPortal feature", () => {
  it("reads the request's service domain and dev mode, and refuses a domain that is a URL", () => {
    const { verifiedPortal } = parseFeaturesDocument(
      document({ domain: "zk.money", devMode: true }),
    ).features
    expect(verifiedPortal).toMatchObject({ domain: "zk.money", devMode: true })
    expect(() => parseFeaturesDocument(document({ domain: "https://zk.money" }))).toThrow(/domain/)
  })

  it.each<[string, string, { bridge: string; table: string } | undefined]>([
    [
      "a verified bridge",
      "mock-verified-feature",
      { bridge: "mock-verified-bridge", table: MOCK_TABLE },
    ],
    ["a plain bridge", "mock-plain-feature", undefined],
    ["nothing the deployment lists", "mock-gone", undefined],
  ])("routes deposits only through an Oxide feature that binds %s", (_, verified, routed) => {
    const portal = parseFeaturesDocument(document({ domain: "zk.money" })).features.verifiedPortal!
    const routes = verifiedPortalRoutes({ ...portal, oxide: { verified } }, deployment)
    expect(
      routes && { bridge: routes.bridge.id, table: routes.sipaGeneration.forwardingTable },
    ).toEqual(routed)
  })
})
