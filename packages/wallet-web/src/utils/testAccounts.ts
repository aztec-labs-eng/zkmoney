import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { Fq, createPXEClient } from "@aztec/aztec.js"
import { PXE } from "@aztec/circuit-types"
import { getDefaultPXEURL } from "./constants"
import { AddressStorage, NetworkStorage } from "src/backend"
import { getSchnorrWallet } from "@aztec/accounts/schnorr"

export const getTestAccounts = async (pxe?: PXE) => {
  console.log("getTestAccounts...")

  pxe = pxe ?? createPXEClient(localStorage.getItem("obsidion_pxe_url") || getDefaultPXEURL())

  const network = NetworkStorage.getNetwork()
  if (network === "devnet") {
    const obsidionAccount = await AddressStorage.getObsidionAccount()
    console.log("obsidionAccount", obsidionAccount)
    if (!obsidionAccount) {
      throw new Error("Obsidian account address not found")
    }

    console.log("address", obsidionAccount.address.toString())
    const account = await getSchnorrWallet(
      pxe,
      obsidionAccount.address,
      Fq.fromString(obsidionAccount.key),
    )
    console.log("account", account.getAddress().toString())
    return [account]
  } else if (network === "sandbox") {
    const accs = await getDeployedTestAccountsWallets(pxe)
    return accs
  }

  throw new Error(`Unsupported network: ${network}`)
}
