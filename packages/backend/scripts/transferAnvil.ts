/**
 * Fund an arbitrary L1 address on the local anvil with the sandbox oxide token (mock USDC),
 * e.g. an external wallet about to make a SIPA deposit. Mints from the token owner (anvil #0),
 * and tops the recipient up with gas ETH if it has none.
 *
 * Usage (amount is RAW base units at the wallet's 6-decimal USDC scale — the mock's
 * on-chain decimals() says 18 but nothing uses it; 500 tokens = 500000000):
 *   TRANSFER_AMOUNT=500000000 pnpm transfer:anvil -- 0xRecipient
 */
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  http,
  isAddress,
  parseAbi,
  parseEther,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { newestPortal, readSandboxManifest, sandboxTuple } from "./sandboxManifest.js"

const __dirname = dirname(fileURLToPath(import.meta.url))

const L1_RPC_URL = process.env.L1_RPC_URL || "http://localhost:8545"
const MANIFEST_PATH =
  process.env.MANIFEST_PATH || resolve(__dirname, "../config-service/generated/oxide/sandbox.json")
// Anvil account #0 — the sandbox token owner (same default as fundSipaSandbox.ts).
const MINTER_KEY = (process.env.L1_PRIVATE_KEY ||
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80") as Hex
const AMOUNT = BigInt(process.env.TRANSFER_AMOUNT || "500000000")

const tokenAbi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function balanceOf(address owner) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
])

async function main() {
  // pnpm forwards the `--` separator as a literal arg — skip it.
  const recipient = process.argv.slice(2).find((a) => a !== "--")
  if (!recipient || !isAddress(recipient)) {
    console.error("Usage: TRANSFER_AMOUNT=<raw units> pnpm transfer:anvil -- 0xRecipient")
    process.exit(1)
  }

  const manifest = readSandboxManifest(MANIFEST_PATH)
  const token = sandboxTuple(manifest, newestPortal(manifest)).token as Address

  const account = privateKeyToAccount(MINTER_KEY)
  const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
  const walletClient = createWalletClient({ account, chain: foundry, transport: http(L1_RPC_URL) })

  const symbol = await publicClient.readContract({
    address: token,
    abi: tokenAbi,
    functionName: "symbol",
  })
  // Wallet-scale display (6-dec USDC), not the mock's on-chain 18.
  const decimals = 6

  const mintHash = await walletClient.writeContract({
    address: token,
    abi: tokenAbi,
    functionName: "mint",
    args: [recipient as Address, AMOUNT],
  })
  await publicClient.waitForTransactionReceipt({ hash: mintHash })

  // A freshly funded external wallet also needs gas ETH to send its deposit tx.
  let ethTopUp = ""
  if ((await publicClient.getBalance({ address: recipient as Address })) < parseEther("0.1")) {
    const ethHash = await walletClient.sendTransaction({
      to: recipient as Address,
      value: parseEther("1"),
    })
    await publicClient.waitForTransactionReceipt({ hash: ethHash })
    ethTopUp = " (+1 ETH gas top-up)"
  }

  const balance = await publicClient.readContract({
    address: token,
    abi: tokenAbi,
    functionName: "balanceOf",
    args: [recipient as Address],
  })
  console.log(
    `Minted ${formatUnits(AMOUNT, decimals)} ${symbol} (${token}) to ${recipient}${ethTopUp}\n` +
      `New balance: ${formatUnits(balance, decimals)} ${symbol}  [tx ${mintHash}]`,
  )
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
