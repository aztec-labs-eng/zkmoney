/**
 * Fund an L2 account's REAL-token (oxideToken/oxide l2Token) balance via the bridge's
 * stored-unclaimed-deposit rail: L1 mint to the deployer, then the sdk's portal deposit rail,
 * driving L2 blocks with filler txs until the L1→L2 message is consumable. Prints the STORE PARAMS
 * the recipient's own PXE needs (`store_deposit` is a free utility sim there; the next transfer
 * claims the deposit lazily in-tx). Mirrors the sdk's `u9-fund-live.ts` for the local sandbox.
 *
 * Usage: tsx scripts/fundSandboxOxideDeposit.ts <recipientL2Address> <amountWei>
 * Output line to parse: `DEPOSIT_PARAMS: {"leafIndex":..,"amount":..,"recipient":..,"messageSecret":..}`
 */
import { resolve } from "path"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { sendEmptyTxs } from "@obsidion/sdk"
import { depositThroughPortal } from "@obsidion/sdk/test"
import { createPublicClient, createWalletClient, http, parseAbi, toHex, type Address } from "viem"
import { mnemonicToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { createAztecDeploymentWallet } from "./sandboxDeploymentWallet.js"
import { readSandboxManifest, sandboxPortal, sandboxTuple } from "./sandboxManifest.js"

const HERE = resolve(new URL(".", import.meta.url).pathname)
const MANIFEST_JSON = resolve(HERE, "../config-service/generated/oxide/sandbox.json")
const L1_RPC_URL = process.env.L1_RPC_URL || "http://localhost:8545"
const NODE_URL = process.env.AZTEC_NODE_URL || "http://localhost:8080"
const DRIVE_TIMEOUT_MS = 3 * 60 * 1000

const erc20Abi = parseAbi(["function mint(address to, uint256 amount)"])

async function main(): Promise<void> {
  const [recipientArg, amountArg] = process.argv.slice(2)
  if (!recipientArg || !amountArg) {
    throw new Error("usage: fundSandboxOxideDeposit.ts <recipientL2Address> <amountWei>")
  }
  const recipient = AztecAddress.fromStringUnsafe(recipientArg)
  const amount = BigInt(amountArg)

  const tuple = sandboxTuple(readSandboxManifest(MANIFEST_JSON), sandboxPortal())
  const portal = tuple.portal as Address
  const token = tuple.token as Address
  if (!portal || !token) throw new Error("manifest lacks portal/token")

  // The deployer owns the token's mint; it deposits its own fresh balance.
  const account = mnemonicToAccount(ANVIL_TEST_MNEMONIC)
  const depositorKey = toHex(account.getHdKey().privateKey!)
  const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
  const walletClient = createWalletClient({ account, chain: foundry, transport: http(L1_RPC_URL) })
  console.log(`minting ${amount} of ${token}...`)
  await publicClient.waitForTransactionReceipt({
    hash: await walletClient.writeContract({
      address: token,
      abi: erc20Abi,
      functionName: "mint",
      args: [account.address, amount],
    }),
  })

  // The sandbox L2 only produces blocks when txs land, so filler txs drive the message to readiness.
  const { wallet, from, paymentMethod } = await createAztecDeploymentWallet(NODE_URL)
  let params
  try {
    params = await depositThroughPortal({
      l1RpcUrl: L1_RPC_URL,
      node: wallet.node,
      token,
      portal,
      depositorKey,
      recipient: recipient as never,
      amount,
      advance: () => sendEmptyTxs(wallet as never, from as never, 2, paymentMethod as never),
      timeoutMs: DRIVE_TIMEOUT_MS,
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
