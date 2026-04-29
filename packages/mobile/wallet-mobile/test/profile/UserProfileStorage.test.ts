import { beforeEach, describe, expect, it, vi } from "vitest"
import { UserProfileStorage } from "../../src/profile/UserProfileStorage"
import { DEFAULT_PERSISTED_USER_PROFILE } from "../../src/profile/types"
import { InMemoryStorage } from "../helpers/InMemoryStorage"

const L2 = "0xabc123"

beforeEach(() => {
  UserProfileStorage.__clearRegistry()
})

describe("UserProfileStorage", () => {
  it("load() with no prior writes returns defaults and emits 'loaded' once", async () => {
    const adapter = new InMemoryStorage()
    const storage = UserProfileStorage.get(L2, adapter)
    const loaded = vi.fn()
    storage.onLoaded(loaded)

    await storage.load()

    expect(storage.get()).toEqual(DEFAULT_PERSISTED_USER_PROFILE)
    expect(loaded).toHaveBeenCalledTimes(1)
    expect(loaded).toHaveBeenCalledWith(DEFAULT_PERSISTED_USER_PROFILE)
  })

  it("save() merges partial, persists to adapter, emits 'changed'", async () => {
    const adapter = new InMemoryStorage()
    const storage = UserProfileStorage.get(L2, adapter)
    await storage.load()

    const changed = vi.fn()
    storage.onChanged(changed)

    await storage.save({ discoverable: true })

    expect(storage.get().discoverable).toBe(true)
    expect(storage.get().notificationsEnabled).toBe(false)
    expect(changed).toHaveBeenCalledTimes(1)

    const raw = adapter.raw("obsidion_user_profile_0xabc123")
    expect(raw).toBeDefined()
    expect(JSON.parse(raw!)).toMatchObject({ discoverable: true, notificationsEnabled: false })
  })

  it("second load() on the same instance returns persisted state + re-emits 'loaded'", async () => {
    const adapter = new InMemoryStorage()
    const storage = UserProfileStorage.get(L2, adapter)
    await storage.load()
    await storage.save({ tag: "prvmoney" })

    const loaded = vi.fn()
    storage.onLoaded(loaded)

    await storage.load()

    expect(loaded).toHaveBeenCalledTimes(1)
    expect(storage.get().tag).toBe("prvmoney")
  })

  it("cold-start blank trap: late subscriber sees loaded state via onLoaded() replay", async () => {
    const adapter = new InMemoryStorage()
    const storage = UserProfileStorage.get(L2, adapter)
    await storage.load()

    const latecomer = vi.fn()
    storage.onLoaded(latecomer)

    expect(latecomer).toHaveBeenCalledTimes(1)
    expect(latecomer).toHaveBeenCalledWith(DEFAULT_PERSISTED_USER_PROFILE)
  })

  it("account rotation: different l2Address produces a distinct instance with default state", async () => {
    const adapterA = new InMemoryStorage()
    const adapterB = new InMemoryStorage()

    const a = UserProfileStorage.get("0xaaa", adapterA)
    await a.load()
    await a.save({ tag: "alice" })

    const b = UserProfileStorage.get("0xbbb", adapterB)
    await b.load()

    expect(b).not.toBe(a)
    expect(b.get().tag).toBeUndefined()
    expect(a.get().tag).toBe("alice")
  })

  it("reset() clears in-memory and removes from storage", async () => {
    const adapter = new InMemoryStorage()
    const storage = UserProfileStorage.get(L2, adapter)
    await storage.load()
    await storage.save({ tag: "prvmoney", discoverable: true })
    expect(adapter.raw("obsidion_user_profile_0xabc123")).toBeDefined()

    await storage.reset()

    expect(storage.get()).toEqual(DEFAULT_PERSISTED_USER_PROFILE)
    expect(adapter.raw("obsidion_user_profile_0xabc123")).toBeUndefined()
  })

  it("save() rejects when the adapter throws — caller can observe failure", async () => {
    const adapter = new InMemoryStorage()
    const boom = new Error("disk full")
    vi.spyOn(adapter, "setItem").mockRejectedValueOnce(boom)

    const storage = UserProfileStorage.get(L2, adapter)
    await storage.load()

    await expect(storage.save({ discoverable: true })).rejects.toThrow("disk full")
    // In-memory state is unchanged because we only set it after persistence succeeds.
    expect(storage.get().discoverable).toBe(false)
  })

  it("lowercases l2Address so keys are stable across case variants", async () => {
    const adapter = new InMemoryStorage()
    const upper = UserProfileStorage.get("0xABC123", adapter)
    await upper.load()
    await upper.save({ tag: "alice" })

    const lower = UserProfileStorage.get("0xabc123", adapter)
    expect(lower).toBe(upper)
    expect(lower.get().tag).toBe("alice")
  })

  it("malformed stored JSON falls back to defaults without throwing", async () => {
    const adapter = new InMemoryStorage()
    await adapter.setItem("obsidion_user_profile_0xabc123", "{not valid json")

    const storage = UserProfileStorage.get(L2, adapter)
    await storage.load()

    expect(storage.get()).toEqual(DEFAULT_PERSISTED_USER_PROFILE)
  })

  it("unsubscribe removes the listener", async () => {
    const adapter = new InMemoryStorage()
    const storage = UserProfileStorage.get(L2, adapter)
    await storage.load()

    const changed = vi.fn()
    const unsub = storage.onChanged(changed)
    await storage.save({ discoverable: true })
    expect(changed).toHaveBeenCalledTimes(1)

    unsub()
    await storage.save({ discoverable: false })
    expect(changed).toHaveBeenCalledTimes(1)
  })
})
