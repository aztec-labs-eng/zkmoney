/**
 * Fund an L2 account's REAL-token (oxideToken/oxide l2Token) balance via the bridge's
 * stored-unclaimed-deposit rail: L1 mint to the deployer, then the sdk's portal deposit rail,
 * driving L2 blocks with filler txs until the L1→L2 message is consumable. Prints the STORE PARAMS
 * the recipient's own PXE needs (`store_deposit` is a free utility sim there; the next transfer
 * claims the deposit lazily in-tx).
 *
 * Usage: tsx scripts/fundSandboxOxideDeposit.ts <recipientL2Address> <amountWei>
 * Output line to parse: `DEPOSIT_PARAMS: {"leafIndex":..,"amount":..,"recipient":..,"messageSecret":..}`
 */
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

  // The sandbox L2 only produces blocks when txs land, so filler txs drive the message to readiness.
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
