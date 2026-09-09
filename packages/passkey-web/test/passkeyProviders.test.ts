import {
  APPLE_ICLOUD_AAGUID,
  GPM_AAGUID,
  ONEPASSWORD_AAGUID,
  SECURITY_KEY_AAGUIDS,
  ZERO_AAGUID,
} from "@obsidion/core/constants"
import { describe, expect, it } from "vitest"
import {
  CHROMIUM_VIRTUAL_AUTHENTICATOR_AAGUID,
  PASSKEY_MANAGER_AAGUIDS,
  providerAllowed,
  providerNameFor,
  refusalKindFor,
} from "../src/policy/passkeyProviders.js"

const BITWARDEN = "d548826e-79b4-db40-a3d8-11116f7e8349"
const UNMEASURED = "0f0f0f0f-0f0f-0f0f-0f0f-0f0f0f0f0f0f"
const A_KEY = [...SECURITY_KEY_AAGUIDS][0]!

describe("providerAllowed", () => {
  it("admits every measured manager to a phone passkey", () => {
    for (const id of [APPLE_ICLOUD_AAGUID, GPM_AAGUID, ONEPASSWORD_AAGUID]) {
      expect(providerAllowed(id, false)).toBe(true)
    }
    expect(providerAllowed(APPLE_ICLOUD_AAGUID.toUpperCase(), false)).toBe(true)
  })

  it("admits every measured security key to a key", () => {
    for (const id of SECURITY_KEY_AAGUIDS) expect(providerAllowed(id, true)).toBe(true)
  })

  it("admits an absent or all-zero id to either class", () => {
    for (const securityKey of [true, false]) {
      expect(providerAllowed(undefined, securityKey)).toBe(true)
      expect(providerAllowed(ZERO_AAGUID, securityKey)).toBe(true)
    }
  })

  it("refuses an id that contradicts the class that answered", () => {
    // A manager id on a hardware key, or a key's id on a phone passkey: one of the two is lying.
    expect(providerAllowed(GPM_AAGUID, true)).toBe(false)
    expect(providerAllowed(A_KEY, false)).toBe(false)
  })

  it("refuses an unmeasured provider to either class", () => {
    for (const securityKey of [true, false]) {
      expect(providerAllowed(BITWARDEN, securityKey)).toBe(false)
      expect(providerAllowed(UNMEASURED, securityKey)).toBe(false)
    }
  })

  it("admits an id the caller lists on top of the measured set", () => {
    const extra = [CHROMIUM_VIRTUAL_AUTHENTICATOR_AAGUID]
    expect(providerAllowed(CHROMIUM_VIRTUAL_AUTHENTICATOR_AAGUID, false)).toBe(false)
    expect(providerAllowed(CHROMIUM_VIRTUAL_AUTHENTICATOR_AAGUID, false, extra)).toBe(true)
    expect(providerAllowed(CHROMIUM_VIRTUAL_AUTHENTICATOR_AAGUID, true, extra)).toBe(true)
    expect(providerAllowed(UNMEASURED, false, extra)).toBe(false)
    // Ids arrive from a parser that emits lowercase, but a caller's list is hand-written.
    expect(providerAllowed(UNMEASURED, false, [UNMEASURED.toUpperCase()])).toBe(true)
  })
})

describe("refusalKindFor", () => {
  it("follows the class when the class is certain", () => {
    expect(refusalKindFor(undefined, true)).toBe("security-key")
    expect(refusalKindFor(BITWARDEN, false)).toBe("manager")
  })

  it("follows the id when a key was named but its transports were withheld", () => {
    // Classed as a phone (no transports) but the orphan is on the key, so the key's advice wins.
    expect(refusalKindFor(A_KEY, false)).toBe("security-key")
    expect(refusalKindFor(A_KEY.toUpperCase(), false)).toBe("security-key")
  })
})

describe("providerNameFor", () => {
  it("names a provider it knows, so a refusal can say which", () => {
    expect(providerNameFor(BITWARDEN)).toBe("Bitwarden")
    expect(providerNameFor(GPM_AAGUID)).toBe("Google Password Manager")
  })

  it("never invents a name for an id it does not know, nor for zeros", () => {
    expect(providerNameFor(UNMEASURED)).toBeUndefined()
    expect(providerNameFor(ZERO_AAGUID)).toBeUndefined()
    expect(providerNameFor(undefined)).toBeUndefined()
  })

  it("can name everything it admits", () => {
    for (const id of [...PASSKEY_MANAGER_AAGUIDS, ...SECURITY_KEY_AAGUIDS]) {
      expect(providerNameFor(id)).toBeTruthy()
    }
  })
})
