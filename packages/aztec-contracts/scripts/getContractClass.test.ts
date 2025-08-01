import { AztecAddress, createAztecNodeClient, createPXEClient, waitForPXE } from "@aztec/aztec.js"
import { TokenContractArtifact } from "@aztec/noir-contracts.js/Token"
import { computeArtifactHash } from "@aztec/stdlib/contract"
import { describe, it } from "vitest"
// pnpm test scripts/getContractClass.test.ts

// const pxe = createPXEClient("https://pxe.alpha-testnet.aztec.network")
const node = createAztecNodeClient("https://aztec-alpha-testnet-fullnode.zkv.xyz")
// const node = createAztecNodeClient("http://localhost:8080")

export async function getArtifactHashByAddress() {
  const address = AztecAddress.fromString(
    "0x22bf5c81d1b8c6f66c63ca12a3a9b01c08ada9e695f7c451bb68edc52febfbf5",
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
