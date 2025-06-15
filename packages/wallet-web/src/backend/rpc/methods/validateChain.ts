import { chains } from "@nemi-fi/wallet-sdk"
import { NETWORK, NetworkStorage } from "src/backend/storages"
import { assert } from "ts-essentials"

export const validateChain = (chainId: string) => {
  const network = NetworkStorage.getNetworkSync()
  let expectedChainId = ""
  if (network.type === NETWORK.SANDBOX) {
    expectedChainId = chains.sandbox.id.toString()
  } else if (network.type === NETWORK.TESTNET) {
    expectedChainId = chains.testnet.id.toString()
  } else {
    throw new Error("Invalid network type")
  }
  assert(expectedChainId === chainId, "Chain ID mismatch. Current Wallet Network: " + network.type)
}
