// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest"
import { WebAlphaAuthService } from "../src/platform/auth/WebAlphaAuthService"
import { setActiveCredentialId } from "../src/platform/storage/activeStorage"
import { FakePasskeyCeremony, MemoryStorage } from "./support/fakePasskeyCeremony"

function laptop(laptopHints?: null) {
  const ceremony = new FakePasskeyCeremony({ route: "cross-device" })
  const service = new WebAlphaAuthService({
    storage: new MemoryStorage(),
    rpId: "localhost",
    ceremony,
    posture: () => "laptop",
    ...(laptopHints === null ? { laptopHints: null } : {}),
  })
  return { service, ceremony }
}

describe("recoverPasskey requests", () => {
  it("names the recorded root by default and leaves the list open for the chooser", async () => {
    const { service, ceremony } = laptop()
    const created = await service.createPasskey("@alice")
    await service.recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: "0xabc",
      pubkey: created.pubkey,
      prfSlot: created.prfSlot,
      isMskRoot: true,
    })
    await service.recoverPasskey()
    expect(ceremony.asserts.at(-1)).toEqual([created.credentialId])
    await service.recoverPasskey({ discover: true })
    expect(ceremony.asserts.at(-1)).toBeUndefined()
    await service.recoverPasskey({ credentialId: created.credentialId })
    expect(ceremony.asserts.at(-1)).toEqual([created.credentialId])
  })
})

describe("typed session errors", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("unlock without a record for the active credential is a NoPasskeySessionError", async () => {
    const map = new Map<string, string>()
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    })
    const { service } = laptop()
    setActiveCredentialId("nobody")
    await expect(service.unlock(async () => "0x1")).rejects.toMatchObject({
      name: "NoPasskeySessionError",
    })
  })
})

describe("probePhoneReach on the service", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("is unknown under the e2e seam and answers the browser otherwise", async () => {
    vi.stubGlobal("navigator", {
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    })
    vi.stubGlobal("PublicKeyCredential", {
      getClientCapabilities: () => Promise.resolve({ hybridTransport: false }),
    })
    expect(await laptop(null).service.probePhoneReach()).toBe("unknown")
    expect(await laptop().service.probePhoneReach()).toBe("no-hybrid")
  })
})
