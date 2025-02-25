import { AccountState } from "src/types"

// TODO: add chain id...?
export const NETWORK = {
  SANDBOX: "sandbox",
  TESTNET: "testnet", // devnet
  MAINNET: "mainnet",
}

export interface NetworkWalletData {
  accounts: [number, AccountState][]
  currentIndex?: number
  encKeyConfig?: string
}

export class NetworkStorage {
  public static getNetwork() {
    return localStorage.getItem("obsidion_network") || NETWORK.SANDBOX
  }

  public static setNetwork(network: string) {
    localStorage.setItem("obsidion_network", network)
  }

  public static getStorageKeyPrefix() {
    const network = this.getNetwork()
    return `${network}_`
  }
}
