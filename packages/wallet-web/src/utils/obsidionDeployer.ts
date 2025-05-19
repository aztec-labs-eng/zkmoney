import {
  AccountManager,
  AztecNode,
  Fq,
  Fr,
  GrumpkinScalar,
  loadContractArtifact,
  PXE,
} from "@aztec/aztec.js"
import { computePartialAddress } from "@aztec/stdlib/contract"
import {
  AddressStorage,
  getObsidionDeployerFPCWallet,
  OBSIDION_DEPLOYER_SECRET_KEY,
  ObsidionDeployerFPCContract,
  ObsidionDeployerFPCContractArtifact,
  ObsidionDeployerFPCContractService,
} from "src/backend"

export const getObsidionDeployer = async (pxe: PXE, aztecNode: AztecNode) => {
  const obsidionDeployerFPC = await AddressStorage.getObsidionDeployerFPC()
  console.log("obsidionDeployerFPC", obsidionDeployerFPC)
  if (!obsidionDeployerFPC) {
    throw new Error("obsidionDeployerFPC address not found")
  }

  let obsidionDeployerFPCWallet
  try {
    obsidionDeployerFPCWallet = await getObsidionDeployerFPCWallet(
      pxe,
      aztecNode,
      obsidionDeployerFPC.address,
      Fq.fromString(obsidionDeployerFPC.key),
    )
    console.log("obsidionDeployerFPCWallet", obsidionDeployerFPCWallet)
  } catch (error) {
    console.error("getObsidionDeployer: error", error)
    try {
      const contract = await aztecNode.getContract(obsidionDeployerFPC.address)
      if (!contract) {
        throw new Error("Contract not found")
      }
      obsidionDeployerFPCWallet = await (
        await AccountManager.create(
          pxe,
          Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
          new ObsidionDeployerFPCContractService(
            GrumpkinScalar.fromString(obsidionDeployerFPC.key),
            aztecNode,
          ),
          contract.salt,
        )
      ).getWallet()

      const RegisteredAccounts = await pxe.getRegisteredAccounts()
      const isRegistered = RegisteredAccounts.some(
        (account) => account.address === contract.address,
      )
      if (!isRegistered) {
        await pxe.registerAccount(
          Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
          await computePartialAddress(contract),
        )
      }
      await pxe.registerContract({
        instance: contract,
        artifact: ObsidionDeployerFPCContractArtifact,
      })
      // add slight delay to ensure the contract is registered
      await new Promise((resolve) => setTimeout(resolve, 500))
    } catch (error) {
      throw error
    }
  }

  return obsidionDeployerFPCWallet
}
