/**
 * NetworkStorage — active-network selection across all three networks.
 *
 * The default entry that is `current` is driven by `config.activeNetwork`, the
 * mainnet entry is gated behind `config.enableMainnet` (R9: off keeps a testnet
 * install mainnet-free), and `isProd()` is "not sandbox" so testnet AND mainnet
 * are production. The node client is mocked so `getNetworkId` never hits a real
 * node; the singleton is reset between cases.
 */

import { beforeEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import {
  NetworkStorage,
  NETWORK_STORAGE_KEY,
  type IStorageAdapter,
  type NetworkConfig,
} from "../../src/core/storages/index"

vi.mock("@aztec/aztec.js/node", () => ({
  createAztecNodeClient: () => ({
    getBlock: async () => ({ hash: async () => ({ toString: () => "0xtestblockhash" }) }),
  }),
}))

class InMemoryStorage implements IStorageAdapter {
  private store = new Map<string, string>()
  async getItem(key: string): Promise<string | null> {
    return this.store.has(key) ? this.store.get(key)! : null
  }
  async setItem(key: string, value: string): Promise<void> {
    this.store.set(key, value)
  }
  async removeItem(key: string): Promise<void> {
    this.store.delete(key)
  }
  async clear(): Promise<void> {
    this.store.clear()
  }
  raw(key: string): string | undefined {
    return this.store.get(key)
  }
  seed(key: string, value: string): void {
    this.store.set(key, value)
  }
}

const resetSingleton = () => {
  ;(NetworkStorage as unknown as { instance: NetworkStorage | null }).instance = null
}

describe("NetworkStorage — active-network selection", () => {
  beforeEach(resetSingleton)

  it("mainnet build (flag on): mainnet is current, isProd true, entry carries chain-1 L1 RPC", async () => {
    const adapter = new InMemoryStorage()
    const storage = NetworkStorage.get(adapter, {
      activeNetwork: Network.MAINNET,
      nodeUrl: "http://mainnet-node.test",
      enableMainnet: true,
    })
    const configs = await storage.getAllNetworkConfigs()
    expect(Object.keys(configs).sort()).toEqual(
      [Network.MAINNET, Network.SANDBOX, Network.TESTNET].sort(),
    )
    const mainnet = configs[Network.MAINNET]
    expect(mainnet.type).toBe(Network.MAINNET)
    expect(mainnet.current).toBe(true)
    expect(mainnet.l1RpcUrl).toBe("https://eth-mainnet.public.blastapi.io")
    expect((await storage.getNetwork()).type).toBe(Network.MAINNET)
    expect(await storage.isProd()).toBe(true)
  })

  it("testnet build (flag off): testnet current, isProd true, no mainnet row (R9)", async () => {
    const adapter = new InMemoryStorage()
    const storage = NetworkStorage.get(adapter, { activeNetwork: Network.TESTNET })
    const configs = await storage.getAllNetworkConfigs()
    expect(Object.keys(configs).sort()).toEqual([Network.SANDBOX, Network.TESTNET].sort())
    expect(configs[Network.TESTNET].current).toBe(true)
    expect(configs[Network.SANDBOX].current).toBe(false)
    expect(await storage.isProd()).toBe(true)
    // The persisted map must not contain mainnet either.
    const persisted = JSON.parse(adapter.raw(NETWORK_STORAGE_KEY)!) as Record<string, NetworkConfig>
    expect(persisted[Network.MAINNET]).toBeUndefined()
  })

  it("sandbox build (flag off): sandbox current, isProd false", async () => {
    const adapter = new InMemoryStorage()
    const storage = NetworkStorage.get(adapter, {
      activeNetwork: Network.SANDBOX,
      nodeUrl: "http://localhost:8080",
    })
    const configs = await storage.getAllNetworkConfigs()
    expect(Object.keys(configs).sort()).toEqual([Network.SANDBOX, Network.TESTNET].sort())
    expect(configs[Network.SANDBOX].current).toBe(true)
    expect(configs[Network.TESTNET].current).toBe(false)
    expect(await storage.isProd()).toBe(false)
  })

  it("mainnet flag OFF suppresses the mainnet row even when built as mainnet", async () => {
    const adapter = new InMemoryStorage()
    const storage = NetworkStorage.get(adapter, {
      activeNetwork: Network.MAINNET,
      enableMainnet: false,
    })
    const configs = await storage.getAllNetworkConfigs()
    expect(configs[Network.MAINNET]).toBeUndefined()
  })

  it("syncStoredConfigsWithRuntime patches the ACTIVE network's stored entry", async () => {
    const adapter = new InMemoryStorage()
    // Seed a persisted map with a stale testnet node URL.
    adapter.seed(
      NETWORK_STORAGE_KEY,
      JSON.stringify({
        [Network.TESTNET]: {
          name: Network.TESTNET,
          displayName: Network.TESTNET,
          description: "Official Aztec Testnet",
          id: "0xstale",
          type: Network.TESTNET,
          nodeUrl: "http://old-testnet-node",
          l1RpcUrl: "http://old-l1",
          current: true,
        },
        [Network.SANDBOX]: {
          name: Network.SANDBOX,
          displayName: Network.SANDBOX,
          description: "Localhost Sandbox. PXE is in browser by default.",
          id: "",
          type: Network.SANDBOX,
          nodeUrl: "http://localhost:8080",
          l1RpcUrl: "http://localhost:8545",
          current: false,
        },
      }),
    )
    const storage = NetworkStorage.get(adapter, {
      activeNetwork: Network.TESTNET,
      nodeUrl: "http://fresh-testnet-node",
    })
    const configs = await storage.getAllNetworkConfigs()
    expect(configs[Network.TESTNET].nodeUrl).toBe("http://fresh-testnet-node")
    // node URL change clears the cached chain id
    expect(configs[Network.TESTNET].id).toBe("")
    // the non-active entry is untouched
    expect(configs[Network.SANDBOX].nodeUrl).toBe("http://localhost:8080")
  })
})
