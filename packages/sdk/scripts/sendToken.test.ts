import { describe, it } from "vitest"
import { AztecAddress, createAztecNodeClient, createPXEClient } from "@aztec/aztec.js"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { AZTEC_NODE_URL } from "@obsidion/core/constants"

const PXE_URL = AZTEC_NODE_URL
// const PXE_URL = "https://pxe.obsidion.xyz"
const pxe = createPXEClient(PXE_URL)

const node = createAztecNodeClient("https://https://aztec-testnet-fullnode.zkv.xyz")

export async function sendInPrivate() {
  const account = (await getDeployedTestAccountsWallets(pxe))[0]

  const tokenContract = await TokenContract.at(
    AztecAddress.fromStringUnsafe("0x0aa9d3c542203df2a1975b1924ab94b96b55c6389112150ca8f9406253ec84c3"),
    account,
  )

  const tx = await tokenContract.methods
    .transfer_in_private(
      account.getAddress(),
      AztecAddress.fromStringUnsafe("0x0aa9d3c542203df2a1975b1924ab94b96b55c6389112150ca8f9406253ec84c3"),
      BigInt(1e18),
      0,
    )
    .send()
    .wait()

  console.log("tx: ", tx)
}

describe("Script", async () => {
  it("script", async () => {
    await sendInPrivate()
  })
})
