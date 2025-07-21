import { describe, it } from "vitest"
import { EcdsaK256ModuleContractArtifact } from "../src/artifacts/EcdsaK256Module"

const getReturnTypes = async () => {
  const functionName = "get_current_pubkey_index"
  const artifact = EcdsaK256ModuleContractArtifact
  console.log("artifact.functions", artifact.functions[0])

  console.log(
    "artifact.functions.map((f) => f.name)",
    artifact.functions.map((f) => f.name),
  )
  console.log(
    "ee",
    artifact.functions.find((f) => f.name === functionName),
  )
  console.log(
    "artifact.functions.find((f) => f.name === functionName)?.returnTypes",
    artifact.functions.find((f) => f.name === functionName)?.returnTypes,
  )
}

describe("Script", async () => {
  it("script", async () => {
    await getReturnTypes()
  })
})
