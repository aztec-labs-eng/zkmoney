import { beforeEach, describe, expect, it, vi } from "vitest"
import type { TagService } from "@obsidion/front-core"

import {
  hydrateCurrentWalletIdentity,
  loadCurrentWalletIdentity,
  recordCurrentWalletIdentityTag,
} from "../../src/profile/currentWalletIdentity"
import { UserProfileStorage } from "../../src/profile/UserProfileStorage"
import { InMemoryStorage } from "../helpers/InMemoryStorage"

const L2 = "0xabc123"

function ownerResolver(
  impl: () => Promise<{ tag: string | null; xmtpAddress?: string | null }>,
): Pick<TagService, "resolveOwner"> {
  return { resolveOwner: vi.fn(impl) }
}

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

  it("does not hit the gateway when local storage already has a tag", async () => {
    const adapter = new InMemoryStorage()
    const storage = UserProfileStorage.get(L2, adapter)
    await storage.load()
    await storage.save({ tag: "alice" })
    const tagService = ownerResolver(async () => ({ tag: "newtag" }))

    const identity = await hydrateCurrentWalletIdentity({ l2Address: L2, storage, tagService })

    expect(identity).toMatchObject({ tag: "alice", handle: "@alice" })
    expect(tagService.resolveOwner).not.toHaveBeenCalled()
    expect(storage.get().tag).toBe("alice")
  })

  it("hydrates a missing local tag from the gateway and saves it", async () => {
    const adapter = new InMemoryStorage()
    const storage = UserProfileStorage.get(L2, adapter)
    const tagService = ownerResolver(async () => ({ tag: "@Alice.zk.money" }))

    const identity = await hydrateCurrentWalletIdentity({ l2Address: L2, storage, tagService })

    expect(identity).toMatchObject({
      tag: "alice",
      handle: "@alice",
      name: "Alice",
    })
    expect(tagService.resolveOwner).toHaveBeenCalledWith("0xabc123")
    expect(storage.get().tag).toBe("alice")
  })

  it("leaves identity empty when local storage and gateway have no tag", async () => {
    const adapter = new InMemoryStorage()
    const storage = UserProfileStorage.get(L2, adapter)
    const tagService = ownerResolver(async () => ({ tag: null }))

    const identity = await hydrateCurrentWalletIdentity({ l2Address: L2, storage, tagService })

    expect(identity).toMatchObject({ tag: "", handle: "", name: "You", l2Address: "0xabc123" })
    expect(storage.get().tag).toBeUndefined()
  })

  it("records a successful gateway mutation in local profile storage", async () => {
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
