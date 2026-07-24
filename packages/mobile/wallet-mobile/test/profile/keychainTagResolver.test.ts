import { describe, it, expect, vi, afterEach } from "vitest"
import { AccountStorage } from "@obsidion/front-core"
import {
  PasskeyIdentityMapStore,
  type IPasskeyIdentityMapBackend,
} from "../../src/platform/passkey/PasskeyIdentityMapStore"
import { resolveKeychainTag } from "../../src/profile/keychainTagResolver"

class FakeBackend implements IPasskeyIdentityMapBackend {
  value: string | null = null
  async storePasskeyIdentityMap(json: string): Promise<void> {
    this.value = json
  }
  async loadPasskeyIdentityMap(): Promise<string | null> {
    return this.value
  }
}

function mockStore(): PasskeyIdentityMapStore {
  const store = new PasskeyIdentityMapStore(new FakeBackend())
  vi.spyOn(PasskeyIdentityMapStore, "get").mockReturnValue(store)
  return store
}

function mockCredential(credentialId?: string) {
  const getWebAuthnDataForCurrentAccount = vi.fn(async () =>
    credentialId ? { credentialId, pubkey: "" } : undefined,
  )
  vi.spyOn(AccountStorage, "get").mockReturnValue({
    getWebAuthnDataForCurrentAccount,
  } as unknown as AccountStorage)
  return getWebAuthnDataForCurrentAccount
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("resolveKeychainTag", () => {
  it("returns the direct address hit without consulting the account credential", async () => {
    const store = mockStore()
    const accountSpy = mockCredential("cred-1")
    await store.upsert("cred-1", { usertag: "alice", l2Address: "0xA1" })

    expect(await resolveKeychainTag("0xA1")).toBe("alice")
    expect(accountSpy).not.toHaveBeenCalled()
  })

  it("heals a migrated account: rebinds the active credential's entry and returns its tag", async () => {
    const store = mockStore()
    mockCredential("cred-1")
    await store.upsert("cred-1", { usertag: "alice", l2Address: "0xV4" })

    expect(await resolveKeychainTag("0xV5")).toBe("alice")
    expect((await store.lookup("cred-1"))?.l2Address).toBe("0xv5")
  })

  it("returns null without a credential and never adopts another entry's tag", async () => {
    const store = mockStore()
    mockCredential(undefined)
    await store.upsert("cred-other", { usertag: "bob", l2Address: "0xB4" })

    expect(await resolveKeychainTag("0xV5")).toBeNull()
    expect((await store.lookup("cred-other"))?.l2Address).toBe("0xb4")
  })

  it("aborts before the rebind write when the caller went stale mid-flight", async () => {
    const store = mockStore()
    mockCredential("cred-1")
    await store.upsert("cred-1", { usertag: "alice", l2Address: "0xV4" })

    expect(await resolveKeychainTag("0xV5", () => true)).toBeNull()
    expect((await store.lookup("cred-1"))?.l2Address).toBe("0xv4")
  })

  it("treats an empty-string tag on a direct hit as no tag (falls through to rebind, then null)", async () => {
    const store = mockStore()
    mockCredential("cred-1")
    await store.upsert("cred-1", { usertag: "", l2Address: "0xV5" })

    expect(await resolveKeychainTag("0xV5")).toBeNull()
  })
})
