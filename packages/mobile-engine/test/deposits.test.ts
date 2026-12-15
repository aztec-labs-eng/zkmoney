import type { OxideEnvTuple } from "@obsidion/core/types"
import type { SipaDeposit } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { STUCK_SWEEP_MS } from "@obsidion/front-core/headless"
import { SIPA_POOL_MAX_AGE_MS } from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { parseUnits } from "viem"
import {
  admitSend,
  engineDeposit,
  onPinnedRoute,
  sendLimits,
  shownUnfunded,
} from "../src/app/deposits"

const DAI = 10n ** 18n
const NOW = 10 * STUCK_SWEEP_MS

const record = (over: Partial<SipaDeposit>) =>
  ({ sipaAddress: "0xABC", amountAtomic: "0", tokenSymbol: "DAI", ...over } as SipaDeposit)

describe("engineDeposit", () => {
  it("waits on a fresh address, and shows funds seen on L1 before a sweep as arriving", () => {
    expect(engineDeposit(record({ phase: "resolved" }), NOW)).toEqual({
      address: "0xabc",
      stage: "waiting",
    })
    expect(
      engineDeposit(record({ phase: "resolved", amountAtomic: (500n * DAI).toString() }), NOW),
    ).toMatchObject({
      stage: "arriving",
      sent: "$500",
    })
  })

  it("shows a wallet send as arriving from its hash, before L1 shows the funds", () => {
    expect(engineDeposit(record({ phase: "resolved" }), NOW, true).stage).toBe("arriving")
    expect(engineDeposit(record({ phase: "resolved", fundingTxHash: "0x1" }), NOW).stage).toBe(
      "arriving",
    )
  })

  it("credits the sent figure less the fee once the sweep names it", () => {
    const swept = { netAmount: String((4995n * DAI) / 10n), fee: String((5n * DAI) / 10n) }
    expect(engineDeposit(record({ phase: "pendingClaim", ...swept }), NOW)).toMatchObject({
      stage: "arriving",
      sent: "$500",
      fee: "$0.50",
      credited: "$499.50",
    })
    expect(engineDeposit(record({ phase: "claimed", ...swept }), NOW).stage).toBe("added")
  })

  it("is stuck once the sweep cannot go on, offering recovery once its key is known", () => {
    expect(
      engineDeposit(record({ phase: "recoverable", amountAtomic: DAI.toString() }), NOW),
    ).toEqual({
      address: "0xabc",
      stage: "stuck",
      sent: "$1",
    })
    const unsweepable = record({
      phase: "recoverable",
      amountAtomic: DAI.toString(),
      messageSecret: "0x1",
    })
    expect(engineDeposit(unsweepable, NOW)).toMatchObject({
      stage: "stuck",
      exit: { reason: "unsweepable" },
    })
  })

  it("offers no recovery for a registration's deposit, which the page does not recover", () => {
    const registration = record({
      phase: "recoverable",
      amountAtomic: DAI.toString(),
      messageSecret: "0x1",
      intent: "registration",
    })
    expect(engineDeposit(registration, NOW).exit).toBeUndefined()
  })

  it("is stuck once a sweep sits past its stuck time", () => {
    const sweeping = (startTime: number) =>
      record({ phase: "sweeping", amountAtomic: DAI.toString(), messageSecret: "0x1", startTime })
    expect(engineDeposit(sweeping(NOW - STUCK_SWEEP_MS + 1), NOW).stage).toBe("arriving")
    expect(engineDeposit(sweeping(NOW - STUCK_SWEEP_MS), NOW)).toMatchObject({
      stage: "stuck",
      exit: { reason: "stuck" },
    })
  })

  it("is recovering once its recovery is sent, and recovered once Ethereum confirms it", () => {
    const sent = { amountAtomic: DAI.toString(), recoveryTxHash: "0x2" } as const
    expect(engineDeposit(record({ phase: "recoverable", ...sent }), NOW).stage).toBe("recovering")
    expect(engineDeposit(record({ phase: "recovered", ...sent }), NOW).stage).toBe("recovered")
  })
})

describe("shownUnfunded", () => {
  const ME = "0xAcc"
  const now = SIPA_POOL_MAX_AGE_MS + 1_000
  const tuple = {
    rollupVersion: "7",
    sipaFactory: "0xF00",
    forwardingTable: "0xTable2",
  } as OxideEnvTuple
  const DAI_L1 = "0xDa1"
  const origin = {
    protocol: "account",
    rollupVersion: "7",
    sipaFactory: "0xf00",
    forwardingTable: "0xtable2",
  } as unknown as SipaDeposit["origin"]
  const shown = (sipaAddress: `0x${string}`, at: number, over: Partial<SipaDeposit> = {}) =>
    record({
      sipaAddress,
      phase: "broadcast",
      recipientL2Address: "0xacc",
      startTime: at,
      origin,
      broadcast: { kind: "deposit", shownAt: at } as SipaDeposit["broadcast"],
      ...over,
    })
  const pick = (records: SipaDeposit[]) => shownUnfunded(records, ME, now, tuple, DAI_L1)

  it("shows the last address the account saw again until funds reach it", () => {
    const records = [shown("0xold", 1_000_000), shown("0xnew", 2_000_000)]
    expect(pick(records)).toBe("0xnew")
    expect(pick([records[0]!, { ...records[1]!, amountAtomic: (5n * DAI).toString() }])).toBe(
      "0xold",
    )
  })

  it("passes over pooled, other accounts' and expired addresses", () => {
    expect(
      pick([
        shown("0xpool", 2_000, { broadcast: { kind: "pool" } as SipaDeposit["broadcast"] }),
        shown("0xother", 2_000, { recipientL2Address: "0xb0b" }),
        shown("0xexpired", 500),
      ]),
    ).toBeUndefined()
  })

  it("passes over an address whose route the pinned deployment no longer has", () => {
    const old = { ...origin!, forwardingTable: "0xtable1" } as SipaDeposit["origin"]
    expect(pick([shown("0xold", 2_000_000, { origin: old })])).toBeUndefined()
  })
})

describe("onPinnedRoute", () => {
  const tuple = { rollupVersion: "7", sipaFactory: "0xF00" } as OxideEnvTuple
  const legacy = record({
    origin: {
      protocol: "legacy-eoa",
      rollupVersion: "7",
      sipaFactory: "0xf00",
    } as unknown as SipaDeposit["origin"],
    tokenAddress: "0xDa1",
  })

  it("takes a legacy address only for the token it was derived for, on its rollup", () => {
    expect(onPinnedRoute(legacy, tuple, "0xda1")).toBe(true)
    expect(onPinnedRoute(legacy, tuple, "0xUsdc")).toBe(false)
    expect(onPinnedRoute(legacy, { ...tuple, rollupVersion: "8" }, "0xda1")).toBe(false)
  })

  const perType = {
    rollupVersion: "7",
    depositSIPAFactory: "0xDe9",
    registrationSIPAFactory: "0xBe9",
    forwardingTable: "0xAb1",
  } as OxideEnvTuple

  it("takes no legacy address on a deployment with a factory per type", () => {
    expect(onPinnedRoute(legacy, perType, "0xda1")).toBe(false)
  })

  it.each([
    ["through the deposit factory and the pinned table", {}, true],
    ["under another forwarding table", { forwardingTable: "0xAb0" }, false],
    ["through another type's factory", { sipaFactory: "0xbe9" }, false],
  ] as const)("keeps a per-type deposit %s on the route: %s", (_, over, onRoute) => {
    const deposit = record({
      origin: {
        protocol: "factory",
        sipaFactory: "0xde9",
        forwardingTable: "0xab1",
        ...over,
      } as unknown as SipaDeposit["origin"],
      tokenAddress: "0xDa1",
    })
    expect(onPinnedRoute(deposit, perType, "0xUsdc")).toBe(onRoute)
  })
})

describe("sendLimits", () => {
  const usdc = {
    address: "0x00000000000000000000000000000000000000a1",
    symbol: "USDC",
    decimals: 6,
    settlesIn: "0x00000000000000000000000000000000000000d1",
    swapped: true,
  } as const
  const tokens = { offered: [usdc] }
  const facts = { fee: "0.5", txAmountCap: 1_000n * DAI }

  it("names the least and most the portal admits", () => {
    const { min, max } = sendLimits(usdc, tokens, facts)
    const at = (atomic: bigint) => admitSend(usdc, tokens, facts, atomic).problem
    expect(at(parseUnits(min, 6))).toBeUndefined()
    expect(at(parseUnits(min, 6) - 1n)).toBe("minimum")
    expect(max).toBeDefined()
    expect(at(parseUnits(max!, 6))).toBeUndefined()
    expect(at(parseUnits(max!, 6) + 1n)).toBeDefined()
  })
})
