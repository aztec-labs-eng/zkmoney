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
  ContractService,
  getObsidionDeployerFPCWallet,
  OBSIDION_DEPLOYER_SECRET_KEY,
  ObsidionDeployerFPCContract,
  // ObsidionDeployerFPCContractArtifact,
  ObsidionDeployerFPCContractService,
} from "src/backend"

export const getObsidionDeployer = async (pxe: PXE, aztecNode: AztecNode) => {
  // const obsidionDeployerFPC = await AddressStorage.getObsidionDeployerFPC()
  const instance = ContractService.getInstance()
  const address = await instance.getContractAddress("obsidionDeployerFPC")
  if (!address) return
  const key = instance.getMyscContractData("obsidionDeployerFPCSigningKey")
  if (!key) return

  let obsidionDeployerFPCWallet
  try {
    obsidionDeployerFPCWallet = await getObsidionDeployerFPCWallet(
      pxe,
      aztecNode,
      address,
      Fq.fromString(key as string),
    )
    console.log("obsidionDeployerFPCWallet", obsidionDeployerFPCWallet)
  } catch (error) {
    console.error("getObsidionDeployer: error", error)
    try {
      // const contract = await aztecNode.getContract(address)
      // if (!contract) {
      //   throw new Error("Contract not found")
      // }
      // obsidionDeployerFPCWallet = await (
      //   await AccountManager.create(
      //     pxe,
      //     Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
      //     new ObsidionDeployerFPCContractService(GrumpkinScalar.fromString(key), aztecNode),
      //     contract.salt,
      //   )
      // ).getWallet()

      // const RegisteredAccounts = await pxe.getRegisteredAccounts()
      // const isRegistered = RegisteredAccounts.some(
      //   (account) => account.address === contract.address,
      // )
      // if (!isRegistered) {
      //   await pxe.registerAccount(
      //     Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
      //     await computePartialAddress(contract),
      //   )
      // }
      // await pxe.registerContract({
      //   instance: contract,
      //   artifact: ObsidionDeployerFPCContractArtifact,
      // })
      // add slight delay to ensure the contract is registered
      await new Promise((resolve) => setTimeout(resolve, 500))
    } catch (error) {
      throw error
    }
  }

  return obsidionDeployerFPCWallet
}
