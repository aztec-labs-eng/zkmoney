import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { Fq, createPXEClient } from "@aztec/aztec.js"
import { PXE } from "@aztec/circuit-types"
import { AddressStorage, NetworkStorage } from "src/backend"
import { getSchnorrWallet } from "@aztec/accounts/schnorr"

export const getTestAccounts = async (pxe?: PXE) => {
  console.log("getTestAccounts...")

  const network = NetworkStorage.getNetwork()
  pxe = pxe ?? createPXEClient(network.pxeUrl)

  if (network.type === "devnet") {
    const obsidionAccount = await AddressStorage.getObsidionAccount()
    if (!obsidionAccount) {
      throw new Error("Obsidian account address not found")
    }

    const account = await getSchnorrWallet(
      pxe,
      obsidionAccount.address,
      Fq.fromString(obsidionAccount.key),
    )
    return [account]
  } else if (network.type === "sandbox") {
    const accs = await getDeployedTestAccountsWallets(pxe)
    return accs
  }

  throw new Error(`Unsupported network: ${network}`)
}
