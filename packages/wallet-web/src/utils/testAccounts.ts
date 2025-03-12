import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { AccountManager, Fq, Fr, createPXEClient } from "@aztec/aztec.js"
import { PXE } from "@aztec/circuit-types"
import {
  AddressStorage,
  NetworkStorage,
  ObsidionDeployerFPCContractClass,
  getObsidionDeployerFPCWallet,
} from "src/backend"

export const getTestAccounts = async (pxe?: PXE) => {
  const network = NetworkStorage.getNetwork()
  pxe = pxe ?? createPXEClient(network.pxeUrl)

  if (network.type === "devnet") {
    const obsidionDeployerFPC = await AddressStorage.getObsidionDeployerFPC()
    if (!obsidionDeployerFPC) {
      throw new Error("obsidionDeployerFPC address not found")
    }

    const account = await getObsidionDeployerFPCWallet(
      pxe,
      obsidionDeployerFPC.address,
      Fq.fromString(obsidionDeployerFPC.key),
    )
    return [account]
  } else if (network.type === "sandbox") {
    // TOODO: use obsidion deployer even in sandbox.
    const accs = await getDeployedTestAccountsWallets(pxe)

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

  const accountContract = new ObsidionDeployerFPCContractClass(signinigKey)
  const account = await AccountManager.create(pxe, secretKey, accountContract)
  const wallet = await account.register()
  await account.deploy().wait()

  AddressStorage.setObsidionAccount(wallet.getAddress().toString(), signinigKey.toString())

  return wallet
}
