import { describe, expect, it } from "vitest"
import {
  encodeAddAuthKey,
  encodeExecuteBatch,
  getAuthKeys,
  getUserOpHash,
  signK1UserOpHash,
} from "@oxide/l1-contracts"

// Smoke: confirms the Vitest alias resolves the built @oxide/l1-contracts (and
// its @aztec/viem deps) so the a1 onboarding hook + tests can import the oxide
// encoders without a mobile-workspace install.
describe("@oxide/l1-contracts resolution (mobile vitest)", () => {
  it("encodes an executeBatch call to hex", () => {
    const data = encodeExecuteBatch([
      { target: "0x1111111111111111111111111111111111111111", value: 0n, data: "0xabcd" },
    ])
    expect(typeof data).toBe("string")
    expect(data.startsWith("0x")).toBe(true)
    expect(data.length).toBeGreaterThan(2)
  })

  it("exports the k1-era symbols the registration flow + L1 reader depend on", () => {
    // A missing export here means the vendored oxide pin didn't propagate to the mobile bundle.
    for (const fn of [encodeAddAuthKey, signK1UserOpHash, getUserOpHash, getAuthKeys]) {
      expect(typeof fn).toBe("function")
    }
    expect(encodeAddAuthKey({ qx: `0x${"11".repeat(32)}`, qy: `0x${"22".repeat(32)}` }, "0x").startsWith("0x")).toBe(
      true,
    )
  })
})
