import { Fq, createPXEClient } from "@aztec/aztec.js"
import { PXE } from "@aztec/circuit-types"
import { AddressStorage, NetworkStorage, getObsidionDeployerFPCWallet } from "src/backend"

export const getTestAccounts = async (pxe?: PXE) => {
  const network = NetworkStorage.getNetworkSync()
  pxe = pxe ?? createPXEClient(network.pxeUrl)

  const obsidionDeployerFPC = await AddressStorage.getObsidionDeployerFPC()
  if (!obsidionDeployerFPC) {
    throw new Error("obsidionDeployerFPC address not found")
  }

  const account = await getObsidionDeployerFPCWallet(
    pxe,
    obsidionDeployerFPC.address,
    Fq.fromString(obsidionDeployerFPC.key),
  )
  return account
}
