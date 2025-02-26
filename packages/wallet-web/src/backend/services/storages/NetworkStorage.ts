import { AccountState } from "src/types"

// TODO: add chain id...?
export const NETWORK = {
  SANDBOX: "sandbox", // whatever localhost
  DEVNET: "devnet", // pxe.obsidion.xyz
  TESTNET: "testnet",
  MAINNET: "mainnet",
}

export interface NetworkWalletData {
  accounts: [number, AccountState][]
  currentIndex?: number
}

const NETWORK_STORAGE_KEY = "obsidion_network"

export class NetworkStorage {
  public static getNetwork() {
    const network = localStorage.getItem(NETWORK_STORAGE_KEY)
    if (!network) {
      localStorage.setItem(NETWORK_STORAGE_KEY, NETWORK.DEVNET)
      return NETWORK.DEVNET
    }
    return network
  }

  public static setNetwork(network: string) {
    localStorage.setItem(NETWORK_STORAGE_KEY, network)
  }

  public static getStorageKeyPrefix() {
    const network = this.getNetwork()
    return `${network}_`
  }

  public static isProd() {
    return this.getNetwork() === NETWORK.DEVNET
  }
}
