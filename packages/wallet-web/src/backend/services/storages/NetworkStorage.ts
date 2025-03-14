import { createPXEClient } from "@aztec/aztec.js"

export const DEFAULT_DEVNET_ID =
  "0x1540b8a1fbdb253aaa157418d1b83b57e69ab1bd59d36ff851fca1ee4ee792fc" // first block hash of devnet
export const DEFAULT_DEVNET_PXE_URL = "https://pxe.obsidion.xyz"
export const DEFAULT_DEVNET_NODE_URL = "http://35.227.171.86:8080"
export const DEFAULT_DEVNET_L1_RPC_URL = "http://34.169.23.8:8545"

// TODO: add chain id...?
export const NETWORK = {
  SANDBOX: "sandbox", // whatever localhost
  DEVNET: "devnet", // pxe.obsidion.xyz
  TESTNET: "testnet",
  MAINNET: "mainnet",
}

export interface NetworkConfig {
  name: string
  displayName: string
  id: string // first block hash
  type: "sandbox" | "devnet" | "testnet" | "mainnet"
  pxeUrl: string
  nodeUrl: string
  l1RpcUrl: string
  current?: boolean
}

export const defaultNetworks: NetworkConfig[] = [
  {
    name: "devnet_(remote_pxe)",
    displayName: "Devnet (Remote PXE)",
    id: DEFAULT_DEVNET_ID,
    type: "devnet",
    pxeUrl: DEFAULT_DEVNET_PXE_URL,
    nodeUrl: DEFAULT_DEVNET_NODE_URL,
    l1RpcUrl: DEFAULT_DEVNET_L1_RPC_URL,
    current: import.meta.env.VITE_ENV === "production",
  },
  {
    name: "sandbox_(local_pxe)",
    displayName: "Sandbox (Local PXE)",
    id: "",
    type: "sandbox",
    pxeUrl: "http://localhost:8080",
    nodeUrl: "http://localhost:8080",
    l1RpcUrl: "http://localhost:8545",
    current: import.meta.env.VITE_ENV === "development",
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
    const configsJson = localStorage.getItem(NETWORK_STORAGE_KEY)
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
    if (
      network.type === NETWORK.DEVNET &&
      (network.nodeUrl !== DEFAULT_DEVNET_NODE_URL ||
        network.l1RpcUrl !== DEFAULT_DEVNET_L1_RPC_URL)
    ) {
      throw new Error("Devnet network must use default URLs")
    }

    // if network id is not found, get the network id
    if (!network.id) {
      network.id = await this.getNetworkId(network.pxeUrl)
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
    console.log("updatedNetwork.type", updatedNetwork.type)
    console.log("updatedNetwork.nodeUrl", updatedNetwork.nodeUrl)
    console.log("updatedNetwork.l1RpcUrl", updatedNetwork.l1RpcUrl)
    if (
      updatedNetwork.type === NETWORK.DEVNET &&
      (updatedNetwork.nodeUrl !== DEFAULT_DEVNET_NODE_URL ||
        updatedNetwork.l1RpcUrl !== DEFAULT_DEVNET_L1_RPC_URL)
    ) {
      throw new Error("Devnet network must use default URLs")
    }

    // Check if PXE URL has changed and verify network ID consistency
    const oldConfig = networkConfigs[oldName]
    if (oldConfig.pxeUrl !== updatedNetwork.pxeUrl) {
      // Get network ID from the new PXE URL
      const newNetworkId = await this.getNetworkId(updatedNetwork.pxeUrl)

      // If old network had an ID and it's different from the new one, throw error
      if (oldConfig.id && oldConfig.id !== newNetworkId) {
        throw new Error("Failed to update network: new PXE URL points to a different network")
      }

      // Update the network ID with the new one
      updatedNetwork.id = newNetworkId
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
    const configsJson = localStorage.getItem(NETWORK_STORAGE_KEY)
    if (!configsJson) {
      // Initialize with default networks
      // Check if any default networks don't have network.id
      const networksWithIds = await Promise.all(
        defaultNetworks.map(async (network) => {
          if (!network.id) {
            // Get network id if it doesn't exist
            network.id = await this.getNetworkId(network.pxeUrl)
          }
          return network
        }),
      )

      const configs = this.createNetworkConfigsMap(networksWithIds)
      localStorage.setItem(NETWORK_STORAGE_KEY, JSON.stringify(configs))
      return configs
    }

    return JSON.parse(configsJson)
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
    return this.getNetworkSync().type === NETWORK.DEVNET
  }

  private static isSameNetworkInstance(id: string): string {
    // find network with the same first block hash
    const network = Object.values(NetworkStorage.getAllNetworkConfigs()).find(
      (network: NetworkConfig) => network.id === id,
    )

    if (!network) {
      return ""
    }

    return network.id
  }

  public static async getNetworkId(pxeUrl: string): Promise<string> {
    const pxe = createPXEClient(pxeUrl)

    const firstBlock = await pxe.getBlock(1)
    if (!firstBlock) {
      throw new Error("Failed to get first block")
    }

    const firstBlockHash = await firstBlock.hash()
    return firstBlockHash.toString()
  }
}
