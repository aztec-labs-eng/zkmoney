import { createAztecNodeClient, loadContractArtifact } from "@aztec/aztec.js"
import { computeArtifactHash, getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { describe, it } from "vitest"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { AccountEscrowContract } from "../src"

// pnpm test scripts/getArtifactHashByArtifact.test.ts

export async function getArtifactHashByArtifact() {
  // const artifactJson = await import(
  //   "../src/artifacts/target/account_escrow/account_escrow-AccountEscrow.json"
  const artifactJson = await import(
    "../src/artifacts/target/wonderland_token/token_contract-Token.json"
  )
  const artifact = loadContractArtifact(artifactJson as unknown as NoirCompiledContract)
  const artifactHash = await computeArtifactHash(artifact)
  console.log("artifactHash: ", artifactHash.toString())

  // class id
  const contractClass = await getContractClassFromArtifact(artifact)
  console.log("contractClass: ", contractClass)
}

describe("Script", async () => {
  it("script", async () => {
    await getArtifactHashByArtifact()
  })
})
