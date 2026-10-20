import { describe, expect, it, vi } from "vitest"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import {
  resolveSkySavings,
  savingsSourceExecutor,
  skyBridgesOfFactory,
} from "../../../src/core/services/savings/savingsDeployment"

const DAI = "0x00000000000000000000000000000000000000d1"
const SUSDS = "0x00000000000000000000000000000000000000d2"
const MAIN_PORTAL = "0x00000000000000000000000000000000000000aa"
const SAVINGS_PORTAL = "0x00000000000000000000000000000000000000bb"
const FACTORY = "0x00000000000000000000000000000000000000fa"
const SKY_EXECUTOR = "0x00000000000000000000000000000000000000e5"
const l1 = (byte: string) => `0x${byte.repeat(20)}`
const l2 = (byte: string) => `0x${byte.repeat(32)}`

const bridge = (key: string, token: string, portal: string, byte: string) => ({
  key,
  bridgeId: `brg-${key}-sandbox`,
  token,
  underlying: token,
  portal,
  l2Token: l2(byte),
  plainWithdrawalExecutor: l1(`e${byte[1]}`),
  withdrawalSubsidy: l1(`c${byte[1]}`),
})

const SKY_FEATURE = {
  "fea-sky-sandbox": {
    project: "sky",
    bridges: { sUsds: "brg-susds-sandbox", dai: "brg-dai-sandbox" },
    contracts: { skyWithdrawalExecutor: SKY_EXECUTOR, skyEscrowFactory: FACTORY },
  },
}

/** The sandbox's one deployment: sUSDS, then DAI, the fee token. */
function manifest(extra: Record<string, unknown>) {
  return {
    schemaVersion: "5",
    deployments: [
      {
        label: "sandbox",
        deployedAt: "2026-10-20T00:00:00.000Z",
        updatedAt: "2026-10-20T00:00:00.000Z",
        chainId: "31337",
        rollupVersion: "1",
        enclaveUrl: "http://localhost:5071/rpc",
        feeToken: DAI,
        ...extra,
        bridges: [
          bridge("susds", SUSDS, SAVINGS_PORTAL, "a2"),
          bridge("dai", DAI, MAIN_PORTAL, "a1"),
        ],
      },
    ],
  }
}

const deploymentOf = (doc: unknown) =>
  pinnedOxideDeployment(doc, { portal: MAIN_PORTAL }).deployment

/** A factory that moves DAI and sUSDS; any other read fails the test. */
const factoryClient = () => ({
  readContract: vi.fn(
    async ({ address, functionName }: { address: string; functionName: string }) => {
      expect(address).toBe(FACTORY)
      if (functionName === "DAI") return DAI
      if (functionName === "SUSDS") return SUSDS
      throw new Error(`unexpected read ${functionName}`)
    },
  ),
})

describe("resolveSkySavings", () => {
  it("pairs the bridges the Sky feature binds by role, with its factory and executor, and reads nothing", async () => {
    const client = factoryClient()

    const sky = await resolveSkySavings(client, deploymentOf(manifest({ features: SKY_FEATURE })))

    expect(sky?.deployments.main.portal).toBe(MAIN_PORTAL)
    expect(sky?.deployments.savings.portal).toBe(SAVINGS_PORTAL)
    expect(sky?.deployments.skyExecutor).toBe(SKY_EXECUTOR)
    expect(sky?.factory).toEqual({ address: FACTORY, dai: DAI, sUsds: SUSDS })
    expect(client.readContract).not.toHaveBeenCalled()
  })

  it("prefers the feature over a factory published beside the deployment's fields", async () => {
    const doc = manifest({ features: SKY_FEATURE, skyEscrowFactory: l1("0f") })

    const sky = await resolveSkySavings(factoryClient(), deploymentOf(doc))

    expect(sky?.factory.address).toBe(FACTORY)
  })

  it("falls back to the deployment's factory, pairing the rows of the tokens it moves", async () => {
    const client = factoryClient()

    const sky = await resolveSkySavings(
      client,
      deploymentOf(manifest({ skyEscrowFactory: FACTORY })),
    )

    expect(sky?.deployments.main.portal).toBe(MAIN_PORTAL)
    expect(sky?.deployments.savings.portal).toBe(SAVINGS_PORTAL)
    expect(sky?.deployments.skyExecutor).toBe(sky?.deployments.savings.plainWithdrawalExecutor)
    expect(sky?.factory).toEqual({ address: FACTORY, dai: DAI, sUsds: SUSDS })
  })

  it("finds no Savings on a deployment that names neither", async () => {
    await expect(
      resolveSkySavings(factoryClient(), deploymentOf(manifest({}))),
    ).resolves.toBeUndefined()
  })

  it("refuses a feature that binds no DAI bridge of the deployment", async () => {
    const feature = {
      "fea-sky-sandbox": {
        ...SKY_FEATURE["fea-sky-sandbox"],
        bridges: { sUsds: "brg-susds-sandbox" },
      },
    }

    await expect(
      resolveSkySavings(factoryClient(), deploymentOf(manifest({ features: feature }))),
    ).rejects.toThrow(/binds no dai bridge of deployment sandbox/)
  })

  it("refuses a feature that lists no executor", async () => {
    const feature = {
      "fea-sky-sandbox": {
        ...SKY_FEATURE["fea-sky-sandbox"],
        contracts: { skyEscrowFactory: FACTORY },
      },
    }

    await expect(
      resolveSkySavings(factoryClient(), deploymentOf(manifest({ features: feature }))),
    ).rejects.toThrow(/skyWithdrawalExecutor/)
  })

  it("refuses a fallback factory that moves tokens of no bridge", async () => {
    const client = { readContract: vi.fn(async () => l1("77")) }

    await expect(
      resolveSkySavings(client, deploymentOf(manifest({ skyEscrowFactory: FACTORY }))),
    ).rejects.toThrow(/not tokens of deployment sandbox/)
  })
})

describe("savingsSourceExecutor", () => {
  it("is Main's plain executor for a move in and the Sky executor for a move out", async () => {
    const sky = await resolveSkySavings(
      factoryClient(),
      deploymentOf(manifest({ features: SKY_FEATURE })),
    )
    const deployments = sky!.deployments

    expect(savingsSourceExecutor(deployments, "in")).toBe(deployments.main.plainWithdrawalExecutor)
    expect(savingsSourceExecutor(deployments, "out")).toBe(SKY_EXECUTOR)
  })
})

describe("skyBridgesOfFactory", () => {
  it("finds the bridges of the feature that lists a factory, in any case", () => {
    const deployments = [deploymentOf(manifest({ features: SKY_FEATURE }))]

    const bridges = skyBridgesOfFactory(deployments, FACTORY.toUpperCase().replace("0X", "0x"))

    expect(bridges?.main.portal).toBe(MAIN_PORTAL)
    expect(bridges?.savings.portal).toBe(SAVINGS_PORTAL)
    expect(skyBridgesOfFactory(deployments, l1("0f"))).toBeUndefined()
  })
})
