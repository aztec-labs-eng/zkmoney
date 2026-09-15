/**
 * Stands up the swap-on-withdraw stack on a testnet whose L1 has no Curve, Uniswap or USDC, the
 * way the sandbox does: mock output tokens, a mock 3pool and router holding their liquidity, a mock
 * ETH/USD feed, and the SwapEscrowFactory bound to them. The DAI is the manifest entry's token, so
 * the factory swaps what the portal releases.
 *
 * The factory reaches the manifest through oxide's deploy tool (the seed and 05-manifest commands
 * printed at the end); this script only deploys.
 *
 * Usage:
 *   L1_PRIVATE_KEY=0x… [L1_RPC_URL=…] [OXIDE_MANIFEST_URL=…] [OXIDE_LABEL=v9] \
 *   [SWAP_ROUTER_ETH_LIQUIDITY_WEI=0] pnpm exec tsx scripts/deployTestnetSwapStack.ts
 */
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { createPublicClient, formatEther, http, type Address, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"
import { deploySwapOnWithdrawStack } from "./swapOnWithdrawStack.js"

const RPC_URL = process.env.L1_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com"
const MANIFEST_URL =
  process.env.OXIDE_MANIFEST_URL || "https://d1g9k2awa2mp7i.cloudfront.net/staging.v4.json"
const LABEL = process.env.OXIDE_LABEL || "v9"
const DEPLOYMENT_ENV = process.env.OXIDE_DEPLOYMENT_ENV || "staging"

interface ManifestEntry {
  label: string
  portal: string
  token: string
  chainId: string
  swapEscrowFactory?: string
}

async function manifestEntry(): Promise<ManifestEntry> {
  const response = await fetch(MANIFEST_URL)
  if (!response.ok) throw new Error(`manifest HTTP ${response.status} (${MANIFEST_URL})`)
  const manifest = (await response.json()) as { deployments: ManifestEntry[] }
  const entry = manifest.deployments.find((d) => d.label === LABEL)
  if (!entry) {
    const labels = manifest.deployments.map((d) => d.label).join(", ")
    throw new Error(`manifest has no entry labelled ${LABEL} (has ${labels})`)
  }
  return entry
}

async function main(): Promise<void> {
  const key = process.env.L1_PRIVATE_KEY as Hex | undefined
  if (!key) throw new Error("L1_PRIVATE_KEY is not set")
  const entry = await manifestEntry()
  if (entry.chainId !== String(sepolia.id)) {
    throw new Error(`entry ${LABEL} is on chain ${entry.chainId}, this script deploys to Sepolia`)
  }
  if (entry.swapEscrowFactory) {
    console.log(`entry ${LABEL} already advertises swapEscrowFactory ${entry.swapEscrowFactory}`)
  }
  const dai = entry.token as Address
  const publicClient = createPublicClient({ chain: sepolia, transport: http(RPC_URL) })
  const chainId = await publicClient.getChainId()
  if (chainId !== sepolia.id) throw new Error(`${RPC_URL} serves chain ${chainId}, not Sepolia`)
  const deployer = privateKeyToAccount(key)
  const balance = await publicClient.getBalance({ address: deployer.address })
  console.log(`deployer ${deployer.address} holds ${formatEther(balance)} ETH on Sepolia`)
  console.log(`entry ${LABEL}: portal ${entry.portal}, DAI ${dai}`)

  const client = createExtendedL1Client([RPC_URL], key, sepolia)
  const routerEthLiquidity = BigInt(process.env.SWAP_ROUTER_ETH_LIQUIDITY_WEI || "0")
  const factory = await deploySwapOnWithdrawStack(client, publicClient, dai, { routerEthLiquidity })

  console.log(`\nSwapEscrowFactory ${factory}`)
  console.log(
    "\nPublish it through oxide's deploy tool (vendor/oxide), with the oxide-deploy AWS role:",
  )
  console.log(
    `  deploy/deploy seed --deployment-env ${DEPLOYMENT_ENV} --version ${LABEL} --swap-escrow-factory ${factory}`,
  )
  console.log(
    `  deploy/deploy --deployment-env ${DEPLOYMENT_ENV} --version ${LABEL} --only 05-manifest`,
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
