import { describe, it, expect } from "vitest"
import type { IStorageAdapter } from "@obsidion/front-core"
import { hydrateCurrentWalletIdentity } from "../../src/profile/currentWalletIdentity"
import { UserProfileStorage } from "../../src/profile/UserProfileStorage"

class MemoryAdapter implements IStorageAdapter {
  private map = new Map<string, string>()
  async getItem(key: string): Promise<string | null> {
    return this.map.get(key) ?? null
  }
  async setItem(key: string, value: string): Promise<void> {
    this.map.set(key, value)
  }
  async removeItem(key: string): Promise<void> {
    this.map.delete(key)
  }
}

// UserProfileStorage.get() keeps a per-address registry, so each test uses a
// unique address to stay isolated.
function freshProfileStorage(l2Address: string): UserProfileStorage {
  return UserProfileStorage.get(l2Address, new MemoryAdapter())
}

describe("hydrateCurrentWalletIdentity keychain fallback", () => {
  it("uses the keychain resolver when the local profile has no tag", async () => {
    const l2Address = "0xk1"
    const identity = await hydrateCurrentWalletIdentity({
      l2Address,
      storage: freshProfileStorage(l2Address),
      keychainTagResolver: async () => "alice",
    })
    expect(identity.tag).toBe("alice")
  })

  it("lands tag-less when the keychain has no entry (the keychain is the last resort)", async () => {
    const l2Address = "0xk2"
    const identity = await hydrateCurrentWalletIdentity({
      l2Address,
      storage: freshProfileStorage(l2Address),
      keychainTagResolver: async () => null,
    })
    expect(identity.tag).toBe("")
  })

  it("lands tag-less (no crash) when the keychain resolver throws", async () => {
    const l2Address = "0xk3"
    const identity = await hydrateCurrentWalletIdentity({
      l2Address,
      storage: freshProfileStorage(l2Address),
      keychainTagResolver: async () => {
        throw new Error("keychain unavailable")
      },
    })
    expect(identity.tag).toBe("")
  })

  it("persists the keychain-recovered tag to profile storage", async () => {
    const l2Address = "0xk4"
    const storage = freshProfileStorage(l2Address)
    await hydrateCurrentWalletIdentity({
      l2Address,
      storage,
      keychainTagResolver: async () => "alice",
    })
    expect(storage.get().tag).toBe("alice")
  })
})
