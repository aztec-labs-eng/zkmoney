import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { sendEmptyTxs } from "@obsidion/sdk"
import { toHex, type Address } from "viem"
import { mnemonicToAccount } from "viem/accounts"
import { depositSandboxToken } from "./lib/sandboxTokenDeposit.js"
import { createAztecDeploymentWallet } from "./sandboxDeploymentWallet.js"
import { readSandboxManifest, sandboxPortal, sandboxTuple } from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

const L1_RPC_URL = process.env.L1_RPC_URL || "http://localhost:8545"
const NODE_URL = process.env.AZTEC_NODE_URL || "http://localhost:8080"

async function main(): Promise<void> {
  const [recipientArg, amountArg] = process.argv.slice(2)
  if (!recipientArg || !amountArg) {
    throw new Error("usage: fundSandboxOxideDeposit.ts <recipientL2Address> <amountWei>")
  }
  const recipient = AztecAddress.fromStringUnsafe(recipientArg)
  const amount = BigInt(amountArg)

  const tuple = sandboxTuple(readSandboxManifest(SANDBOX_MANIFEST_PATH), sandboxPortal())
  const portal = tuple.portal as Address
  const token = tuple.token as Address
  if (!portal || !token) throw new Error("manifest lacks portal/token")

  const { wallet, from, paymentMethod } = await createAztecDeploymentWallet(NODE_URL)
  let params
  try {
    console.log(`minting ${amount} of ${token}...`)
    params = await depositSandboxToken({
      l1RpcUrl: L1_RPC_URL,
      node: wallet.node,
      token,
      portal,
      depositorKey: toHex(mnemonicToAccount(ANVIL_TEST_MNEMONIC).getHdKey().privateKey!),
      recipient: recipient as never,
      amount,
      advance: () => sendEmptyTxs(wallet, from, 2, paymentMethod),
      log: (entry) => console.log(JSON.stringify(entry)),
    })
  } finally {
    await wallet.stop()
  }

  console.log("DEPOSIT_PARAMS: " + JSON.stringify(params))
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
