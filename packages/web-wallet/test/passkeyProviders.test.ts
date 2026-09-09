// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  UNSUPPORTED_PASSKEY_AAGUIDS,
  unsupportedProviderFor,
} from "../src/platform/auth/passkeyProviders"
import { WebAlphaAuthService } from "../src/platform/auth/WebAlphaAuthService"
import {
  FakePasskeyCeremony,
  type FakeCeremonyOptions,
  MemoryStorage,
} from "./support/fakePasskeyCeremony"

const BANNED = {
  aaguid: "0f0f0f0f-0f0f-0f0f-0f0f-0f0f0f0f0f0f",
  name: "Fixture Vault",
  source: "test",
}

function laptop(fake: FakeCeremonyOptions) {
  const ceremony = new FakePasskeyCeremony({ route: "cross-device", ...fake })
  const service = new WebAlphaAuthService({
    storage: new MemoryStorage(),
    rpId: "localhost",
    ceremony,
    posture: () => "laptop",
    unsupportedProviders: [BANNED],
  })
  return { service, ceremony }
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

describe("creation refuses a denylisted manager", () => {
  it("names the manager, records nothing, and issues no follow-up assertion", async () => {
    const { service, ceremony } = laptop({ aaguid: BANNED.aaguid })
    await expect(service.createPasskey("@alice")).rejects.toMatchObject({
      name: "UnsupportedProviderError",
      providerName: "Fixture Vault",
    })
    expect(ceremony.assertRequests).toHaveLength(0)
    expect(await service.rootCredentialId()).toBeUndefined()
  })

  it("refuses before the chained assertion even when creation returned no key material", async () => {
    const { service, ceremony } = laptop({ aaguid: BANNED.aaguid, prfAtCreate: false })
    await expect(service.createPasskey("@alice")).rejects.toMatchObject({
      name: "UnsupportedProviderError",
    })
    expect(ceremony.assertRequests).toHaveLength(0)
  })

  it("lets an unknown id and an absent id through to the capability gates", async () => {
    const known = laptop({ aaguid: "22222222-2222-2222-2222-222222222222" })
    await expect(known.service.createPasskey("@alice")).resolves.toMatchObject({
      prfAaguid: "22222222-2222-2222-2222-222222222222",
    })
    const absent = laptop({})
    await expect(absent.service.createPasskey("@alice")).resolves.toMatchObject({
      prfAaguid: undefined,
    })
  })
})
