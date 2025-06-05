import { AztecAddress, createAztecNodeClient, createPXEClient, waitForPXE } from "@aztec/aztec.js"
import { TokenContractArtifact } from "@aztec/noir-contracts.js/Token"
import { computeArtifactHash } from "@aztec/stdlib/contract"
import { describe, it } from "vitest"

// pnpm test scripts/getContractClass.test.ts

// const pxe = createPXEClient("https://pxe.alpha-testnet.aztec.network")
const node = createAztecNodeClient("https://full-node.alpha-testnet.aztec.network")

export async function getArtifactHashByAddress() {
  const address = AztecAddress.fromString(
    "0x0150ca41abef8cf86a912a00572536dbc61733f33bbcaf622ce0a9f5ca68cfa0",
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

  console.log("contractClass: ", contractClass)
}

describe("Script", async () => {
  it("script", async () => {
    await getArtifactHashByAddress()
  })
})
