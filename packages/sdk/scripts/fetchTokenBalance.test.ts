import { describe, it } from "vitest"
import { ContractService } from "../src/services/index.js"
import { AztecAddress, createAztecNodeClient, createPXEClient } from "@aztec/aztec.js"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { Network } from "@obsidion/sdk"
import { AZTEC_NODE_URL } from "@obsidion/core/constants"

const PXE_URL = AZTEC_NODE_URL
// const PXE_URL = "https://pxe.obsidion.xyz"
const pxe = createPXEClient(PXE_URL)

const node = createAztecNodeClient("https://https://aztec-testnet-fullnode.zkv.xyz")

// pnpm test scripts/fetchTokenBalance.test.ts

export async function fetchTokenBalance() {
  ContractService.getInstance(node, pxe, Network.TESTNET)
  const account = (await getDeployedTestAccountsWallets(pxe))[0]

  const tokenContract = await TokenContract.at(
    AztecAddress.fromStringUnsafe("0x0aa9d3c542203df2a1975b1924ab94b96b55c6389112150ca8f9406253ec84c3"),
    account,
  )

  const balance = await tokenContract.methods
    .balance_of_private(
      AztecAddress.fromStringUnsafe("0x0aa9d3c542203df2a1975b1924ab94b96b55c6389112150ca8f9406253ec84c3"),
    )
    .simulate()
  console.log("balance: ", balance)
}

describe("Script", async () => {
  it("script", async () => {
    await fetchTokenBalance()
  })
})
