import { describe, expect, it } from "vitest"
import {
  UNSUPPORTED_PASSKEY_AAGUIDS,
  unsupportedProviderFor,
} from "../src/policy/passkeyProviders.js"

const BANNED = {
  aaguid: "0f0f0f0f-0f0f-0f0f-0f0f-0f0f0f0f0f0f",
  name: "Fixture Vault",
  source: "test",
}

describe("unsupportedProviderFor", () => {
  it("matches case-insensitively and ignores an absent id", () => {
    expect(unsupportedProviderFor(BANNED.aaguid.toUpperCase(), [BANNED])).toBe(BANNED)
    expect(unsupportedProviderFor(undefined, [BANNED])).toBeUndefined()
    expect(unsupportedProviderFor("11111111-1111-1111-1111-111111111111", [BANNED])).toBeUndefined()
  })

  it("every shipped entry carries its evidence", () => {
    for (const entry of UNSUPPORTED_PASSKEY_AAGUIDS) {
      expect(entry.aaguid).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
      expect(entry.source.length).toBeGreaterThan(10)
    }
  })
})
