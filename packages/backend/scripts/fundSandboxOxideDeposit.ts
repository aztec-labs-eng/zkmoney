/**
 * Fund an L2 account's REAL-token (oxideToken/oxide l2Token) balance via
 * the bridge's stored-unclaimed-deposit rail: L1 mint → approve → portal
 * deposit addressed to `computeRecipientHash(secret, recipient)`, then drive
 * L2 blocks until the L1→L2 message is consumable. Prints the STORE PARAMS
 * the recipient's own PXE needs (`store_deposit` is a free utility
 * sim there; the next transfer claims the deposit lazily in-tx). Mirrors the
 * sdk's `u9-fund-live.ts` for the local sandbox.
 *
 * Usage: tsx scripts/fundSandboxOxideDeposit.ts <recipientL2Address> <amountWei>
 * Output line to parse: `DEPOSIT_PARAMS: {"leafIndex":..,"amount":..,"recipient":..,"messageSecret":..}`
 */
import { readFileSync } from "fs"
import { resolve } from "path"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { sendEmptyTxs } from "@obsidion/sdk"
import {
  createPublicClient,
  createWalletClient,
  getContract,
  http,
  parseAbi,
  type Address,
  type Hex,
} from "viem"
import { mnemonicToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { createAztecDeploymentWallet, DEFAULT_VERSION } from "./deploySandboxOxide.js"

const HERE = resolve(new URL(".", import.meta.url).pathname)
const MANIFEST_JSON = resolve(HERE, "../config-service/generated/oxide/sandbox.json")
const L1_RPC_URL = process.env.L1_RPC_URL || "http://localhost:8545"
const NODE_URL = process.env.AZTEC_NODE_URL || "http://localhost:8080"
const VERSION = process.env.OXIDE_VERSION || DEFAULT_VERSION
const DRIVE_TIMEOUT_MS = 3 * 60 * 1000

const erc20Abi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
])

async function main(): Promise<void> {
  const [recipientArg, amountArg] = process.argv.slice(2)
  if (!recipientArg || !amountArg) {
    throw new Error("usage: fundSandboxOxideDeposit.ts <recipientL2Address> <amountWei>")
  }
  const recipient = AztecAddress.fromStringUnsafe(recipientArg)
  const amount = BigInt(amountArg)

  const manifest = JSON.parse(readFileSync(MANIFEST_JSON, "utf8"))
  const { tuple } = extractOxideEnvTuple(manifest, VERSION)
  const portal = tuple.portal as Address
  const token = tuple.token as Address
  if (!portal || !token) throw new Error("manifest lacks portal/token")

  const account = mnemonicToAccount(ANVIL_TEST_MNEMONIC)
  const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
  const walletClient = createWalletClient({ account, chain: foundry, transport: http(L1_RPC_URL) })
  const erc20 = getContract({
    address: token,
    abi: erc20Abi,
    client: { public: publicClient, wallet: walletClient },
  })

  console.log(`minting + approving ${amount} of ${token}...`)
  await publicClient.waitForTransactionReceipt({
    hash: await erc20.write.mint([account.address, amount]),
  })
  await publicClient.waitForTransactionReceipt({
    hash: await erc20.write.approve([portal, amount]),
  })

  const secret = Fr.random()
  const recipientHash = Fr.fromHexString(
    (await computeRecipientCommitment(secret, recipient as never)).toString() as Hex,
  )
  const extendedClient = createExtendedL1Client([L1_RPC_URL], ANVIL_TEST_MNEMONIC, foundry)
  const portalContract = new OxidePortalContract(extendedClient, portal)
  const { event } = await portalContract.deposit(recipientHash, amount, { waitForReceipt: true })
  if (!event) throw new Error("deposit event missing from receipt")
  console.log(
    `deposit landed: leafIndex=${event.leafIndex} messageKey=${event.messageKey.toString()}`,
  )

  // The sandbox L2 only produces blocks when txs land — drive filler txs
  // until the message is consumable, like the other sandbox scripts.
  const { wallet, from, paymentMethod } = await createAztecDeploymentWallet(NODE_URL)
  try {
    const deadline = Date.now() + DRIVE_TIMEOUT_MS
    let ready = false
    while (Date.now() < deadline) {
      if (await isL1ToL2MessageReady(wallet.node as never, event.messageKey)) {
        ready = true
        break
      }
      await sendEmptyTxs(wallet as never, from as never, 2, paymentMethod as never)
    }
    if (!ready) throw new Error(`L1->L2 message not consumable after ${DRIVE_TIMEOUT_MS / 1000}s`)
  } finally {
    await wallet.stop()
  }

  console.log(
    "DEPOSIT_PARAMS: " +
      JSON.stringify({
        leafIndex: event.leafIndex.toString(),
        amount: amount.toString(),
        recipient: recipient.toString(),
        messageSecret: secret.toString(),
      }),
  )
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
