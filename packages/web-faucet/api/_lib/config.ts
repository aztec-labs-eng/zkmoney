// Faucet network configuration. One canonical home per value, no overrides:
//   config.json — public per-network values (chain, token, amount, mode)
//   .env        — secrets and endpoints (private keys, <ID>_RPC_URL, ENS_RPC_URL)
// Retired knobs (<ID>_TOKEN_ADDRESS env, config rpcUrl) fail loudly if set.
// config.json is loaded via createRequire so Vercel's file tracing bundles it.

import { createRequire } from "node:module"
import { mainnet, sepolia } from "viem/chains"

export type FaucetMode = "mint" | "transfer"

export type NetworkConfig = {
  id: string
  chainId: number
  name: string
  mode: FaucetMode
  tokenSymbol: string
  tokenAddress: `0x${string}`
  /** Contract the faucet calls. Defaults to tokenAddress. */
  contractAddress: `0x${string}`
  tokenDecimals: number
  amount: string
  requireAuth: boolean
  cooldownSeconds: number
  explorerBaseUrl: string
}

export class ConfigError extends Error {}

const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const HEX_PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/
const AMOUNT = /^\d+(\.\d+)?$/
const NETWORK_ID = /^[a-z][a-z0-9-]*$/

const DEFAULT_RPC_URLS: Record<number, string> = {
  [sepolia.id]: "https://ethereum-sepolia-rpc.publicnode.com",
  [mainnet.id]: "https://ethereum-rpc.publicnode.com",
}

function envPrefix(id: string): string {
  return id.toUpperCase().replace(/-/g, "_")
}

/** Empty env values (e.g. a copied .env.example) count as unset. */
function envOverride(env: Record<string, string | undefined>, key: string): string | undefined {
  return env[key] || undefined
}

function fail(id: string, message: string): never {
  throw new ConfigError(`config.json networks.${id}: ${message}`)
}

export function buildNetworks(
  raw: unknown,
  env: Record<string, string | undefined>,
): NetworkConfig[] {
  const networks = (raw as { networks?: unknown } | null)?.networks
  if (!networks || typeof networks !== "object" || Array.isArray(networks)) {
    throw new ConfigError("config.json must contain a networks object")
  }

  const out: NetworkConfig[] = []
  for (const [id, value] of Object.entries(networks as Record<string, unknown>)) {
    if (!NETWORK_ID.test(id)) throw new ConfigError(`invalid network id "${id}"`)
    const cfg = value as Record<string, unknown>

    if (envOverride(env, `${envPrefix(id)}_TOKEN_ADDRESS`)) {
      throw new ConfigError(
        `${envPrefix(
          id,
        )}_TOKEN_ADDRESS is not supported; the token address lives in config.json networks.${id}.tokenAddress only`,
      )
    }
    if (cfg.rpcUrl !== undefined) {
      fail(id, `rpcUrl is not supported here; set ${envPrefix(id)}_RPC_URL in the environment`)
    }

    const chainId = cfg.chainId
    if (typeof chainId !== "number" || !Number.isInteger(chainId) || chainId <= 0) {
      fail(id, "chainId must be a positive integer")
    }
    const name = cfg.name
    if (typeof name !== "string" || name.length === 0) fail(id, "name must be a non-empty string")

    const mode = cfg.mode
    if (mode !== "mint" && mode !== "transfer") fail(id, 'mode must be "mint" or "transfer"')

    const tokenSymbol = cfg.tokenSymbol
    if (typeof tokenSymbol !== "string" || tokenSymbol.length === 0) {
      fail(id, "tokenSymbol must be a non-empty string")
    }

    const tokenAddress = cfg.tokenAddress
    if (typeof tokenAddress !== "string" || !HEX_ADDRESS.test(tokenAddress)) {
      fail(id, "tokenAddress must be a 0x-prefixed 20-byte hex address")
    }

    const contractAddress = cfg.contractAddress ?? tokenAddress
    if (typeof contractAddress !== "string" || !HEX_ADDRESS.test(contractAddress)) {
      fail(id, "contractAddress must be a 0x-prefixed 20-byte hex address")
    }

    const tokenDecimals = cfg.tokenDecimals
    if (
      typeof tokenDecimals !== "number" ||
      !Number.isInteger(tokenDecimals) ||
      tokenDecimals < 0 ||
      tokenDecimals > 36
    ) {
      fail(id, "tokenDecimals must be an integer between 0 and 36")
    }

    const amount = cfg.amount
    if (typeof amount !== "string" || !AMOUNT.test(amount)) {
      fail(id, 'amount must be a decimal string like "1000" or "5"')
    }

    const cooldownSeconds = cfg.cooldownSeconds ?? 0
    if (typeof cooldownSeconds !== "number" || cooldownSeconds < 0) {
      fail(id, "cooldownSeconds must be a non-negative number")
    }

    const explorerBaseUrl = cfg.explorerBaseUrl
    if (typeof explorerBaseUrl !== "string" || !explorerBaseUrl.startsWith("https://")) {
      fail(id, "explorerBaseUrl must be an https URL")
    }

    // Transfer mode spends a real token pool: never allow it unauthenticated,
    // whatever config.json says.
    const requireAuth = mode === "transfer" ? true : cfg.requireAuth === true

    out.push({
      id,
      chainId,
      name,
      mode,
      tokenSymbol,
      tokenAddress: tokenAddress.toLowerCase() as `0x${string}`,
      contractAddress: contractAddress.toLowerCase() as `0x${string}`,
      tokenDecimals,
      amount,
      requireAuth,
      cooldownSeconds,
      explorerBaseUrl: explorerBaseUrl.replace(/\/+$/, ""),
    })
  }

  if (out.length === 0) throw new ConfigError("config.json defines no networks")
  return out
}

const require = createRequire(import.meta.url)
let cached: NetworkConfig[] | undefined

export function loadNetworks(
  env: Record<string, string | undefined> = process.env,
): NetworkConfig[] {
  cached ??= buildNetworks(require("../../config.json"), env)
  return cached
}

export function privateKeyFor(
  id: string,
  env: Record<string, string | undefined> = process.env,
): `0x${string}` {
  const varName = `${envPrefix(id)}_FAUCET_PRIVATE_KEY`
  const key = env[varName]
  if (!key) throw new ConfigError(`${varName} is not configured`)
  if (!HEX_PRIVATE_KEY.test(key)) {
    throw new ConfigError(`${varName} is not a 0x-prefixed 32-byte hex string`)
  }
  return key as `0x${string}`
}

export function rpcUrlFor(
  network: Pick<NetworkConfig, "id" | "chainId">,
  env: Record<string, string | undefined> = process.env,
): string {
  const url =
    envOverride(env, `${envPrefix(network.id)}_RPC_URL`) ?? DEFAULT_RPC_URLS[network.chainId]
  if (!url) {
    throw new ConfigError(
      `no RPC URL for chain ${network.chainId}; set ${envPrefix(network.id)}_RPC_URL`,
    )
  }
  return url
}

/**
 * ENS always resolves against Ethereum mainnet, regardless of the target
 * network, via its own dedicated endpoint. ENS_RPC_URL must be a MAINNET node.
 */
export function ensRpcUrl(env: Record<string, string | undefined> = process.env): string {
  return envOverride(env, "ENS_RPC_URL") ?? DEFAULT_RPC_URLS[mainnet.id]
}
