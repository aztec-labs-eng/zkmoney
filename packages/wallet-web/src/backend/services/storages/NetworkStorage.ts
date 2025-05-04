import { createAztecNodeClient } from "@aztec/aztec.js"

// this is the old testnet node url. shouldn't be used anymore
const OLD_TESTNET_NODE_URL = "https://registry.obsidion.xyz/node"

export const DEFAULT_TESTNET_NAME = "testnet"
export const DEFAULT_OBSIDION_DEVNET_NAME = "obsidion_devnet"
export const DEFAULT_SANDBOX_NAME = "sandbox"
export const DEFAULT_TESTNET_NODE_URL = "https://full-node.alpha-testnet.aztec.network"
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
    current: import.meta.env.VITE_ENV === "production",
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
    current: import.meta.env.VITE_ENV === "development",
    isInitialized: false,
  },
  {
    name: DEFAULT_OBSIDION_DEVNET_NAME,
    displayName: "Obsidion Devnet",
    description: "Remote Sandbox with Docker PXE run by Obsidion team.",
    id: "",
    type: NETWORK.SANDBOX,
    pxeUrl: "https://pxe.obsidion.xyz/sandbox",
    nodeUrl: "https://pxe.obsidion.xyz/sandbox",
    l1RpcUrl: "https://pxe.obsidion.xyz/sandbox-l1",
    fetchContracts: true,
    current: false,
    isInitialized: false,
  },
]

const NETWORK_STORAGE_KEY = "obsidion_network"

export class NetworkStorage {
  public static async getNetwork(): Promise<NetworkConfig> {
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
  public static getNetworkSync(): NetworkConfig {
    let configsJson = localStorage.getItem(NETWORK_STORAGE_KEY)
    if (!configsJson) {
      // search for network with current being true from defaultNetworks
      const currentNetwork = defaultNetworks.find((network) => network.current)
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

  public static async addNetwork(network: NetworkConfig) {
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

    // Save to localStorage
    localStorage.setItem(NETWORK_STORAGE_KEY, JSON.stringify(networkConfigs))
  }

  public static async updateNetwork(oldName: string, updatedNetwork: NetworkConfig) {
    const networkConfigs = await this.getAllNetworkConfigs()

    // Check if the network to update exists
    if (!networkConfigs[oldName]) {
      throw new Error(`Network with name "${oldName}" not found`)
    }

    // Network name cannot be changed ( display name can be changed )
    if (oldName !== updatedNetwork.name) {
      throw new Error("Network name cannot be changed")
    }

    // Enforce default URLs for devnet networks
    if (
      updatedNetwork.name === DEFAULT_TESTNET_NAME &&
      updatedNetwork.nodeUrl !== DEFAULT_TESTNET_NODE_URL
    ) {
      updatedNetwork.nodeUrl = DEFAULT_TESTNET_NODE_URL
    }

    // Update the network parameters
    networkConfigs[updatedNetwork.name] = { ...networkConfigs[oldName], ...updatedNetwork }

    // Save to localStorage
    localStorage.setItem(NETWORK_STORAGE_KEY, JSON.stringify(networkConfigs))
  }

  public static async switchNetwork(networkName: string) {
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

    // Save to localStorage
    localStorage.setItem(NETWORK_STORAGE_KEY, JSON.stringify(networkConfigs))
  }

  public static async getAllNetworkConfigs(): Promise<Record<string, NetworkConfig>> {
    console.log("getAllNetworkConfigs")
    let configsJson = localStorage.getItem(NETWORK_STORAGE_KEY)
    if (!configsJson) {
      console.log("getAllNetworkConfigs: no configsJson")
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
      localStorage.setItem(NETWORK_STORAGE_KEY, JSON.stringify(configs))
      return configs
    }

    let configs = JSON.parse(configsJson) as Record<string, NetworkConfig>
    let patched = false
    // patch: replace the nodeUrl with the new one
    Object.values(configs).forEach((network) => {
      if (network.type === NETWORK.TESTNET && network.nodeUrl === OLD_TESTNET_NODE_URL) {
        network.nodeUrl = DEFAULT_TESTNET_NODE_URL
        patched = true
      }
    })

    if (patched) {
      localStorage.setItem(NETWORK_STORAGE_KEY, JSON.stringify(configs))
    }

    return configs
  }

  public static async removeNetworkConfig(name: string) {
    const configs = await this.getAllNetworkConfigs()
    if (configs[name]) {
      // Don't allow removing the current network
      if (configs[name].current) {
        throw new Error("Cannot remove the current network")
      }

      delete configs[name]
      localStorage.setItem(NETWORK_STORAGE_KEY, JSON.stringify(configs))
    }
  }

  private static createNetworkConfigsMap(networks: NetworkConfig[]): Record<string, NetworkConfig> {
    return networks.reduce((acc, network) => {
      acc[network.name] = network
      return acc
    }, {} as Record<string, NetworkConfig>)
  }

  public static isProd(): boolean {
    return this.getNetworkSync().type === NETWORK.TESTNET
  }

  public static async getNetworkId(nodeUrl: string): Promise<string> {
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
