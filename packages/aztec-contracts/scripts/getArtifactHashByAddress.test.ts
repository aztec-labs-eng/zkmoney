import { AztecAddress, createAztecNodeClient, createPXEClient, waitForPXE } from "@aztec/aztec.js"
import { TokenContractArtifact } from "@aztec/noir-contracts.js/Token"
import { computeArtifactHash } from "@aztec/stdlib/contract"
import { describe, it } from "vitest"

// pnpm test scripts/getArtifactHashByAddress.test.ts
const node = createAztecNodeClient("https://aztec-testnet-fullnode.zkv.xyz")

export async function getArtifactHashByAddress() {
  const instance = await node.getContract(
    AztecAddress.fromString("0x0c8912beccec01f90f1aba1fc04c8021acfc57bb311d12f06f155fcf2b6376c6"),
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

  const artifact = TokenContractArtifact
  const artifactHash = await computeArtifactHash(artifact)

  if (artifactHash.toString() !== contractClass.artifactHash.toString()) {
    throw new Error("Artifact hash mismatch")
  }
}

describe("Script", async () => {
  it("script", async () => {
    await getArtifactHashByAddress()
  })
})
