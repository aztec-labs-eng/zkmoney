import { createAztecNodeClient } from "@aztec/aztec.js"
import { describe, it } from "vitest"

const node = createAztecNodeClient("https://aztec-alpha-testnet-fullnode.zkv.xyz")

async function getNodeInfo() {
  console.log("Getting first block...")
  const nodeInfo = await node.getNodeInfo()
  if (!nodeInfo) {
    throw new Error("First block not found")
  }

  console.log("nodeInfo: ", nodeInfo)
}

describe("Script", async () => {
  it("script", async () => {
    await getNodeInfo()
  })
})
