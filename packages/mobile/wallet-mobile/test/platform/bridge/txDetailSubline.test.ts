import { describe, expect, it, vi } from "vitest"

vi.mock("../../../src/utils/explorer", () => ({
  l1ExplorerTxUrl: (hash: string) => `https://l1.example/tx/${hash}`,
  l2ExplorerTxEffectsBase: () => "https://l2.example/tx/",
}))

import { bridgePhaseSubline } from "../../../src/platform/bridge/txDetail"

describe("bridgePhaseSubline", () => {
  it.each([
    ["l1_pending", "Waiting for L1 confirmation..."],
    ["detecting", "Detecting funds..."],
    ["sweeping", "Sweeping into Aztec..."],
    ["claiming", "Claiming on Aztec..."],
    ["stalled", "Bridge stalled, retrying..."],
  ] as const)("maps deposit phase %s", (phase, expected) => {
    expect(bridgePhaseSubline(phase)).toBe(expected)
  })

  it.each([
    ["submitting", "Submitting to Aztec..."],
    ["l2_mined", "Awaiting proof..."],
    ["awaiting_proven", "Awaiting proof..."],
    ["finalizing_l1", "Finalizing on L1..."],
  ] as const)("maps withdrawal phase %s", (phase, expected) => {
    expect(bridgePhaseSubline(phase)).toBe(expected)
  })

  it.each([
    ["done", "Complete"],
    ["failed", "Failed"],
  ] as const)("maps terminal phase %s", (phase, expected) => {
    expect(bridgePhaseSubline(phase)).toBe(expected)
  })
})
