import { AztecAddress } from "@aztec/aztec.js"
import { NetworkStorage, NETWORK } from "./NetworkStorage"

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

const ADDRESS_STORAGE_KEY = "obsidion_addresses"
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

    const network = NetworkStorage.getNetwork().type
    const addresses = await this.fetchDeployedAddresses(network)
    return { [network]: addresses }
  }

  private static async getCurrentNetworkAddresses(): Promise<DeployedContractAddresses> {
    const network = NetworkStorage.getNetwork().type
    const addresses = await this.getStoredAddresses()
    return addresses[network]
  }

  private static async setNetworkAddresses(updates: Partial<DeployedContractAddresses>) {
    const network = NetworkStorage.getNetwork().type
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
}
