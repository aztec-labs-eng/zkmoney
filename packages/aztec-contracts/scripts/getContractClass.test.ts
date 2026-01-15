import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { TokenContractArtifact } from "@aztec/noir-contracts.js/Token"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { computeArtifactHash } from "@aztec/stdlib/contract"
import { describe, it } from "vitest"
// pnpm test scripts/getContractClass.test.ts

// const pxe = createPXEClient("https://pxe.alpha-testnet.aztec.network")
const node = createAztecNodeClient("https://next.devnet.aztec-labs.com")
// const node = createAztecNodeClient("http://localhost:8080")

export async function getArtifactHashByAddress() {
  const address = AztecAddress.fromString(
    "0x179ffabc2686693f6852eb8b0ef7a5c201759af8521e7696a8705a212b411e9c",
  )

  const instance = await node.getContract(address)
  if (!instance) {
    throw new Error("Contract not found")
  }

  console.log("instance: ", instance)

  const classId = instance.currentContractClassId

  const contractClass = await node.getContractClass(classId)
  if (!contractClass) {
    throw new Error("Contract class not found")
  }

  console.log("contractClass: ", contractClass.id.toString())
}

describe("Script", async () => {
  it("script", async () => {
    await getArtifactHashByAddress()
  })
})
