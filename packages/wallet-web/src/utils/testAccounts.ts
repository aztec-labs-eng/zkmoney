import { Fq, createPXEClient, PXE } from "@aztec/aztec.js"
import { AddressStorage, NetworkStorage, getObsidionDeployerFPCWallet } from "src/backend"

export const getTestAccount = async (pxe?: PXE) => {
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
