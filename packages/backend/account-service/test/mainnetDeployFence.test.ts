/**
 * The fence keeps deploy-and-fund.local from CREATE-deploying on mainnet, where the recorded
 * factory is authoritative — including flag combinations, since the factory-only branch runs
 * before the other modes are reconciled.
 */
import { describe, expect, it } from "vitest"
import { refusesMainnetDeploy } from "../src/mainnetDeployFence.js"

const MAINNET = 1n
const SEPOLIA = 11155111n

const modes = (
  over: Partial<{ factoryOnly: boolean; fundOnly: boolean; verify: boolean }> = {},
) => ({
  factoryOnly: false,
  fundOnly: false,
  verify: false,
  ...over,
})

describe("refusesMainnetDeploy", () => {
  it.each([
    ["the default deploy mode", modes()],
    ["--factory-only", modes({ factoryOnly: true })],
    ["--factory-only combined with --fund-only", modes({ factoryOnly: true, fundOnly: true })],
    ["--factory-only combined with --verify", modes({ factoryOnly: true, verify: true })],
  ])("refuses %s on mainnet", (_label, flags) => {
    expect(refusesMainnetDeploy(MAINNET, flags)).toBe(true)
  })

  it.each([
    ["--fund-only", modes({ fundOnly: true })],
    ["--verify", modes({ verify: true })],
  ])("allows %s on mainnet (no CREATE, no factory write)", (_label, flags) => {
    expect(refusesMainnetDeploy(MAINNET, flags)).toBe(false)
  })

  it("never fires off mainnet", () => {
    expect(refusesMainnetDeploy(SEPOLIA, modes({ factoryOnly: true }))).toBe(false)
    expect(refusesMainnetDeploy(31337n, modes())).toBe(false)
  })
})
