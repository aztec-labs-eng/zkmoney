import { describe, expect, it, vi } from "vitest"

vi.mock("../../../src/utils/explorer", () => ({
  l1ExplorerTxUrl: (hash: string) => `https://l1.example/tx/${hash}`,
  l2ExplorerTxEffectsBase: () => "https://l2.example/tx/",
}))

import { bridgePhaseSubline } from "../../../src/platform/bridge/txDetail"

describe("bridgePhaseSubline (SIPA phases — the only bridge flow)", () => {
  it.each([
    ["resolved", "Awaiting funds..."],
    ["funding", "Waiting for L1 confirmation..."],
    ["funded", "Detecting funds..."],
    ["broadcast", "Detecting funds..."],
    ["sweeping", "Sweeping into Aztec..."],
    ["pendingClaim", "Claiming on Aztec..."],
  ] as const)("maps in-flight phase %s", (phase, expected) => {
    expect(bridgePhaseSubline(phase)).toBe(expected)
  })

  it.each([
    ["claimed", "Complete"],
    ["recovered", "Recovered"],
    ["recoverable", "Needs recovery"],
    ["failed", "Failed"],
  ] as const)("maps terminal/parked phase %s", (phase, expected) => {
    expect(bridgePhaseSubline(phase)).toBe(expected)
  })
})
