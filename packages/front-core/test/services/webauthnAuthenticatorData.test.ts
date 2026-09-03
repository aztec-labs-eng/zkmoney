import { describe, expect, it } from "vitest"
import { parseAuthenticatorDataFlags } from "../../src/core/services/webauthnAuthenticatorData"

function authData(flags: number, length = 37): Uint8Array {
  const buf = new Uint8Array(length)
  buf[32] = flags
  return buf
}

describe("parseAuthenticatorDataFlags", () => {
  it("reads BE and BS from a minimal buffer", () => {
    // UP | UV | BE | BS
    const flags = parseAuthenticatorDataFlags(authData(0x1d))
    expect(flags).toEqual({
      backupEligible: true,
      backupState: true,
      attestedCredentialData: false,
    })
  })

  it("distinguishes eligible-but-not-yet-backed-up from backed-up", () => {
    expect(parseAuthenticatorDataFlags(authData(0x0d))).toMatchObject({
      backupEligible: true,
      backupState: false,
    })
    expect(parseAuthenticatorDataFlags(authData(0x05))).toMatchObject({
      backupEligible: false,
      backupState: false,
    })
  })

  it("reports attested credential data on a registration response", () => {
    expect(parseAuthenticatorDataFlags(authData(0x5d, 80)).attestedCredentialData).toBe(true)
  })

  it("throws on a buffer that cannot carry the flags", () => {
    expect(() => parseAuthenticatorDataFlags(new Uint8Array(36))).toThrow(/36 bytes/)
  })
})
