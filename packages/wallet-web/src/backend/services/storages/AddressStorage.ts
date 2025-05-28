import { AztecAddress } from "@aztec/aztec.js"
import { NetworkStorage, NETWORK, defaultNetworks, NetworkConfig } from "./NetworkStorage"

export type DeployedContractAddresses = {
  obsidionDeployerFPC: string
  obsidionDeployerFPCSigningKey: string
  webauthnModule: string
  devModule: string
  dripper: string
  tokens: {
    ETH: string
    DAI: string
    USDC: string
  }
  fpcAddress: string
  emailRegistry: string
  identityRegistry: string
  burnerContract: boolean
}

const emptyDeployedAddresses: DeployedContractAddresses = {
  obsidionDeployerFPC: "",
  obsidionDeployerFPCSigningKey: "",
  webauthnModule: "",
  devModule: "",
  dripper: "",
  tokens: {
    ETH: "",
    DAI: "",
    USDC: "",
  },
  fpcAddress: "",
  emailRegistry: "",
  burnerContract: false,
  identityRegistry: "",
}

export const ADDRESS_STORAGE_KEY = "obsidion_addresses"
const SERVER_URL = "https://registry.obsidion.xyz/addresses"

export class AddressStorage {
  private static async fetchDeployedAddresses(
    network: NetworkConfig,
  ): Promise<DeployedContractAddresses> {
    if (!network.fetchContracts) {
      // throw new Error(`Unsupported network: ${network}`)
      return emptyDeployedAddresses
    }

    let data
    try {
      const response = await fetch(SERVER_URL)

      if (!response.ok) {
        throw new Error(`Server responded with status: ${response.status}`)
      }

      data = (await response.json()) as Record<string, DeployedContractAddresses>
    } catch (error) {
      console.error("[AddressStorage] Error fetching deployed addresses", error)
      throw error
    }

    if (!data) {
      throw new Error("No data returned from server")
    }

    const networkName = network.name
    const addresses = data[networkName]

    const existingAddresses = localStorage.getItem(ADDRESS_STORAGE_KEY)
    const storedAddresses = existingAddresses
      ? { ...JSON.parse(existingAddresses), [networkName]: addresses }
      : { [networkName]: addresses }
    localStorage.setItem(ADDRESS_STORAGE_KEY, JSON.stringify(storedAddresses))
    return addresses
  }

  private static async getStoredAddresses(): Promise<Record<string, DeployedContractAddresses>> {
    const stored = localStorage.getItem(ADDRESS_STORAGE_KEY)

    const network = NetworkStorage.getNetworkSync()

    if (stored && JSON.parse(stored)[network.name] !== undefined) {
      return JSON.parse(stored)
    }

    const addresses = await this.fetchDeployedAddresses(network)
    return { [network.name]: addresses }
  }

  public static async getCurrentNetworkAddresses(): Promise<DeployedContractAddresses> {
    const network = NetworkStorage.getNetworkSync()
    const networkKey = network.name
    const addresses = await this.getStoredAddresses()
    // Check if the current network key exists in addresses
    if (!addresses[networkKey] && network.fetchContracts) {
      // If not, fetch and store addresses for this network
      // a condiiton: it should be the same devnet
      const newAddresses = await this.fetchDeployedAddresses(network)
      addresses[networkKey] = newAddresses
      localStorage.setItem(ADDRESS_STORAGE_KEY, JSON.stringify(addresses))
    }

    return addresses[networkKey]
  }

  /**
   * Force refresh deployed contract addresses from server for the current network
   * This bypasses the cache and fetches fresh addresses
   */
  public static async refreshCurrentNetworkAddresses(): Promise<DeployedContractAddresses> {
    const network = NetworkStorage.getNetworkSync()
    
    if (!network.fetchContracts) {
      console.log(`Network ${network.name} is configured not to fetch contracts`)
      return emptyDeployedAddresses
    }

    console.log(`Force refreshing addresses for network: ${network.name}`)
    
    // Fetch fresh addresses from server
    const freshAddresses = await this.fetchDeployedAddresses(network)
    
    // Update localStorage with fresh addresses
    const existingAddresses = localStorage.getItem(ADDRESS_STORAGE_KEY)
    const storedAddresses = existingAddresses
      ? { ...JSON.parse(existingAddresses), [network.name]: freshAddresses }
      : { [network.name]: freshAddresses }
    localStorage.setItem(ADDRESS_STORAGE_KEY, JSON.stringify(storedAddresses))
    
    return freshAddresses
  }

  /**
   * Fetch deployed contract addresses from server for the current network without updating cache
   * This is useful for comparing server addresses with cached ones
   */
  public static async fetchCurrentNetworkAddressesFromServer(): Promise<DeployedContractAddresses> {
    const network = NetworkStorage.getNetworkSync()
    
    if (!network.fetchContracts) {
      console.log(`Network ${network.name} is configured not to fetch contracts`)
      return emptyDeployedAddresses
    }

    console.log(`Fetching addresses from server for comparison: ${network.name}`)
    
    // Fetch fresh addresses from server without updating localStorage
    return await this.fetchDeployedAddresses(network)
  }

  private static async setNetworkAddresses(updates: Partial<DeployedContractAddresses>) {
    const network = NetworkStorage.getNetworkSync().name
    const addresses = await this.getStoredAddresses()
    addresses[network] = { ...addresses[network], ...updates }
    localStorage.setItem(ADDRESS_STORAGE_KEY, JSON.stringify(addresses))
  }

  static async getTokenAddresses() {
    const networkAddresses = await this.getCurrentNetworkAddresses()
    if (!networkAddresses?.tokens) {
      return undefined
    }
    return networkAddresses.tokens
  }

  static async getWebAuthnModuleAddress(): Promise<AztecAddress | undefined> {
    const networkAddresses = await this.getCurrentNetworkAddresses()
    if (!networkAddresses?.webauthnModule) {
      return undefined
    }
    return AztecAddress.fromString(networkAddresses.webauthnModule)
  }

  static async getDevModuleAddress(): Promise<AztecAddress | undefined> {
    const networkAddresses = await this.getCurrentNetworkAddresses()
    if (!networkAddresses?.devModule) {
      return undefined
    }
    return AztecAddress.fromString(networkAddresses.devModule)
  }

  static async getFpcAddress(): Promise<AztecAddress | undefined> {
    const networkAddresses = await this.getCurrentNetworkAddresses()

    if (!networkAddresses?.fpcAddress) {
      return undefined
    }
    return AztecAddress.fromString(networkAddresses.fpcAddress)
  }

  static async getEmailRegistryAddress(): Promise<AztecAddress | undefined> {
    const networkAddresses = await this.getCurrentNetworkAddresses()
    if (!networkAddresses?.emailRegistry) {
      return undefined
    }
    return AztecAddress.fromString(networkAddresses.emailRegistry)
  }

  static async getIdentityRegistryAddress(): Promise<AztecAddress | undefined> {
    const networkAddresses = await this.getCurrentNetworkAddresses()
    if (!networkAddresses?.identityRegistry) {
      return undefined
    }
    return AztecAddress.fromString(networkAddresses.identityRegistry)
  }

  static async getObsidionDeployerFPC(): Promise<
    { address: AztecAddress; key: string } | undefined
  > {
    const networkAddresses = await this.getCurrentNetworkAddresses()
    if (!networkAddresses?.obsidionDeployerFPC) {
      return undefined
    }
    return {
      address: AztecAddress.fromString(networkAddresses.obsidionDeployerFPC),
      key: networkAddresses.obsidionDeployerFPCSigningKey,
    }
  }

  static async getDripperAddress(): Promise<AztecAddress | undefined> {
    const networkAddresses = await this.getCurrentNetworkAddresses()
    if (!networkAddresses?.dripper) {
      return undefined
    }
    return AztecAddress.fromString(networkAddresses.dripper)
  }

  static async isBurnerInitialized(): Promise<boolean> {
    const networkAddresses = await this.getCurrentNetworkAddresses()
    if (networkAddresses.burnerContract == false) {
      return false
    }
    return true
  }

  static async setWebAuthnModuleAddress(address: string) {
    await this.setNetworkAddresses({ webauthnModule: address })
  }

  static async setBurnerInitialized() {
    await this.setNetworkAddresses({ burnerContract: true })
  }

  static async setDevModuleAddress(address: string) {
    await this.setNetworkAddresses({ devModule: address })
  }

  static async setFpcAddress(address: string) {
    await this.setNetworkAddresses({ fpcAddress: address })
  }

  static async setEmailRegistryAddress(address: string) {
    await this.setNetworkAddresses({ emailRegistry: address })
  }

  static async setIdentityRegistryAddress(address: string) {
    await this.setNetworkAddresses({ identityRegistry: address })
  }

  static async setDripperAddress(address: string) {
    await this.setNetworkAddresses({ dripper: address })
  }

  static async setObsidionAccount(address: string, key: string) {
    await this.setNetworkAddresses({
      obsidionDeployerFPC: address,
      obsidionDeployerFPCSigningKey: key,
    })
  }

  /**
   * Gets deployed contract addresses for a specific network
   * @param networkName The name of the network to get addresses for
   * @returns The deployed contract addresses for the specified network
   */
  public static async getAddressesByNetwork(
    networkName: string,
  ): Promise<DeployedContractAddresses | undefined> {
    const addresses = await this.getStoredAddresses()
    return addresses[networkName]
  }

  /**
   * Stores deployed contract addresses for a specific network
   * @param networkName The name of the network to store addresses for
   * @param addresses The deployed contract addresses to store
   */
  public static async setAddressesByNetwork(
    networkName: string,
    addresses: DeployedContractAddresses,
  ): Promise<void> {
    const storedAddresses = await this.getStoredAddresses()
    storedAddresses[networkName] = addresses
    localStorage.setItem(ADDRESS_STORAGE_KEY, JSON.stringify(storedAddresses))
  }

  public static async importExistingAddressesForNewNetwork(
    networkName: string,
    networkType: string,
  ) {
    const networks = await NetworkStorage.getAllNetworkConfigs()
    const sameExistingNetwork = Object.values(networks).find(
      (network: NetworkConfig) => network.type === networkType,
    )
    if (!sameExistingNetwork) {
      console.log("No existing network found with type", networkType)
      return
    }

    const addresses = await this.getStoredAddresses()
    if (addresses[sameExistingNetwork.name]) {
      const newAddresses = addresses[sameExistingNetwork.name]
      await this.setAddressesByNetwork(networkName, newAddresses)
    }
  }
}
