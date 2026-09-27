import { describe, expect, it } from "vitest"
import {
  canCancelAt,
  formatClaimCountdown,
  isPaylinkNotYetClaimable,
  withExpiry,
} from "../src/features/paylink/claimWindow"
import type { PaymentLink } from "../src/features/paylink/types"

describe("withExpiry", () => {
  const link = (over: Partial<PaymentLink> = {}): PaymentLink => ({
    url: "",
    fragment: "",
    flavor: "direct",
    status: "unclaimed",
    claimableUntil: 100,
    ...over,
  })
  const status = (l: PaymentLink, now?: number) => withExpiry(l, now).status

  it("is open through until_claimable and while the tip or window is unknown", () => {
    expect(status(link(), 100)).toBe("unclaimed")
    expect(status(link(), 101)).toBe("expired")
    expect(status(link())).toBe("unclaimed")
    expect(status(link({ claimableUntil: undefined }), 101)).toBe("unclaimed")
  })

  it("leaves a spent link spent", () => {
    expect(status(link({ status: "claimed" }), 101)).toBe("claimed")
  })
})

describe("isPaylinkNotYetClaimable", () => {
  it("is false until both timestamps are known", () => {
    expect(isPaylinkNotYetClaimable(undefined, 100)).toBe(false)
    expect(isPaylinkNotYetClaimable(100, undefined)).toBe(false)
    expect(isPaylinkNotYetClaimable(undefined, undefined)).toBe(false)
  })

  it("is true until from_claimable plus the proving margin, false from there", () => {
    expect(isPaylinkNotYetClaimable(100, 99)).toBe(true)
    expect(isPaylinkNotYetClaimable(100, 100)).toBe(true)
    expect(isPaylinkNotYetClaimable(100, 129)).toBe(true)
    expect(isPaylinkNotYetClaimable(100, 130)).toBe(false)
    expect(isPaylinkNotYetClaimable(100, 131)).toBe(false)
  })
})

describe("canCancelAt", () => {
  it("closes the cancel offer a proving margin before from_claimable", () => {
    expect(canCancelAt(1000, 969)).toBe(true)
    expect(canCancelAt(1000, 970)).toBe(false)
    expect(canCancelAt(1000, 1000)).toBe(false)
  })
})

describe("formatClaimCountdown", () => {
  it("renders m:ss under an hour", () => {
    expect(formatClaimCountdown(0)).toBe("0:00")
    expect(formatClaimCountdown(5)).toBe("0:05")
    expect(formatClaimCountdown(100)).toBe("1:40")
  })

  it("renders h:mm:ss once an hour has elapsed", () => {
    expect(formatClaimCountdown(3661)).toBe("1:01:01")
  })

  it("clamps negative remaining to zero", () => {
    expect(formatClaimCountdown(-12)).toBe("0:00")
  })
})
