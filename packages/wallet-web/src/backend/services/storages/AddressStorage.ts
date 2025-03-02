import { AztecAddress } from "@aztec/aztec.js"
import { NetworkStorage, NETWORK, defaultNetworks } from "./NetworkStorage"

type DeployedContractAddresses = {
  obsidionAccount: string
  obsidionAccountSigningKey: string
  webauthnModule: string
  tokens: {
    ETH: string
    DAI: string
    USDC: string
  }
  fpcAddress: string
  emailRegistry: string
}

const emptyDeployedAddresses: DeployedContractAddresses = {
  obsidionAccount: "",
  obsidionAccountSigningKey: "",
  webauthnModule: "",
  tokens: {
    ETH: "",
    DAI: "",
    USDC: "",
  },
  fpcAddress: "",
  emailRegistry: "",
}

export const ADDRESS_STORAGE_KEY = "obsidion_addresses"
const SERVER_URL = "https://registry.obsidion.xyz/addresses"

export class AddressStorage {
  private static async fetchDeployedAddresses(network: string): Promise<DeployedContractAddresses> {
    if (network !== NETWORK.DEVNET) {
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
      console.log("[AddressStorage] Fetched deployed addresses", data)
    } catch (error) {
      console.error("[AddressStorage] Error fetching deployed addresses", error)
      throw error
    }

    if (!data) {
      throw new Error("No data returned from server")
    }

    const addresses = data[network]

    const existingAddresses = localStorage.getItem(ADDRESS_STORAGE_KEY)
    const storedAddresses = existingAddresses
      ? { ...JSON.parse(existingAddresses), [network]: addresses }
      : { [network]: addresses }
    localStorage.setItem(ADDRESS_STORAGE_KEY, JSON.stringify(storedAddresses))
    return addresses
  }

  private static async getStoredAddresses(): Promise<Record<string, DeployedContractAddresses>> {
    const stored = localStorage.getItem(ADDRESS_STORAGE_KEY)
    if (stored) {
      return JSON.parse(stored)
    }

    const network = NetworkStorage.getNetwork()
    const addresses = await this.fetchDeployedAddresses(network.type)
    return { [network.name]: addresses }
  }

  private static async getCurrentNetworkAddresses(): Promise<DeployedContractAddresses> {
    const network = NetworkStorage.getNetwork()
    const networkKey = network.name
    const addresses = await this.getStoredAddresses()

    // Check if the current network key exists in addresses
    if (!addresses[networkKey] && network.id === defaultNetworks[0].id) {
      // If not, fetch and store addresses for this network
      // a condiiton: it should be the same devnet
      const newAddresses = await this.fetchDeployedAddresses(network.type)
      addresses[networkKey] = newAddresses
      localStorage.setItem(ADDRESS_STORAGE_KEY, JSON.stringify(addresses))
    }

    return addresses[networkKey]
  }

  private static async setNetworkAddresses(updates: Partial<DeployedContractAddresses>) {
    const network = NetworkStorage.getNetwork().name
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

  static async getObsidionAccount(): Promise<{ address: AztecAddress; key: string } | undefined> {
    const networkAddresses = await this.getCurrentNetworkAddresses()
    console.log("[AddressStorage] Fetching obsidion account for network", networkAddresses)
    if (!networkAddresses?.obsidionAccount) {
      return undefined
    }
    return {
      address: AztecAddress.fromString(networkAddresses.obsidionAccount),
      key: networkAddresses.obsidionAccountSigningKey,
    }
  }

  static setWebAuthnModuleAddress(address: string) {
    this.setNetworkAddresses({ webauthnModule: address })
  }

  static setFpcAddress(address: string) {
    this.setNetworkAddresses({ fpcAddress: address })
  }

  static setEmailRegistryAddress(address: string) {
    this.setNetworkAddresses({ emailRegistry: address })
  }

  static setObsidionAccount(address: string, key: string) {
    this.setNetworkAddresses({ obsidionAccount: address, obsidionAccountSigningKey: key })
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

  /**
   * Checks if a network has registered addresses
   * @param networkName The name of the network to check
   * @returns True if the network has addresses stored, false otherwise
   */
  public static async hasAddressesForNetwork(networkName: string): Promise<boolean> {
    const addresses = await this.getStoredAddresses()
    return !!addresses[networkName]
  }
}
