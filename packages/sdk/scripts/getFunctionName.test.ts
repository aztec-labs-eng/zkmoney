import { describe, it } from "vitest"
import { AztecAddress, Fr, FunctionSelector } from "@aztec/aztec.js"
import { TokenContractArtifact } from "@aztec/noir-contracts.js/Token"

// pnpm test scripts/fetchTokenBalance.test.ts

async function getFunctionName() {
  const address = AztecAddress.fromStringUnsafe(
    "0x1005648a13b75d98816ae869a5ac19bb5c008da76c37c811e5663c6dcb491eed",
  )
  const selector = Fr.fromString("0x2a6e303d")
  const functionName = "transfer_in_private"
  const artifact = TokenContractArtifact

  const parameters = artifact.functions.find((f) => f.name === functionName)?.parameters
  console.log("parameters: ", parameters)

  if (!parameters) {
    throw new Error("Parameters not found")
  }

  const functionSelector = await FunctionSelector.fromNameAndParameters(functionName, parameters)
  console.log("functionSelector: ", functionSelector.toString())
}

describe("Script", async () => {
  it("script", async () => {
    await getFunctionName()
  })
})
