import { createAztecNodeClient } from "@aztec/aztec.js"
import { StorageAdapter } from "./interfaces"
import { NETWORK_STORAGE_KEY } from "./constants"

// this is the old testnet node url. shouldn't be used anymore
const OLD_TESTNET_NODE_URL1 = "https://registry.obsidion.xyz/node"
const OLD_TESTNET_NODE_URL2 = "https://full-node.alpha-testnet.aztec.network"

export const DEFAULT_TESTNET_NAME = "testnet"
export const DEFAULT_SANDBOX_NAME = "sandbox"
export const DEFAULT_TESTNET_NODE_URL = "https://aztec-alpha-testnet-fullnode.zkv.xyz"
export const DEFAULT_TESTNET_L1_RPC_URL = "https://eth-sepolia.public.blastapi.io"

// TODO: add chain id...?
export const NETWORK = {
  SANDBOX: "sandbox", // whatever localhost
  TESTNET: "testnet",
  MAINNET: "mainnet",
}

export interface NetworkConfig {
  name: string
  displayName: string
  description: string
  id: string // first block hash
  type: string
  pxeUrl: string
  nodeUrl: string
  l1RpcUrl: string
  fetchContracts: boolean
  current?: boolean
  isInitialized?: boolean
}

export const defaultNetworks: NetworkConfig[] = [
  {
    name: DEFAULT_TESTNET_NAME,
    displayName: "Testnet",
    description: "Official Aztec Testnet",
    id: "",
    type: NETWORK.TESTNET,
    pxeUrl: "",
    nodeUrl: DEFAULT_TESTNET_NODE_URL,
    l1RpcUrl: DEFAULT_TESTNET_L1_RPC_URL,
    fetchContracts: true,
    current: false,
    isInitialized: false,
  },
  {
    name: DEFAULT_SANDBOX_NAME,
    displayName: "Sandbox",
    description: "Localhost Sandbox. PXE is in browser by default.",
    id: "",
    type: NETWORK.SANDBOX,
    pxeUrl: "",
    nodeUrl: "http://localhost:8080",
    l1RpcUrl: "http://localhost:8545",
    fetchContracts: false,
    current: false,
    isInitialized: false,
  },
]

export class NetworkStorage {
  private static instance: NetworkStorage | null = null
  private adapter: StorageAdapter
  private defaultNetwork: NetworkConfig

  private constructor(adapter: StorageAdapter, networkType: string) {
    this.adapter = adapter
    this.defaultNetwork = this.getDefaultNetwork(networkType)
  }

  // TODO: network type optional? then always try to fetch current network from storage
  public static getInstance(
    adapter: StorageAdapter,
    networkType: string = "testnet",
  ): NetworkStorage {
    if (!NetworkStorage.instance) {
      NetworkStorage.instance = new NetworkStorage(adapter, networkType)
    }
    return NetworkStorage.instance
  }

  private getDefaultNetwork(networkType: string): NetworkConfig {
    const network = defaultNetworks.find((n) => n.type === networkType)
    if (!network) {
      throw new Error(`Network type "${networkType}" not found in default networks`)
    }
    return { ...network, current: true }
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

  // special method for getting the network name without async
  public getNetworkSync(): NetworkConfig {
    let configsJson = this.adapter.getItem(NETWORK_STORAGE_KEY)
    if (!configsJson) {
      // search for network with current being true from defaultNetworks
      const currentNetwork = this.defaultNetwork
      if (!currentNetwork) {
        throw new Error("No current network found")
      }

      return currentNetwork
    }

    const configs = JSON.parse(configsJson) as Record<string, NetworkConfig>
    const currentNetwork = Object.values(configs).find((config) => config.current)

    if (!currentNetwork) {
      throw new Error("No current network found")
    }

    return currentNetwork
  }

  public async addNetwork(network: NetworkConfig) {
    const networkConfigs = await this.getAllNetworkConfigs()

    // Check for duplicate name
    if (Object.values(networkConfigs).some((config) => config.name === network.name)) {
      throw new Error(`Network with name "${network.name}" already exists`)
    }

    // Enforce default URLs for devnet networks
    if (network.name === DEFAULT_TESTNET_NAME && network.nodeUrl !== DEFAULT_TESTNET_NODE_URL) {
      network.nodeUrl = DEFAULT_TESTNET_NODE_URL
    }

    // if network id is not found, get the network id
    if (!network.id) {
      network.id = await this.getNetworkId(network.nodeUrl)
    }

    // Add the new network (not setting it as current)
    network.current = false
    networkConfigs[network.name] = network

    // Save to storage
    this.adapter.setItem(NETWORK_STORAGE_KEY, JSON.stringify(networkConfigs))
  }

  public async updateNetwork(oldName: string, updatedNetwork: NetworkConfig) {
    const networkConfigs = await this.getAllNetworkConfigs()

    // Check if the network to update exists
    if (!networkConfigs[oldName]) {
      throw new Error(`Network with name "${oldName}" not found`)
    }

    // Network name cannot be changed ( display name can be changed )
    if (oldName !== updatedNetwork.name) {
      throw new Error("Network name cannot be changed")
    }

    // Update the network parameters
    networkConfigs[updatedNetwork.name] = { ...networkConfigs[oldName], ...updatedNetwork }

    // Save to storage
    this.adapter.setItem(NETWORK_STORAGE_KEY, JSON.stringify(networkConfigs))
  }

  public async switchNetwork(networkName: string) {
    const networkConfigs = await this.getAllNetworkConfigs()

    // Check if network exists
    if (!networkConfigs[networkName]) {
      throw new Error(`Network with name "${networkName}" not found`)
    }

    // Update all networks to set current to false
    Object.keys(networkConfigs).forEach((key) => {
      networkConfigs[key].current = false
    })

    // Set the selected network as current
    networkConfigs[networkName].current = true

    // Save to storage
    this.adapter.setItem(NETWORK_STORAGE_KEY, JSON.stringify(networkConfigs))
  }

  public async getAllNetworkConfigs(): Promise<Record<string, NetworkConfig>> {
    let configsJson = this.adapter.getItem(NETWORK_STORAGE_KEY)
    if (!configsJson) {
      // Initialize with default networks
      // Check if any default networks don't have network.id
      const networksWithIds = await Promise.all(
        defaultNetworks.map(async (network) => {
          if (!network.id) {
            // Get network id if it doesn't exist
            network.id = await this.getNetworkId(network.nodeUrl)
          }

          return network
        }),
      )

      const configs = this.createNetworkConfigsMap(networksWithIds)
      this.adapter.setItem(NETWORK_STORAGE_KEY, JSON.stringify(configs))
      return configs
    }

    let configs = JSON.parse(configsJson) as Record<string, NetworkConfig>
    let patched = false
    // patch: replace the nodeUrl with the new one
    Object.values(configs).forEach((network) => {
      if (
        network.type === NETWORK.TESTNET &&
        (network.nodeUrl === OLD_TESTNET_NODE_URL1 || network.nodeUrl === OLD_TESTNET_NODE_URL2)
      ) {
        network.nodeUrl = DEFAULT_TESTNET_NODE_URL
        patched = true
      }
    })

    if (patched) {
      this.adapter.setItem(NETWORK_STORAGE_KEY, JSON.stringify(configs))
    }

    return configs
  }

  public async removeNetworkConfig(name: string) {
    const networkConfigs = await this.getAllNetworkConfigs()

    if (networkConfigs[name]) {
      delete networkConfigs[name]
      this.adapter.setItem(NETWORK_STORAGE_KEY, JSON.stringify(networkConfigs))
    }
  }

  private createNetworkConfigsMap(networks: NetworkConfig[]): Record<string, NetworkConfig> {
    return networks.reduce((acc, network) => {
      acc[network.name] = network
      return acc
    }, {} as Record<string, NetworkConfig>)
  }

  public isProd(): boolean {
    return this.defaultNetwork.type === NETWORK.TESTNET
  }

  public async getNetworkId(nodeUrl: string): Promise<string> {
    const node = createAztecNodeClient(nodeUrl)

    try {
      const firstBlock = await node.getBlock(1)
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
