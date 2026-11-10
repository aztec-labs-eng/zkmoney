// @vitest-environment node
// The Savings line prices the holding it shows, so shares of an unlisted holding can leave.
import { describe, expect, it } from "vitest"
import type { DeploymentHoldings, OxideBridge, SkyEscrowHolding } from "@obsidion/core/oxide"
import type { BalanceEntry, RecordSet } from "@obsidion/front-core"
import { selectSavingsLine } from "../../../src/features/savings/savingsLine"
import type { SavingsPrice } from "../../../src/session/pageChain"

const SCOPE = "sandbox:0xacc"
const WAD = 10n ** 18n

const bridge = (byte: string) => ({ portal: `0x${byte.repeat(20)}` } as OxideBridge)
const sky = (id: string, byte: string): SkyEscrowHolding => ({
  id,
  kind: "yield",
  rail: "skyEscrow",
  l2Token: `0x${byte.repeat(32)}`,
  base: bridge("d1"),
  held: bridge(byte),
  terms: "erc4626",
  conversion: "DaiUsds",
  escrow: { factory: `0x${"fa".repeat(20)}`, withdrawalExecutor: `0x${"e5".repeat(20)}` },
})
const LISTED = sky("fea-sky-new", "b1")
const HELD = sky("fea-sky-old", "b2")
const deployment: DeploymentHoldings = { holdings: [LISTED, HELD], rejected: [] }
const price = (holding: SkyEscrowHolding, sharePrice: bigint): SavingsPrice => ({
  sharePrice,
  shareDecimals: 18,
  readAt: 1,
  holding,
})
const balances: RecordSet<BalanceEntry> = {
  records: [{ scope: SCOPE, token: HELD.l2Token, atomic: 10n * WAD, readAt: 1 }],
  loaded: true,
  failed: false,
}
const ready = <T>(value: T) => ({ status: "ready", value, refreshing: false } as const)

describe("selectSavingsLine", () => {
  it("values an unlisted holding's shares at that holding's price, not the profile's", () => {
    const prices = ready([price(LISTED, 2n * WAD), price(HELD, (11n * WAD) / 10n)])
    const line = selectSavingsLine([], ready(deployment), prices, balances, SCOPE, [], [])
    expect(line.line).toMatchObject({ id: HELD.id, exitOnly: true })
    expect(line.position).toMatchObject({ shares: 10n * WAD, value: 11n * WAD })
  })

  it("keeps valuing the shares, with no rate, at a price kept through a failed re-read", () => {
    const kept = { ...ready([price(HELD, (11n * WAD) / 10n)]), error: new Error("rpc down") }
    const line = selectSavingsLine([], ready(deployment), kept, balances, SCOPE, [], [])
    expect(line.position).toMatchObject({ shares: 10n * WAD, value: 11n * WAD })
    expect(line.position?.rate).toBeUndefined()
  })
})
