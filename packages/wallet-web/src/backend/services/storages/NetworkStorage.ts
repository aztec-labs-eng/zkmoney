import { createPXEClient, Fr, waitForPXE } from "@aztec/aztec.js"
import { getDefaultNetwork } from "src/utils/constants"

export const toNetworkNameToKey = (name: string) => name.toLowerCase().replace(/ /g, "_")

export const DEFAULT_DEVNET_ID =
  "0x2e843f0e7eac9565a6f601b4c12951e8e776ab240cd099f1bd8e7ee2fc60996e" // first block hash of devnet
export const DEFAULT_DEVNET_PXE_URL = "https://pxe.obsidion.xyz"
export const DEFAULT_DEVNET_NODE_URL = "http://34.83.184.137:8080"
export const DEFAULT_DEVNET_L1_RPC_URL = "http://34.83.148.196:8545"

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
    current: true,
  },
  {
    name: "sandbox_(local_pxe)",
    displayName: "Sandbox (Local PXE)",
    id: "",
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

    // Enforce default URLs for devnet networks
    if (
      network.type === NETWORK.DEVNET &&
      (network.nodeUrl !== DEFAULT_DEVNET_NODE_URL ||
        network.l1RpcUrl !== DEFAULT_DEVNET_L1_RPC_URL)
    ) {
      throw new Error("Devnet network must use default URLs")
    }

    // Add the new network (not setting it as current)
    network.current = false
    networkConfigs[network.name] = network

    // Save to localStorage
    localStorage.setItem(NETWORK_STORAGE_KEY, JSON.stringify(networkConfigs))
  }

  public static async updateNetwork(oldName: string, updatedNetwork: NetworkConfig) {
    const networkConfigs = this.getAllNetworkConfigs()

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
    await waitForPXE(pxe)

    const firstBlock = await pxe.getBlock(1)
    if (!firstBlock) {
      throw new Error("Failed to get first block")
    }

    const firstBlockHash = await firstBlock.hash()
    return firstBlockHash.toString()
  }

  // public static async getCurrentNetworkKey(): Promise<string> {
  //   const network = this.getNetwork()
  //   const nameFr = Fr.fromString(network.name)
  //   const typeFr = Fr.fromString(network.type)
  //   const idFr = Fr.fromString(network.id.slice(0, 8))
  //   return (await pedersenHash([nameFr, typeFr, idFr], 0)).toString()
  // }
}
