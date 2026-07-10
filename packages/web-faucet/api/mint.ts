import type { VercelRequest, VercelResponse } from "@vercel/node"
import { createWalletClient, http, isAddress, publicActions } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"
// Explicit .js extension: the deployed function runs as native Node ESM
// (package.json "type": "module"), which requires extensions on relative
// imports. TypeScript resolves this back to registry.ts at build time.
import { resolveTokenAddress } from "./registry.js"

const erc20Abi = [
  {
    type: "function",
    name: "mint",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
  },
] as const

// Faucet mints 1000 tokens; the base-unit amount is scaled by the token's live
// decimals() so it stays correct across a 6→18 decimals change.
const MINT_WHOLE_TOKENS = 1000n
const HEX_PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/

// Neutral public fallback only — no credentials in source. Set SEPOLIA_RPC_URL
// (the repo's Alchemy endpoint locally via .env.local, an Alchemy/Infura URL in
// the Vercel project) to avoid public-RPC throttling.
const DEFAULT_SEPOLIA_RPC_URL = "https://eth-sepolia.public.blastapi.io"

class ConfigError extends Error {}

function buildWalletClient(pk: `0x${string}`) {
  const account = privateKeyToAccount(pk)
  const transport = http(process.env.SEPOLIA_RPC_URL ?? DEFAULT_SEPOLIA_RPC_URL)
  // publicActions adds read methods (readContract) so the mint can query
  // decimals() on the same transport before scaling the amount.
  return createWalletClient({ account, chain: sepolia, transport }).extend(publicActions)
}

let cachedWalletClient: ReturnType<typeof buildWalletClient> | undefined
let loggedMinter = false

function getWalletClient() {
  if (cachedWalletClient) return cachedWalletClient

  const pk = process.env.MINTER_PRIVATE_KEY
  if (!pk) throw new ConfigError("MINTER_PRIVATE_KEY is not configured")
  if (!HEX_PRIVATE_KEY.test(pk)) {
    throw new ConfigError("MINTER_PRIVATE_KEY is not a 0x-prefixed 32-byte hex string")
  }

  cachedWalletClient = buildWalletClient(pk as `0x${string}`)

  if (!loggedMinter) {
    console.log("[faucet] minter:", cachedWalletClient.account.address)
    loggedMinter = true
  }
  return cachedWalletClient
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" })
  }

  // A cross-origin <form method=POST> is a CORS "simple request" that bypasses
  // preflight; requiring a JSON Content-Type blocks that CSRF vector cheaply.
  if (!req.headers["content-type"]?.startsWith("application/json")) {
    return res.status(415).json({ error: "Content-Type must be application/json" })
  }

  try {
    const address = (req.body as { address?: unknown } | undefined)?.address
    if (typeof address !== "string" || !isAddress(address)) {
      return res.status(400).json({ error: "Body must include a valid L1 address" })
    }

    const walletClient = getWalletClient()
    const tokenAddress = await resolveTokenAddress()

    // Read the token's decimals live and fail the mint loudly if unreadable —
    // no pinned fallback that could over/under-mint after a decimals change.
    const decimals = await walletClient.readContract({
      address: tokenAddress,
      abi: erc20Abi,
      functionName: "decimals",
    })
    const amount = MINT_WHOLE_TOKENS * 10n ** BigInt(decimals)

    console.log("[faucet] minting", { address, tokenAddress, decimals })

    const txHash = await walletClient.writeContract({
      address: tokenAddress,
      abi: erc20Abi,
      functionName: "mint",
      args: [address, amount],
    })

    return res.status(200).json({
      txHash,
      explorerUrl: `https://sepolia.etherscan.io/tx/${txHash}`,
    })
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error("[faucet] config error:", err.message)
      return res.status(500).json({ error: err.message })
    }
    const message = err instanceof Error ? err.message : "Unknown error"
    console.error("[faucet] mint failed:", message)
    return res.status(502).json({ error: message })
  }
}
