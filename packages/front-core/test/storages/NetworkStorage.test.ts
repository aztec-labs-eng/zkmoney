// getAllNetworkConfigs fail-soft: malformed persisted configs (e.g. inherited
// from an older install) are treated like missing ones and rebuilt from
// defaults instead of throwing out of boot.
import { beforeEach, describe, expect, it, vi } from "vitest"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../__test-helpers__/resetSingleton"

vi.mock("@aztec/aztec.js/node", () => ({
  createAztecNodeClient: () => ({
    getBlock: async () => ({ hash: "0xfirstblock" }),
  }),
}))

import { NetworkStorage } from "../../src/core/storages/NetworkStorage"
import { NETWORK_STORAGE_KEY } from "../../src/core/storages/storage-constants"

const freshStorage = () => {
  resetSingleton(NetworkStorage as unknown as { instance: NetworkStorage | null })
  const adapter = new InMemoryStorageAdapter()
  const storage = NetworkStorage.get(adapter, { env: "development" })
  return { adapter, storage }
}

describe("NetworkStorage.getAllNetworkConfigs", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("malformed persisted JSON → rebuilt defaults, no throw", async () => {
    const { adapter, storage } = freshStorage()
    await adapter.setItem(NETWORK_STORAGE_KEY, "{not json!!")
    const configs = await storage.getAllNetworkConfigs()
    expect(Object.keys(configs).length).toBeGreaterThan(0)
    // the malformed blob was replaced by the rebuilt defaults
    expect(JSON.parse((await adapter.getItem(NETWORK_STORAGE_KEY))!)).toEqual(configs)
  })

  it("valid persisted configs → returned unchanged", async () => {
    const { adapter, storage } = freshStorage()
    const seeded = await storage.getAllNetworkConfigs() // default-init pass
    const before = await adapter.getItem(NETWORK_STORAGE_KEY)
    const configs = await storage.getAllNetworkConfigs()
    expect(configs).toEqual(seeded)
    expect(await adapter.getItem(NETWORK_STORAGE_KEY)).toBe(before)
  })

  it("absent key → default-init (already-guarded branch unchanged)", async () => {
    const { storage } = freshStorage()
    const configs = await storage.getAllNetworkConfigs()
    const current = Object.values(configs).find((c) => c.current)
    expect(current).toBeDefined()
    expect(current!.id).toBe("0xfirstblock")
  })
})
