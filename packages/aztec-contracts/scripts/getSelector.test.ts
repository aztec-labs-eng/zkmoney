import { describe, it } from "vitest"
import { ContractService, getObsidionDeployerFPCWallet } from "../src/services/index.js"
import {
  AztecAddress,
  ContractArtifact,
  createAztecNodeClient,
  createPXEClient,
  Fq,
  Fr,
  FunctionAbi,
  FunctionSelector,
  loadContractArtifact,
  NoirCompiledContract,
} from "@aztec/aztec.js"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { computeInitializationHash } from "@aztec/stdlib/contract"
import ObsidionAccountArtifact from "../contracts/_account/target/_obsidion_account-ObsidionAccount.json"

const PXE_URL = "http://localhost:8080"
// const PXE_URL = "https://pxe.obsidion.xyz"
const pxe = createPXEClient(PXE_URL)

const node = createAztecNodeClient("https://full-node.alpha-testnet.aztec.network")

// pnpm test scripts/fetchTokenBalance.test.ts

export async function getSelector() {
  const artifact = loadContractArtifact(ObsidionAccountArtifact as NoirCompiledContract)
  const constructorAbi = getContractFunctionAbi("constructor", artifact)
  const args = [Fr.random().toField()]

  if (!constructorAbi) {
    return Fr.ZERO
  }
  const selector = await FunctionSelector.fromNameAndParameters(
    constructorAbi.name,
    constructorAbi.parameters,
  )
  console.log("selector: ", selector)

  const initHash = await computeInitializationHash(constructorAbi, args)
  console.log("initHash: ", initHash)
}

describe("Script", async () => {
  it("script", async () => {
    await getSelector()
  })
})

export function getContractFunctionAbi(
  functionName: string,
  contractArtifact: ContractArtifact,
): FunctionAbi | undefined {
  return (
    contractArtifact.functions.find((f) => f.name === functionName) ??
    contractArtifact.nonDispatchPublicFunctions.find((f) => f.name === functionName)
  )
}
