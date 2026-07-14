import type { VercelRequest, VercelResponse } from "@vercel/node"
import {
  BaseError,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseUnits,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { mainnet, sepolia, type Chain } from "viem/chains"
// Explicit .js extensions: the deployed function runs as native Node ESM.
import { AuthError, assertFaucetAccess, parseAllowedDomains, readSession } from "./_lib/auth.js"
import {
  ConfigError,
  loadNetworks,
  privateKeyFor,
  rpcUrlFor,
  type NetworkConfig,
} from "./_lib/config.js"
import { checkCooldown, CooldownError, stampCooldown } from "./_lib/cooldown.js"
import { debugLog } from "./_lib/debug.js"
import { resolveEnsName } from "./_lib/ens.js"
import { classifyRecipient, RecipientError } from "./_lib/recipient.js"

const CHAINS: Record<number, Chain> = {
  [sepolia.id]: sepolia,
  [mainnet.id]: mainnet,
}

const faucetAbi = [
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
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const

function clientIp(req: VercelRequest): string {
  const forwarded = req.headers["x-forwarded-for"]
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim()
  return first || req.socket.remoteAddress || "unknown"
}

async function send(network: NetworkConfig, to: `0x${string}`): Promise<`0x${string}`> {
  const chain = CHAINS[network.chainId]
  if (!chain) throw new ConfigError(`unsupported chainId ${network.chainId}`)

  const account = privateKeyToAccount(privateKeyFor(network.id))
  const rpcUrl = rpcUrlFor(network)
  const transport = http(rpcUrl)
  const publicClient = createPublicClient({ chain, transport })
  const walletClient = createWalletClient({ account, chain, transport })

  const amount = parseUnits(network.amount, network.tokenDecimals)
  const functionName = network.mode === "mint" ? "mint" : "transfer"

  debugLog("contract call", {
    network: network.id,
    networkName: network.name,
    chain: chain.name,
    chainId: network.chainId,
    rpcUrl,
    mode: network.mode,
    signature:
      network.mode === "mint"
        ? "mint(address to, uint256 amount)"
        : "transfer(address to, uint256 amount) returns (bool)",
    contract: network.contractAddress,
    token: {
      symbol: network.tokenSymbol,
      address: network.tokenAddress,
      decimals: network.tokenDecimals,
    },
    from: account.address,
    args: {
      to,
      amount: `${amount} (${network.amount} ${network.tokenSymbol} at ${network.tokenDecimals} decimals)`,
    },
    calldata: encodeFunctionData({ abi: faucetAbi, functionName, args: [to, amount] }),
  })

  // Simulate first so authorization and balance failures surface as revert
  // reasons instead of burned gas.
  const { request } = await publicClient.simulateContract({
    account,
    address: network.contractAddress,
    abi: faucetAbi,
    functionName,
    args: [to, amount],
  })
  const txHash = await walletClient.writeContract(request)
  debugLog("tx submitted", { txHash, explorerUrl: `${network.explorerBaseUrl}/tx/${txHash}` })
  return txHash
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "no-store")
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" })
  }
  // A cross-origin <form method=POST> is a CORS "simple request" that bypasses
  // preflight; requiring a JSON Content-Type blocks that CSRF vector cheaply.
  if (!req.headers["content-type"]?.startsWith("application/json")) {
    return res.status(415).json({ error: "Content-Type must be application/json" })
  }

  try {
    const body = (req.body ?? {}) as { network?: unknown; recipient?: unknown }
    const networkId = body.network
    if (typeof networkId !== "string") {
      return res.status(400).json({ error: "Body must include a network id" })
    }
    const network = loadNetworks().find((n) => n.id === networkId)
    if (!network) {
      return res.status(400).json({ error: `Unknown network "${networkId}"` })
    }

    let actor: string
    if (network.requireAuth) {
      const claims = await readSession(req)
      if (!claims) throw new AuthError(401, "Sign in with Google to use this faucet")
      assertFaucetAccess(claims, parseAllowedDomains(process.env.ALLOWED_DOMAINS))
      actor = claims.email.toLowerCase()
    } else {
      actor = clientIp(req)
    }

    const target = classifyRecipient(body.recipient)
    const to = target.kind === "address" ? target.address : await resolveEnsName(target.name)

    const cooldownKeys = [`${network.id}:actor:${actor}`, `${network.id}:to:${to.toLowerCase()}`]
    checkCooldown(cooldownKeys, network.cooldownSeconds)

    console.log("[faucet] drip", { network: network.id, to, actor })
    const txHash = await send(network, to)
    stampCooldown(cooldownKeys)

    return res.status(200).json({
      txHash,
      explorerUrl: `${network.explorerBaseUrl}/tx/${txHash}`,
      resolvedAddress: to,
      amount: network.amount,
      tokenSymbol: network.tokenSymbol,
    })
  } catch (err) {
    if (err instanceof AuthError) {
      return res.status(err.status).json({ error: err.message })
    }
    if (err instanceof RecipientError) {
      return res.status(400).json({ error: err.message })
    }
    if (err instanceof CooldownError) {
      res.setHeader("Retry-After", String(err.retryAfterSeconds))
      return res.status(429).json({ error: err.message })
    }
    if (err instanceof ConfigError) {
      console.error("[faucet] config error:", err.message)
      return res.status(500).json({ error: err.message })
    }
    const message =
      err instanceof BaseError
        ? err.shortMessage
        : err instanceof Error
        ? err.message
        : "Unknown error"
    console.error("[faucet] drip failed:", message)
    return res.status(502).json({ error: message })
  }
}
