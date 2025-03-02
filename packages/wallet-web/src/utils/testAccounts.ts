import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { AccountManager, Fq, Fr, createPXEClient } from "@aztec/aztec.js"
import { PXE } from "@aztec/circuit-types"
import { AddressStorage, NetworkStorage } from "src/backend"
import { getSchnorrWallet, SchnorrAccountContract } from "@aztec/accounts/schnorr"

export const getTestAccounts = async (pxe?: PXE) => {
  console.log("getTestAccounts...")

  const network = NetworkStorage.getNetwork()
  console.log("network: ", network)
  pxe = pxe ?? createPXEClient(network.pxeUrl)
  console.log("pxe: ", pxe)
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
    console.log("getting deployed test accounts")
    const accs = await getDeployedTestAccountsWallets(pxe)
    console.log("accs: ", accs)

    if (accs.length === 0) {
      const wallet = await deployTestAccount(pxe)
      return [wallet]
    }
    return accs
  }

  throw new Error(`Unsupported network: ${network}`)
}

const deployTestAccount = async (pxe: PXE) => {
  const secretKey = new Fr(0)
  const signinigKey = Fq.random()
  console.log("signinigKey:", signinigKey.toString())

  const accountContract = new SchnorrAccountContract(signinigKey)
  const account = await AccountManager.create(pxe, secretKey, accountContract)
  const wallet = await account.register()
  await account.deploy().wait()

  AddressStorage.setObsidionAccount(wallet.getAddress().toString(), signinigKey.toString())

  return wallet
}
