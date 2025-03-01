import { getDefaultNetwork } from "src/utils/constants"

// TODO: add chain id...?
export const NETWORK = {
  SANDBOX: "sandbox", // whatever localhost
  DEVNET: "devnet", // pxe.obsidion.xyz
  TESTNET: "testnet",
  MAINNET: "mainnet",
}

export interface NetworkConfig {
  name: string
  type: "sandbox" | "devnet" | "testnet" | "mainnet"
  pxeUrl: string
  nodeUrl: string
  l1RpcUrl: string
  current?: boolean
}

export const defaultNetworks: NetworkConfig[] = [
  {
    name: "Devnet (Remote PXE)",
    type: "devnet",
    pxeUrl: "https://pxe.obsidion.xyz",
    nodeUrl: "http://34.83.184.137:8080",
    l1RpcUrl: "http://34.83.148.196:8545",
    current: true,
  },
  {
    name: "Sandbox",
    type: "sandbox",
    pxeUrl: "http://localhost:8080",
    nodeUrl: "http://localhost:8080",
    l1RpcUrl: "http://localhost:8545",
  },
]

const NETWORK_STORAGE_KEY = "obsidion_network"

export class NetworkStorage {
  public static getNetwork(): NetworkConfig {
    const networkConfigsJson = localStorage.getItem(NETWORK_STORAGE_KEY)

    if (!networkConfigsJson) {
      // Initialize with default networks
      const configs = this.createNetworkConfigsMap(defaultNetworks)
      localStorage.setItem(NETWORK_STORAGE_KEY, JSON.stringify(configs))

      // Return the default current network
      const currentNetwork = getDefaultNetwork()
      return currentNetwork
    }

    const networkConfigs = JSON.parse(networkConfigsJson) as Record<string, NetworkConfig>

    // Find the current network
    const currentNetwork = Object.values(networkConfigs).find((config) => config.current)

    // If no current network found, return the first one
    return currentNetwork || getDefaultNetwork()
  }

  public static addNetwork(network: NetworkConfig) {
    const networkConfigs = this.getAllNetworkConfigs()

    // Check for duplicate name
    if (Object.values(networkConfigs).some((config) => config.name === network.name)) {
      throw new Error(`Network with name "${network.name}" already exists`)
    }

    // Prevent adding multiple sandbox networks
    if (
      network.type === NETWORK.SANDBOX &&
      Object.values(networkConfigs).some((config) => config.type === NETWORK.SANDBOX)
    ) {
      throw new Error("Only one sandbox network is allowed to add")
    }

    // Add the new network (not setting it as current)
    network.current = false
    networkConfigs[network.name] = network

    // Save to localStorage
    localStorage.setItem(NETWORK_STORAGE_KEY, JSON.stringify(networkConfigs))
  }

  public static updateNetwork(oldName: string, updatedNetwork: NetworkConfig) {
    const networkConfigs = this.getAllNetworkConfigs()

    // Check if the network to update exists
    if (!networkConfigs[oldName]) {
      throw new Error(`Network with name "${oldName}" not found`)
    }

    // Check for duplicate name if the name is being changed
    if (
      oldName !== updatedNetwork.name &&
      Object.values(networkConfigs).some((config) => config.name === updatedNetwork.name)
    ) {
      throw new Error(`Network with name "${updatedNetwork.name}" already exists`)
    }

    // Update the network parameters
    networkConfigs[updatedNetwork.name] = { ...networkConfigs[oldName], ...updatedNetwork }

    // Remove the old network entry if the name has changed
    if (oldName !== updatedNetwork.name) {
      delete networkConfigs[oldName]
    }

    // Save to localStorage
    localStorage.setItem(NETWORK_STORAGE_KEY, JSON.stringify(networkConfigs))
  }

  public static switchNetwork(networkName: string) {
    const networkConfigs = this.getAllNetworkConfigs()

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

  public static getAllNetworkConfigs(): Record<string, NetworkConfig> {
    const configsJson = localStorage.getItem(NETWORK_STORAGE_KEY)
    if (!configsJson) {
      // Initialize with default networks
      const configs = this.createNetworkConfigsMap(defaultNetworks)
      localStorage.setItem(NETWORK_STORAGE_KEY, JSON.stringify(configs))
      return configs
    }

    return JSON.parse(configsJson)
  }

  public static removeNetworkConfig(name: string) {
    const configs = this.getAllNetworkConfigs()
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

  public static getStorageKeyPrefix() {
    const network = this.getNetwork()
    return `${network.type}_`
  }

  public static isProd() {
    return this.getNetwork().type === NETWORK.DEVNET
  }
}
