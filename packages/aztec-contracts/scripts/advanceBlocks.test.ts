import { describe, it } from "vitest"
import { ContractService, getObsidionDeployerFPCWallet } from "../src/services/index.js"
import { AztecAddress, createAztecNodeClient, createPXEClient, Fq } from "@aztec/aztec.js"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { sendEmptyTx } from "../src/index.js"

const PXE_URL = "http://localhost:8080"
// const PXE_URL = "https://pxe.obsidion.xyz"
const pxe = createPXEClient(PXE_URL)

// pnpm test scripts/fetchTokenBalance.test.ts

export async function fetchTokenBalance() {
  const acc = (await getDeployedTestAccountsWallets(pxe))[0]

  await sendEmptyTx(acc, pxe)
}

describe("Script", async () => {
  it("script", async () => {
    await fetchTokenBalance()
  })
})
