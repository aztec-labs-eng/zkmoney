import { describe, expect, it } from "vitest"
import { burnArgs, computeMaxFee, FAST_FINALITY, FORWARD_HOOK, type CctpFeeTier } from "../src/lib/cctp"

const tiers: CctpFeeTier[] = [
  { finalityThreshold: 1000, minimumFee: 1.3, forwardFee: { low: "50000", med: "57543", high: "70000" } },
  { finalityThreshold: 2000, minimumFee: 0, forwardFee: { low: "50000", med: "57543", high: "70000" } },
]

describe("cctp", () => {
  it("the forwarding hook is `cctp-forward`, version 0, right padded to 32 bytes", () => {
    // Verbatim from developers.circle.com/cctp/howtos/transfer-usdc-with-forwarding-service.
    expect(FORWARD_HOOK).toBe("0x636374702d666f72776172640000000000000000000000000000000000000000")
  })

  it("maxFee is the fast protocol fee rounded up plus the medium forwarding fee", () => {
    // 10 USDC at 1.3 bps = 1300 subunits; + 57543 forwarding.
    expect(computeMaxFee(10_000_000n, tiers)).toBe(58_843n)
    // Standard transfer pays no protocol fee.
    expect(computeMaxFee(10_000_000n, tiers, 2000)).toBe(57_543n)
    // Rounds up: 1 USDC at 1.3 bps = 130 exactly; 1.000001 USDC rounds 130.00013 up to 131.
    expect(computeMaxFee(1_000_001n, tiers)).toBe(131n + 57_543n)
  })

  it("refuses to quote a finality tier Circle did not return", () => {
    expect(() => computeMaxFee(1n, tiers, 500)).toThrow(/no tier/)
  })

  it("burn args target Ethereum, pad the recipient, allow any caller, and carry the hook", () => {
    const args = burnArgs({
      amount: 250_000_000n,
      mintRecipient: "0x1111111111111111111111111111111111111111",
      burnToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      maxFee: 60_000n,
    })
    expect(args[0]).toBe(250_000_000n)
    expect(args[1]).toBe(0)
    expect(args[2]).toBe("0x0000000000000000000000001111111111111111111111111111111111111111")
    expect(args[3]).toBe("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913")
    expect(args[4]).toBe("0x0000000000000000000000000000000000000000000000000000000000000000")
    expect(args[5]).toBe(60_000n)
    expect(args[6]).toBe(FAST_FINALITY)
    expect(args[7]).toBe(FORWARD_HOOK)
  })
})
