import { createAztecNodeClient, loadContractArtifact } from "@aztec/aztec.js"
import { computeArtifactHash, computeContractClassId } from "@aztec/stdlib/contract"
import { describe, it } from "vitest"
import TokenContractArtifactJson from "./token_contract-Token.json"
import { NoirCompiledContract } from "@aztec/stdlib/noir"

// pnpm test scripts/getArtifactHashByArtifact.test.ts

export async function getArtifactHashByArtifact() {
  const artifact = loadContractArtifact(TokenContractArtifactJson as NoirCompiledContract)
  const artifactHash = await computeArtifactHash(artifact)
  console.log("artifactHash: ", artifactHash.toString())

  // class id
}

describe("Script", async () => {
  it("script", async () => {
    await getArtifactHashByArtifact()
  })
})
