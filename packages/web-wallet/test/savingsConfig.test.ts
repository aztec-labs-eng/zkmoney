// @vitest-environment node
import { describe, expect, it } from "vitest"
import { Network, type OxideEnvTuple } from "@obsidion/core/types"
import {
  resolveSavingsLive,
  savingsConfigFromProfile,
  validateSavingsDeployments,
} from "../src/config/savingsConfig"

const a = `0x${"11".repeat(20)}` as const
const b = `0x${"22".repeat(20)}` as const
const factory = `0x${"33".repeat(20)}` as const
const mainPin = {
  portal: a,
  manifestUrl: "https://main.example/manifest.json",
  expectedGitSha: "a".repeat(40),
}
const tuple = (portal: string, token: string): OxideEnvTuple =>
  ({
    portal,
    l2Token: token,
    chainId: "11155111",
    rollupVersion: "42",
    skyEscrowFactory: factory,
  } as OxideEnvTuple)

describe("Savings configuration", () => {
  it("does not infer Savings from Main when the profile has no asset", () => {
    expect(savingsConfigFromProfile(mainPin)).toBeUndefined()
    expect(savingsConfigFromProfile(mainPin, { portal: b })?.profile).toEqual({
      portal: b,
      manifestUrl: mainPin.manifestUrl,
      expectedGitSha: undefined,
    })
  })
  it("keeps an asset's separate manifest and SHA pin", () => {
    const asset = {
      portal: b,
      manifestUrl: "https://sky.example/manifest.json",
      expectedGitSha: "b".repeat(40),
    }
    expect(savingsConfigFromProfile(mainPin, asset)?.profile).toEqual(asset)
    expect(() => savingsConfigFromProfile(mainPin, { portal: a })).toThrow(/different portals/)
  })
  it("refuses production, sandbox and mixed mock/live builds", () => {
    const env = { VITE_SAVINGS_LIVE: "true" }
    expect(resolveSavingsLive(env, Network.TESTNET)).toBe(true)
    expect(resolveSavingsLive({}, Network.TESTNET)).toBe(false)
    expect(() => resolveSavingsLive(env, Network.MAINNET)).toThrow(/testnet/)
    expect(() => resolveSavingsLive(env, Network.SANDBOX)).toThrow(/testnet/)
    expect(() =>
      resolveSavingsLive({ ...env, VITE_EARN_MOCK_RAIL: "true" }, Network.TESTNET),
    ).toThrow(/either/)
  })
  it("refuses cross-chain, cross-rollup and duplicate deployments", () => {
    const main = tuple(a, "main")
    const savings = tuple(b, "savings")
    expect(validateSavingsDeployments(main, savings, 11155111, "42")).toBe(factory)
    expect(() =>
      validateSavingsDeployments(main, { ...savings, chainId: "1" }, 11155111, "42"),
    ).toThrow(/chain and rollup/)
    expect(() => validateSavingsDeployments(main, savings, 11155111, "43")).toThrow(
      /chain and rollup/,
    )
    expect(() =>
      validateSavingsDeployments(main, { ...savings, l2Token: "main" }, 11155111, "42"),
    ).toThrow(/distinct/)
  })
  it("rejects conflicting or missing factory pins", () => {
    const main = tuple(a, "main")
    const savings = tuple(b, "savings")
    expect(() => validateSavingsDeployments(main, savings, 11155111, "42", b)).toThrow(/disagree/)
    expect(() =>
      validateSavingsDeployments(
        { ...main, skyEscrowFactory: undefined },
        { ...savings, skyEscrowFactory: undefined },
        11155111,
        "42",
      ),
    ).toThrow(/missing/)
  })
})
