import { Fq, PXE } from "@aztec/aztec.js"
import { AddressStorage, getObsidionDeployerFPCWallet } from "src/backend"

export const getObsidionDeployer = async (pxe: PXE) => {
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
