// @vitest-environment node
import { Fr } from "@aztec/aztec.js/fields"
import { deriveXmtpSigner } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"

// Fixed fixture MSK (a valid BN254 field element). The golden values pin the derivation both
// platforms share; if either side's path changes, this fixture breaks before a device does.
const FIXTURE_SECRET = "0x1d2e6d495f21b28eb37e21e0dbbbd45dc18ed2eb2785be076d1c1d18c9c0efbb"

// deriveXmtpSigner(secret) with the fixture, pinned. Mobile (`createXmtpSignerFromSecret`) and web
// (`WebXmtpClient`) both derive via `Fr.toBigInt()`.
const GOLDEN_ADDRESS = "0xB5347429F7C89dfA3018A5b1385cc728D9de3dF2"

describe("XMTP identity parity (mobile Fr→bigint path vs web path)", () => {
  const fr = Fr.fromString(FIXTURE_SECRET)

  it("derives the pinned golden address from the fixture secret", () => {
    expect(deriveXmtpSigner(fr.toBigInt()).address).toBe(GOLDEN_ADDRESS)
  })

  it("bigint and hex secret forms derive byte-identical material", () => {
    const viaBigInt = deriveXmtpSigner(fr.toBigInt())
    const viaHex = deriveXmtpSigner(fr.toString() as `0x${string}`)
    expect(viaHex.address).toBe(viaBigInt.address)
    expect(Buffer.from(viaHex.privateKey).toString("hex")).toBe(
      Buffer.from(viaBigInt.privateKey).toString("hex"),
    )
  })
})
