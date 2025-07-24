import { AztecAddress, createAztecNodeClient, createPXEClient, waitForPXE } from "@aztec/aztec.js"
import { TokenContractArtifact } from "@aztec/noir-contracts.js/Token"
import { computeArtifactHash } from "@aztec/stdlib/contract"
import { describe, it } from "vitest"

// pnpm test scripts/getContractClass.test.ts

// const pxe = createPXEClient("https://pxe.alpha-testnet.aztec.network")
// const node = createAztecNodeClient("https://full-node.alpha-testnet.aztec.network")
const node = createAztecNodeClient("http://localhost:8080")

export async function getArtifactHashByAddress() {
  const address = AztecAddress.fromString(
    "0x034d28b22413f33f8a9e1410178d392554daaf1e1250df1e5b473ab563d0c83c",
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
