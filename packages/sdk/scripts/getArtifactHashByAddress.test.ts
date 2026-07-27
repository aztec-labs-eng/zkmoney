import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { TokenContractArtifact } from "@aztec/noir-contracts.js/Token"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { computeArtifactHash } from "@aztec/stdlib/contract"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { describe, it } from "vitest"
import { TESTNET_NODE_URL } from "@obsidion/core/constants"

// pnpm test scripts/getArtifactHashByAddress.test.ts
const node = createAztecNodeClient(TESTNET_NODE_URL)

export async function getArtifactHashByAddress() {
  const instance = await node.getContract(
    AztecAddress.fromStringUnsafe("0x179ffabc2686693f6852eb8b0ef7a5c201759af8521e7696a8705a212b411e9c"),
  )
  if (!instance) {
    throw new Error("Contract not found")
  }

  const classId = instance.currentContractClassId

  const contractClass = await node.getContractClass(classId)
  if (!contractClass) {
    throw new Error("Contract class not found")
  }

  console.log("contractClass.artifactHash: ", contractClass.artifactHash)

  // const artifact = await import("@defi-wonderland/aztec-standards/current/artifacts/Token.js")
  const artifact = await import(
    "../src/artifacts/target/wonderland_token/token_contract-Token.json"
  )
  const artifactHash = await computeArtifactHash(
    loadContractArtifact(artifact as unknown as NoirCompiledContract),
  )

  if (artifactHash.toString() !== contractClass.artifactHash.toString()) {
    throw new Error("Artifact hash mismatch")
  }
}

describe("Script", async () => {
  it("script", async () => {
    await getArtifactHashByAddress()
  })
})
