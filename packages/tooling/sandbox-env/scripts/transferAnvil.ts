import { parseArgs } from "node:util"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  http,
  isAddress,
  parseAbi,
  parseEther,
  parseUnits,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { deploymentWeth, wrapEth } from "./lib/sandboxWeth.js"
import { newestPortal, readSandboxManifest, sandboxTuple } from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

const L1_RPC_URL = process.env.L1_RPC_URL || "http://localhost:8545"
const MANIFEST_PATH = process.env.MANIFEST_PATH || SANDBOX_MANIFEST_PATH
const MINTER_KEY = (process.env.L1_PRIVATE_KEY ||
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80") as Hex

const tokenAbi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function balanceOf(address owner) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
])

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== "--"),
    allowPositionals: true,
    options: { asset: { type: "string" } },
  })
  const [recipient] = positionals
  const wrapped = values.asset?.toUpperCase() === "WETH"
  if (!recipient || !isAddress(recipient) || (values.asset !== undefined && !wrapped)) {
    console.error(
      "Usage: TRANSFER_AMOUNT=<raw units> pnpm transfer:anvil -- 0xRecipient [--asset WETH]",
    )
    process.exit(1)
  }

  const manifest = readSandboxManifest(MANIFEST_PATH)
  const portal = newestPortal(manifest)
  const weth = wrapped && deploymentWeth(pinnedOxideDeployment(manifest, { portal }).deployment)
  if (wrapped && !weth) throw new Error("the sandbox deployment has no WETH bridge")
  const token = weth || (sandboxTuple(manifest, portal).token as Address)

  const account = privateKeyToAccount(MINTER_KEY)
  const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
  const walletClient = createWalletClient({ account, chain: foundry, transport: http(L1_RPC_URL) })

  const [symbol, decimals] = await Promise.all([
    publicClient.readContract({ address: token, abi: tokenAbi, functionName: "symbol" }),
    publicClient.readContract({ address: token, abi: tokenAbi, functionName: "decimals" }),
  ])
  const AMOUNT = process.env.TRANSFER_AMOUNT
    ? BigInt(process.env.TRANSFER_AMOUNT)
    : parseUnits(weth ? "1" : "500", decimals)

  const wrap = async (): Promise<Hex> => {
    const sent = await wrapEth({
      l1RpcUrl: L1_RPC_URL,
      senderKey: MINTER_KEY,
      weth: token,
      amount: AMOUNT,
      to: recipient as Address,
    })
    return sent.transferHash ?? sent.wrapHash
  }
  const mint = async (): Promise<Hex> => {
    const hash = await walletClient.writeContract({
      address: token,
      abi: tokenAbi,
      functionName: "mint",
      args: [recipient as Address, AMOUNT],
    })
    await publicClient.waitForTransactionReceipt({ hash })
    return hash
  }
  const mintHash = await (weth ? wrap() : mint())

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
    `${weth ? "Wrapped" : "Minted"} ${formatUnits(
      AMOUNT,
      decimals,
    )} ${symbol} (${token}) to ${recipient}${ethTopUp}\n` +
      `New balance: ${formatUnits(balance, decimals)} ${symbol}  [tx ${mintHash}]`,
  )
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
