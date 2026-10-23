/**
 * Which FPCs a fund run touches and how much it bridges: the slot's own set at the deploy's floats,
 * or exactly the recipients the operator named.
 */
import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import { planFundRun, type SlotFpcs } from "../src/fundPlan.js"
import {
  CLAIM_FPC_MIN_BALANCE,
  FPC_FEE_JUICE_AMOUNT,
  FPC_MIN_BALANCE,
  TESTNET_CLAIM_FPC_FEE_JUICE_AMOUNT,
} from "../src/deployEnv.js"

const addr = (byte: string) => `0x${byte.repeat(64)}`
const slot: SlotFpcs = { sponsorFpc: addr("a"), claimFpc: addr("b"), passwordFpc: addr("c") }
const FJ = 10n ** 18n

describe("planFundRun without recipients", () => {
  it("keeps the slot's FPCs at the deploy's floats on testnet", () => {
    const plan = planFundRun({ network: Network.TESTNET, slot })
    expect(plan.refuel).toEqual({
      alias: "passwordFPC",
      address: addr("c"),
      threshold: FPC_MIN_BALANCE,
      amount: FPC_FEE_JUICE_AMOUNT,
    })
    expect(plan.fund).toEqual([
      {
        alias: "claimFpc",
        address: addr("b"),
        threshold: CLAIM_FPC_MIN_BALANCE,
        amount: TESTNET_CLAIM_FPC_FEE_JUICE_AMOUNT,
      },
      {
        alias: "sponsorFPC",
        address: addr("a"),
        threshold: FPC_MIN_BALANCE,
        amount: FPC_FEE_JUICE_AMOUNT,
      },
    ])
  })

  it("never funds the drainable sponsorFPC on mainnet", () => {
    const plan = planFundRun({ network: Network.MAINNET, slot })
    expect(plan.fund.map((t) => t.alias)).toEqual(["claimFpc"])
  })

  it("has no refuel target when the slot pays through sponsorship", () => {
    const plan = planFundRun({
      network: Network.SANDBOX,
      slot: { ...slot, passwordFpc: undefined },
    })
    expect(plan.refuel).toBeUndefined()
    expect(plan.fund.map((t) => t.alias)).toEqual(["claimFpc", "sponsorFPC"])
  })

  it("needs the ClaimFPC pin, since the slot's set includes it", () => {
    expect(() =>
      planFundRun({ network: Network.TESTNET, slot: { ...slot, claimFpc: undefined } }),
    ).toThrow(/OXIDE_MANIFEST_URL/)
  })

  it("applies the run's overrides to every target", () => {
    const plan = planFundRun({
      network: Network.TESTNET,
      slot,
      amount: 5n * FJ,
      threshold: 1n * FJ,
    })
    for (const target of [plan.refuel!, ...plan.fund]) {
      expect(target.amount).toBe(5n * FJ)
      expect(target.threshold).toBe(1n * FJ)
    }
  })
})

describe("planFundRun with recipients", () => {
  it("funds exactly the named FPCs, recognising the slot's own", () => {
    const other = addr("d")
    const plan = planFundRun({
      network: Network.TESTNET,
      slot,
      recipients: [other, addr("b"), addr("c")],
    })
    expect(plan.refuel?.address).toBe(addr("c"))
    expect(plan.fund.map((t) => [t.alias, t.address])).toEqual([
      [other, other],
      ["claimFpc", addr("b")],
    ])
    expect(plan.fund[0]).toMatchObject({ threshold: FPC_MIN_BALANCE, amount: FPC_FEE_JUICE_AMOUNT })
    expect(plan.fund[1]).toMatchObject({
      threshold: CLAIM_FPC_MIN_BALANCE,
      amount: TESTNET_CLAIM_FPC_FEE_JUICE_AMOUNT,
    })
  })

  it("does not need the ClaimFPC pin", () => {
    const plan = planFundRun({
      network: Network.TESTNET,
      slot: { ...slot, claimFpc: undefined },
      recipients: [addr("d")],
    })
    expect(plan.fund).toHaveLength(1)
  })

  it("matches addresses case-insensitively and drops duplicates", () => {
    const plan = planFundRun({
      network: Network.TESTNET,
      slot,
      recipients: [addr("A"), addr("a"), addr("B").toUpperCase().replace("0X", "0x")],
    })
    expect(plan.fund.map((t) => t.alias)).toEqual(["sponsorFPC", "claimFpc"])
  })

  it("refuses the slot's sponsorFPC on mainnet even when named", () => {
    expect(() => planFundRun({ network: Network.MAINNET, slot, recipients: [addr("a")] })).toThrow(
      /mainnet deliberately leaves unfunded/,
    )
  })

  it("refuses anything but a 32-byte address", () => {
    expect(() => planFundRun({ network: Network.TESTNET, slot, recipients: ["0x1234"] })).toThrow(
      /not a 32-byte Aztec address/,
    )
  })

  it("refuses a zero amount and a negative threshold", () => {
    expect(() => planFundRun({ network: Network.TESTNET, slot, amount: 0n })).toThrow(/positive/)
    expect(() => planFundRun({ network: Network.TESTNET, slot, threshold: -1n })).toThrow(
      /negative/,
    )
  })
})
