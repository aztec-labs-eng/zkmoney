import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { Network } from "@obsidion/contracts"
import { NETWORK_STORAGE_KEY } from "./constants.js"
import { IStorageAdapter } from "./adapter.js"
import { BlockNumber } from "@aztec/foundation/branded-types"

// this is the old testnet node url. shouldn't be used anymore
const OLD_TESTNET_NODE_URL1 = "https://registry.obsidion.xyz/node"
const OLD_TESTNET_NODE_URL2 = "https://full-node.alpha-testnet.aztec.network"

export const DEFAULT_TESTNET_NAME = Network.TESTNET
export const DEFAULT_SANDBOX_NAME = Network.SANDBOX
export const DEFAULT_TESTNET_NODE_URL = "https://rpc.testnet.aztec-labs.com"
export const DEFAULT_TESTNET_L1_RPC_URL = "https://eth-sepolia.public.blastapi.io"

export interface NetworkConfig {
  name: string
  displayName: string
  description: string
  id: string // first block hash
  type: Network
  nodeUrl: string
  l1RpcUrl: string
  current?: boolean
}

export interface NetworkStorageConfig {
  env: "production" | "development"
  nodeUrl?: string
  l1RpcUrl?: string
}

export class NetworkStorage {
  private static instance: NetworkStorage | null = null
  private defaultNetworks: NetworkConfig[]
  private storage: IStorageAdapter
  private runtimeConfig: NetworkStorageConfig

  private constructor(storage: IStorageAdapter, config: NetworkStorageConfig) {
    this.storage = storage
    this.runtimeConfig = config
    this.defaultNetworks = this.getDefaultNetworks(config)
  }

  static get(storage?: IStorageAdapter, config?: NetworkStorageConfig): NetworkStorage {
    if (!NetworkStorage.instance) {
      if (!storage || !config) {
        throw new Error("First call to getInstance requires config parameter")
      }

      NetworkStorage.instance = new NetworkStorage(storage, config)
    } else if (config) {
      NetworkStorage.instance.updateRuntimeConfig(config)
    }
    return NetworkStorage.instance
  }

  /** Refresh URLs from the latest app config (mobile LAN IP, env changes) without resetting storage. */
  private updateRuntimeConfig(config: NetworkStorageConfig) {
    this.runtimeConfig = config
    this.defaultNetworks = this.getDefaultNetworks(config)
  }

  /**
   * Persisted network list can lag behind EXPO_PUBLIC_* URLs (e.g. localhost on device).
   * Patch the active default entry from runtime config and clear chain id when the L2 URL changes.
   */
  private syncStoredConfigsWithRuntime(configs: Record<string, NetworkConfig>): boolean {
    const cfg = this.runtimeConfig
    let changed = false

    if (cfg.env === "development") {
      const sandbox = configs[DEFAULT_SANDBOX_NAME]
      if (sandbox && cfg.nodeUrl && sandbox.nodeUrl !== cfg.nodeUrl) {
        sandbox.nodeUrl = cfg.nodeUrl
        sandbox.id = ""
        changed = true
      }
      if (sandbox && cfg.l1RpcUrl && sandbox.l1RpcUrl !== cfg.l1RpcUrl) {
        sandbox.l1RpcUrl = cfg.l1RpcUrl
        changed = true
      }
    } else {
      const testnet = configs[DEFAULT_TESTNET_NAME]
      if (testnet && cfg.nodeUrl && testnet.nodeUrl !== cfg.nodeUrl) {
        testnet.nodeUrl = cfg.nodeUrl
        testnet.id = ""
        changed = true
      }
      if (testnet && cfg.l1RpcUrl && testnet.l1RpcUrl !== cfg.l1RpcUrl) {
        testnet.l1RpcUrl = cfg.l1RpcUrl
        changed = true
      }
    }

    return changed
  }

  private getDefaultNetworks(config: NetworkStorageConfig): NetworkConfig[] {
    return [
      {
        name: DEFAULT_TESTNET_NAME,
        displayName: Network.TESTNET,
        description: "Official Aztec Testnet",
        id: "",
        type: Network.TESTNET,
        nodeUrl: DEFAULT_TESTNET_NODE_URL,
        l1RpcUrl: DEFAULT_TESTNET_L1_RPC_URL,
        current: config.env === "production",
      },
      {
        name: DEFAULT_SANDBOX_NAME,
        displayName: Network.SANDBOX,
        description: "Localhost Sandbox. PXE is in browser by default.",
        id: "",
        type: Network.SANDBOX,
        nodeUrl: config.nodeUrl ?? "http://localhost:8080",
        l1RpcUrl: config.l1RpcUrl ?? "http://localhost:8545",
        current: config.env === "development",
      },
    ]
  }

  public async getNetwork(): Promise<NetworkConfig> {
    const networkConfigs = await this.getAllNetworkConfigs()

    // Find the current network
    const currentNetwork = Object.values(networkConfigs).find((config) => config.current)

    if (!currentNetwork) {
      throw new Error("No current network found")
    }
    // If no current network found, return the first one
    return currentNetwork
  }

  public async getAllNetworkConfigs(): Promise<Record<string, NetworkConfig>> {
    let configsJson = await this.storage.getItem(NETWORK_STORAGE_KEY)
    if (!configsJson) {
      // Initialize with default networks
      // Check if any default networks don't have network.id
      const networksWithIds = await Promise.all(
        this.defaultNetworks.map(async (network) => {
          if (network.current && !network.id) {
            // Get network id if it doesn't exist
            network.id = await this.getNetworkId(network.nodeUrl)
          }

          return network
        }),
      )

      const configs = this.createNetworkConfigsMap(networksWithIds)
      await this.storage.setItem(NETWORK_STORAGE_KEY, JSON.stringify(configs))
      return configs
    }

    let configs = JSON.parse(configsJson) as Record<string, NetworkConfig>
    let patched = false
    // patch: replace the nodeUrl with the new one
    Object.values(configs).forEach((network) => {
      if (
        network.type === Network.TESTNET &&
        (network.nodeUrl === OLD_TESTNET_NODE_URL1 || network.nodeUrl === OLD_TESTNET_NODE_URL2)
      ) {
        network.nodeUrl = DEFAULT_TESTNET_NODE_URL
        patched = true
      }
    })

    if (this.syncStoredConfigsWithRuntime(configs)) {
      patched = true
    }

    if (patched) {
      await this.storage.setItem(NETWORK_STORAGE_KEY, JSON.stringify(configs))
    }

    return configs
  }

  private createNetworkConfigsMap(networks: NetworkConfig[]): Record<string, NetworkConfig> {
    return networks.reduce((acc, network) => {
      acc[network.name] = network
      return acc
    }, {} as Record<string, NetworkConfig>)
  }

  public async isProd(): Promise<boolean> {
    const network = await this.getNetwork()
    return network.type === Network.TESTNET
  }

  public async getNetworkId(nodeUrl: string): Promise<string> {
    const node = createAztecNodeClient(nodeUrl)

    try {
      const firstBlock = await node.getBlock(BlockNumber(1))
      if (!firstBlock) {
        throw new Error("Failed to get first block")
      }

      const firstBlockHash = await firstBlock.hash()
      return firstBlockHash.toString()
    } catch (error) {
      console.log("Failed to get network id", error)
      return ""
    }
  }
}
