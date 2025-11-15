// import { chains } from "@nemi-fi/wallet-sdk"
// import { chains } from "../sdk-mock"
import { Hex } from "ox"
import { NETWORK, NetworkStorage } from "src/backend/storages"
import { assert } from "ts-essentials"

export const validateChain = async (chainId: string) => {
  const network = await NetworkStorage.get().getNetwork()
  let expectedChainId = 0
  // if (network.type === NETWORK.SANDBOX) {
  //   expectedChainId = chains.sandbox.id
  // } else if (network.type === NETWORK.TESTNET) {
  //   expectedChainId = chains.testnet.id
  // } else {
  //   throw new Error("Invalid network type")
  // }
  const chainIdNumber = Hex.toNumber(chainId as `0x${string}`)
  assert(
    expectedChainId === chainIdNumber,
    "Chain ID mismatch. Current Wallet Network: " + network.type,
  )
}
