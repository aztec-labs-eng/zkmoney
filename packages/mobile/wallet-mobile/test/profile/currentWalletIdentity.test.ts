import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  hydrateCurrentWalletIdentity,
  loadCurrentWalletIdentity,
  recordCurrentWalletIdentityTag,
} from "../../src/profile/currentWalletIdentity"
import { UserProfileStorage } from "../../src/profile/UserProfileStorage"
import { InMemoryStorage } from "../helpers/InMemoryStorage"

const L2 = "0xabc123"

describe("current-wallet identity", () => {
  beforeEach(() => {
    UserProfileStorage.__clearRegistry()
  })

  it("loads the current tag directly from local profile storage", async () => {
    const adapter = new InMemoryStorage()
    const storage = UserProfileStorage.get(L2, adapter)
    await storage.load()
    await storage.save({ tag: "Alice" })

    const identity = await loadCurrentWalletIdentity({ l2Address: L2, storage })

    expect(identity).toEqual({
      tag: "alice",
      handle: "@alice",
      name: "Alice",
      l2Address: "0xabc123",
    })
  })

  it("does not consult the keychain when local storage already has a tag", async () => {
    const adapter = new InMemoryStorage()
    const storage = UserProfileStorage.get(L2, adapter)
    await storage.load()
    await storage.save({ tag: "alice" })
    const keychainTagResolver = vi.fn(async () => "newtag")

    const identity = await hydrateCurrentWalletIdentity({
      l2Address: L2,
      storage,
      keychainTagResolver,
    })

    expect(identity).toMatchObject({ tag: "alice", handle: "@alice" })
    expect(keychainTagResolver).not.toHaveBeenCalled()
    expect(storage.get().tag).toBe("alice")
  })

  it("lands tag-less on a total miss — no network fallback exists", async () => {
    // The gateway resolveOwner leg is gone with the ens-gateway cutover: the
    // Registry stores only the one-way nameHash, so nothing can reverse an
    // address to its tag. Local + keychain miss → tag-less identity (the
    // profile re-enter/verify affordance is the recovery path).
    const adapter = new InMemoryStorage()
    const storage = UserProfileStorage.get(L2, adapter)

    const identity = await hydrateCurrentWalletIdentity({
      l2Address: L2,
      storage,
      keychainTagResolver: async () => null,
    })

    expect(identity).toMatchObject({ tag: "", handle: "", name: "You", l2Address: "0xabc123" })
    expect(storage.get().tag).toBeUndefined()
  })

  it("records a claimed/recovered tag in local profile storage", async () => {
    const adapter = new InMemoryStorage()
    const storage = UserProfileStorage.get(L2, adapter)

    const identity = await recordCurrentWalletIdentityTag({
      l2Address: L2,
      tag: "Alice",
      storage,
    })

    expect(identity).toMatchObject({ tag: "alice", handle: "@alice" })
    await expect(loadCurrentWalletIdentity({ l2Address: L2, storage })).resolves.toMatchObject({
      tag: "alice",
      handle: "@alice",
    })
  })
})
