import { AztecAddress } from "@aztec/aztec.js"
import { NetworkStorage, NETWORK } from "./NetworkStorage"

type DeployedContractAddresses = {
  webauthnModule: string
  tokens: {
    ETH: string
    DAI: string
    USDC: string
  }
  fpcContract: string
  emailRegistry: string
}

const HARDCODED_ADDRESSES: Record<string, DeployedContractAddresses> = {
  [NETWORK.REMOTE_SANDBOX]: {
    webauthnModule: "0x0a95886d8ad2138fc586c65c0683ca060686497d750c9af65e9f88c186a6a5ab",
    tokens: {
      ETH: "0x1cfea6e75cbed882324f58382668d2592bcd51ad7a88cbb31be54ef80492e255",
      DAI: "0x245eebb3bc50a6010b4b3783f3efb9534ec6216e269976cf5d1cccdf2ec6f700",
      USDC: "0x29facc29f721cd0170372a0c7ac2cfd3b6355ab4dd3e87263f76c9bd4d26a483",
    },
    fpcContract: "0x0a7cd9a4277f61928e45ffeec3cd0c42981d62dfc2f707558af4130cd7a4e42d",
    emailRegistry: "0x0ba7698f1b856be6075d8736a2f19eeebcaba624075c9a48eb69b91bea0825b4",
  },
}

const ADDRESS_STORAGE_KEY = "obsidion_addresses"

export class AddressStorage {
  private static ensureInitialized() {
    const network = NetworkStorage.getNetwork()
    const stored = localStorage.getItem(ADDRESS_STORAGE_KEY)
    if (!stored) {
      // Initialize with hardcoded addresses if nothing in localStorage
      const addresses = HARDCODED_ADDRESSES[network]
      localStorage.setItem(ADDRESS_STORAGE_KEY, JSON.stringify({ [network]: addresses }))
    }
  }

  private static fetchDeployedAddresses(network: string): DeployedContractAddresses {
    if (network !== NETWORK.REMOTE_SANDBOX) {
      throw new Error(`Unsupported network: ${network}`)
    }

    // store hardcoded addresses in localstorage mapped by network
    const addresses = HARDCODED_ADDRESSES[network]
    const existingAddresses = localStorage.getItem(ADDRESS_STORAGE_KEY)
    const storedAddresses = existingAddresses
      ? { ...JSON.parse(existingAddresses), [network]: addresses }
      : { [network]: addresses }
    localStorage.setItem(ADDRESS_STORAGE_KEY, JSON.stringify(storedAddresses))
    return addresses
  }

  private static getStoredAddresses(): Record<string, DeployedContractAddresses> {
    this.ensureInitialized()
    const stored = localStorage.getItem(ADDRESS_STORAGE_KEY)
    return stored ? JSON.parse(stored) : this.fetchDeployedAddresses(NetworkStorage.getNetwork())
  }

  private static getCurrentNetworkAddresses(): DeployedContractAddresses {
    const network = NetworkStorage.getNetwork()
    console.log("[AddressStorage] getCurrentNetworkAddresses", network)
    return this.getStoredAddresses()[network]
  }

  private static setNetworkAddresses(updates: Partial<DeployedContractAddresses>) {
    const network = NetworkStorage.getNetwork()
    const addresses = this.getStoredAddresses()
    addresses[network] = { ...addresses[network], ...updates }
    localStorage.setItem(ADDRESS_STORAGE_KEY, JSON.stringify(addresses))
  }

  static getTokenAddresses() {
    const networkAddresses = this.getCurrentNetworkAddresses()
    if (!networkAddresses?.tokens) {
      return undefined
    }
    return networkAddresses.tokens
  }

  static getWebAuthnModuleAddress(): AztecAddress | undefined {
    const networkAddresses = this.getCurrentNetworkAddresses()
    if (!networkAddresses?.webauthnModule) {
      return undefined
    }
    return AztecAddress.fromString(networkAddresses.webauthnModule)
  }

  static getFpcAddress(): AztecAddress | undefined {
    const networkAddresses = this.getCurrentNetworkAddresses()
    if (!networkAddresses?.fpcContract) {
      return undefined
    }
    return AztecAddress.fromString(networkAddresses.fpcContract)
  }

  static getEmailRegistryAddress(): AztecAddress | undefined {
    const networkAddresses = this.getCurrentNetworkAddresses()
    if (!networkAddresses?.emailRegistry) {
      return undefined
    }
    return AztecAddress.fromString(networkAddresses.emailRegistry)
  }

  static setTokenAddresses(
    addresses: (typeof HARDCODED_ADDRESSES)[typeof NETWORK.MAINNET]["tokens"],
  ) {
    this.setNetworkAddresses({ tokens: addresses })
  }

  static setWebAuthnModuleAddress(address: string) {
    this.setNetworkAddresses({ webauthnModule: address })
  }

  static setFpcAddress(address: string) {
    this.setNetworkAddresses({ fpcContract: address })
  }

  static setEmailRegistryAddress(address: string) {
    this.setNetworkAddresses({ emailRegistry: address })
  }
}
