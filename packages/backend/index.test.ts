import { describe, it } from "vitest"
import { deployContracts } from "./index.js"
import { createPXEClient } from "@aztec/aztec.js"

// pnpm test index.test.ts

// Why using test to deploy?: cuz zkpassport/utils didn't work with "node ts-node/esm...."" script

// const PXE_URL = "http://localhost:8081"
// const PXE_URL = "http://localhost:8080"
const PXE_URL = "https://pxe.obsidion.xyz"
const pxe = createPXEClient(PXE_URL)

// const L1_RPC_URL = "http://localhost:8545"
// const NETWORK_NAME = "sandbox"
const L1_RPC_URL = "http://34.169.72.63:8545"
const NETWORK_NAME = "devnet"

describe("Backend", async () => {
  it("should be able to deploy contracts", async () => {
    await deployContracts(pxe, L1_RPC_URL, NETWORK_NAME)
  })
})
