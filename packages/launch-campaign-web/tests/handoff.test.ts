import { describe, expect, it } from "vitest"
import { buildWalletHandoffUrl } from "../src/registration/handoff"

const BASE = "http://localhost:5173"

describe("buildWalletHandoffUrl", () => {
  it("always marks the passkey entry and encodes the handle", () => {
    expect(buildWalletHandoffUrl(BASE, "al ice", null, null)).toBe(
      `${BASE}/claim/al%20ice?entry=passkey`,
    )
  })

  it("carries the waiver, deadline, and passkey hints when known", () => {
    const url = new URL(
      buildWalletHandoffUrl(
        BASE,
        "alice",
        { handle: "alice", free: true, deadline: "1756000000" },
        { credentialId: "AbC_-", pubkeyHex: "9f".repeat(64) },
      ),
    )
    expect(Object.fromEntries(url.searchParams)).toEqual({
      entry: "passkey",
      fee: "waived",
      until: "1756000000",
      cred: "AbC_-",
      pk: "9f".repeat(64),
    })
  })

  it("omits what it does not know: no waiver, no deadline, no public key", () => {
    const url = new URL(
      buildWalletHandoffUrl(BASE, "alice", { handle: "alice", free: false }, { credentialId: "x" }),
    )
    expect(Object.fromEntries(url.searchParams)).toEqual({ entry: "passkey", cred: "x" })
  })
})
