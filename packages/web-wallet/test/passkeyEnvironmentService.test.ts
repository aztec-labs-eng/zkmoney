// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest"
import { lastPasskeyEnvironment } from "../src/platform/auth/passkeyEnvironment"
import { WebAlphaAuthService } from "../src/platform/auth/WebAlphaAuthService"
import { WebPasskeyIdentityMap } from "../src/platform/auth/WebPasskeyIdentityMap"
import { FakePasskeyCeremony, MemoryStorage } from "./support/fakePasskeyCeremony"

const ICLOUD = "fbfc3007-154e-4ecc-8c0b-6e020557d7bd"

function stubBrowser() {
  const map = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  })
  vi.stubGlobal("navigator", {
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  })
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("passkey environment collection in the auth service", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("records the manager id on the create result and in the environment record", async () => {
    stubBrowser()
    const ceremony = new FakePasskeyCeremony({ route: "cross-device", aaguid: ICLOUD })
    const service = new WebAlphaAuthService({
      storage: new MemoryStorage(),
      rpId: "localhost",
      ceremony,
      posture: () => "laptop",
    })
    const created = await service.createPasskey("@alice")
    await flush()
    expect(created.prfAaguid).toBe(ICLOUD)
    expect(lastPasskeyEnvironment()).toEqual({
      aaguid: ICLOUD,
      osFamily: "macos",
      osVersionReported: "10.15.7",
      browserFamily: "safari",
      browserVersionReported: "26.0",
      posture: "laptop",
    })
  })

  it("an unlock takes the manager id from the credential's record, or reports unknown", async () => {
    stubBrowser()
    const ceremony = new FakePasskeyCeremony({ route: "cross-device", aaguid: ICLOUD })
    const service = new WebAlphaAuthService({
      storage: new MemoryStorage(),
      rpId: "localhost",
      ceremony,
      posture: () => "laptop",
    })
    const created = await service.createPasskey("@alice")
    await service.recoverPasskey(created.credentialId)
    await flush()
    expect(lastPasskeyEnvironment()?.aaguid).toBe("unknown")

    await service.recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: "0xabc",
      pubkey: created.pubkey,
      prfSlot: created.prfSlot,
      prfAaguid: created.prfAaguid,
      isMskRoot: true,
    })
    await service.recoverPasskey(created.credentialId)
    await flush()
    expect(lastPasskeyEnvironment()?.aaguid).toBe(ICLOUD)
  })

  it("the identity-map record carries the manager id the way mobile records it", async () => {
    stubBrowser()
    const storage = new MemoryStorage()
    const ceremony = new FakePasskeyCeremony({ route: "cross-device", aaguid: ICLOUD })
    const service = new WebAlphaAuthService({
      storage,
      rpId: "localhost",
      ceremony,
      posture: () => "laptop",
    })
    const created = await service.createPasskey("@alice")
    await service.recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: "0xabc",
      pubkey: created.pubkey,
      prfSlot: created.prfSlot,
      prfAaguid: created.prfAaguid,
      isMskRoot: true,
    })
    const record = await new WebPasskeyIdentityMap(storage, "localhost").get(created.credentialId)
    expect(record?.prfAaguid).toBe(ICLOUD)
  })

  it("a ceremony the route refuses is still recorded", async () => {
    stubBrowser()
    const ceremony = new FakePasskeyCeremony({ route: "local", aaguid: ICLOUD })
    const service = new WebAlphaAuthService({
      storage: new MemoryStorage(),
      rpId: "localhost",
      ceremony,
      posture: () => "laptop",
    })
    await expect(service.createPasskey("@alice")).rejects.toMatchObject({
      name: "PhoneRequiredError",
    })
    await flush()
    expect(lastPasskeyEnvironment()).toMatchObject({ aaguid: ICLOUD, posture: "laptop" })
  })
})
