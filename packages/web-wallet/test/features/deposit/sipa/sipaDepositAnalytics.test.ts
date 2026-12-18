import { describe, expect, it } from "vitest"
import type { SipaDeposit } from "@obsidion/front-core"
import {
  createClaimSweepReporter,
  createSyncFailureReporter,
  sweptAssets,
} from "@obsidion/wallet-features/flows/deposit/sipaTasks"

function record(over: Partial<SipaDeposit>): SipaDeposit {
  return {
    sipaAddress: "0xaaaa",
    recipientL2Address: "0x1",
    messageSecret: "0x2",
    recipientHash: "0x3",
    recoveryAddress: "0x4",
    l1ChainId: 31337,
    amount: "5",
    tokenSymbol: "DAI",
    phase: "claimed",
    startTime: 1_000,
    endTime: 61_000,
    ...over,
  } as SipaDeposit
}

describe("createClaimSweepReporter", () => {
  const SINCE = 100_000
  // record() settles at endTime 61_000 — before SINCE, so it is history.
  const history = record({ sipaAddress: "0xhistory" })
  const settledNow = record({ sipaAddress: "0xnew", startTime: SINCE, endTime: SINCE + 5_000 })

  it("reports a claim that settles after `since`, exactly once", () => {
    const report = createClaimSweepReporter(SINCE)
    expect(report([history, record({ sipaAddress: "0xpending", phase: "pendingClaim" })])).toEqual(
      [],
    )
    expect(report([history, settledNow]).map((r) => r.sipaAddress)).toEqual(["0xnew"])
    expect(report([history, settledNow])).toEqual([])
  })

  it("re-reports nothing on a remount", () => {
    createClaimSweepReporter(SINCE)([history, settledNow])
    // A later mount sees both as already settled.
    expect(createClaimSweepReporter(SINCE + 10_000)([history, settledNow])).toEqual([])
  })

  it("treats a claimed record with no endTime as history", () => {
    const report = createClaimSweepReporter(SINCE)
    expect(report([record({ sipaAddress: "0xnoend", endTime: undefined })])).toEqual([])
  })
})

describe("sweptAssets", () => {
  const ETH_PORTAL = "0x00000000000000000000000000000000000000E7"
  const DAI_PORTAL = "0x00000000000000000000000000000000000000da"
  const holdings = [{ id: "eth", held: { portal: ETH_PORTAL } }]
  const sweep = (portal?: string) =>
    ({ portal, netAmount: "1" } as NonNullable<SipaDeposit["sweeps"]>[number])

  it.each([
    [
      "a sweep onto an investing asset's portal, whatever its case",
      [ETH_PORTAL.toLowerCase()],
      ["eth"],
    ],
    ["a sweep onto another portal", [DAI_PORTAL], ["main"]],
    ["a sweep saved before rows, with no portal", [undefined], ["main"]],
    ["sweeps onto both, each balance once", [DAI_PORTAL, ETH_PORTAL, DAI_PORTAL], ["main", "eth"]],
    ["no sweep, such as a direct deposit", [], ["main"]],
  ])("names %s", (_, portals, assets) => {
    expect(sweptAssets({ sweeps: portals.map(sweep) }, holdings)).toEqual(assets)
  })
})

describe("createSyncFailureReporter", () => {
  it("reports a run of failing syncs once, and again once a clean sync comes between", () => {
    const report = createSyncFailureReporter()
    expect([1, 1, 1, 0, 2].map(report)).toEqual([true, false, false, false, true])
  })
})
