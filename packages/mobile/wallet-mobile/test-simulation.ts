import { AztecAddress, PXE, AztecNode } from "@aztec/aztec.js"
import { TokenContract } from "@obsidion/sdk"
import { getInitialTestAccountsManagers } from "@aztec/accounts/testing"
import { ContractService } from "@obsidion/sdk"

export const testSimulation = async (pxe: PXE, node: AztecNode) => {
  console.log("testSimulation...")
  const accountManager = (await getInitialTestAccountsManagers(pxe))[0]
  await accountManager.register()
  const wallet = await accountManager.getWallet()
  console.log("wallet: ", wallet.getAddress().toString())

  const wethAddress = AztecAddress.fromString(
    "0x26d6674f54a2514526b930b00b1b9ad56435d77508fd7374c190dc509fe7c8a9",
  )

  const wethContractInstance = await node.getContract(wethAddress)
  console.log("wethContractInstance: ", wethContractInstance?.address.toString())
  if (!wethContractInstance) {
    throw new Error("WETH contract not found")
  }

  console.log("getting weth artifact...")
  const wethArtifact = await ContractService.getInstance().getArtifactForContract("WETH")
  console.log("wethArtifact: ", wethArtifact?.name)
  if (!wethArtifact) {
    throw new Error("WETH artifact not found")
  }

  console.log("getting weth contract metadata...")
  const contractMetadata = await pxe.getContractMetadata(wethAddress)
  if (!contractMetadata.contractInstance) {
    throw new Error("WETH contract not found")
  }

  console.log("contractMetadata: ", contractMetadata !== undefined)

  if (!contractMetadata.contractInstance) {
    console.log("registering wethContract...")
    await pxe.registerContract({
      instance: wethContractInstance,
      artifact: wethArtifact,
    })
  }

  console.log("wethContract registered")

  const wethContract = await TokenContract.at(wethContractInstance.address, wethArtifact, wallet)

  console.log("getting weth balance...")
  const ret = await wethContract.methods
    .balance_of_private(wallet.getAddress())
    .simulate({ from: wallet.getAddress() })
  console.log("WETH balance: ", BigInt(ret.toString()))
}
