/**
 * What the deploy and the fund run share: network defaults, the chain-side secrets, and the
 * fee-juice floats each FPC is kept at. Floats live here so a fund run tops an FPC up to exactly
 * what the deploy would have bridged.
 */
import { Fr } from "@aztec/aztec.js/fields"
import { sha256ToField } from "@aztec/foundation/crypto/sha256"
import {
  AZTEC_NODE_URL,
  L1_CHAIN_ID,
  L1_RPC_URL,
  MAINNET_CLAIM_FPC_FLOAT,
  Network,
  TESTNET_NODE_URL,
} from "@obsidion/core/constants"
import type { Hex } from "viem"

// Network defaults. Private-API RPC URLs (Alchemy, Infura) must come from env.
export const NETWORK_DEFAULTS = {
  sandbox: {
    nodeUrl: AZTEC_NODE_URL,
    l1RpcUrl: L1_RPC_URL.LOCAL,
    l1ChainId: L1_CHAIN_ID.LOCAL,
  },
  testnet: {
    nodeUrl: TESTNET_NODE_URL,
    l1RpcUrl: process.env.L1_RPC_URL_TESTNET || L1_RPC_URL.SEPOLIA,
    l1ChainId: L1_CHAIN_ID.SEPOLIA,
  },
  mainnet: {
    nodeUrl: process.env.NODE_URL_MAINNET || "",
    l1RpcUrl: process.env.L1_RPC_URL_MAINNET || "",
    l1ChainId: L1_CHAIN_ID.MAINNET,
  },
} as const

// Generous per-tx fee ceiling for the FPCs' immutable max_fee constructor arg: it must clear the
// inflated gas limits of the wallet's fee-estimation pass, so it is a sanity ceiling rather than a
// tight drain bound. Drain protection rests on each FPC's own gate.
export const FPC_MAX_FEE = 1000000000000000000000n // 1e21

const FEE_JUICE_UNIT = 10n ** 18n

// FPC float: bridged into each FPC when its public balance drops below the threshold.
export const FPC_FEE_JUICE_AMOUNT = process.env.FPC_FEE_JUICE_AMOUNT
  ? BigInt(process.env.FPC_FEE_JUICE_AMOUNT)
  : 1000n * FEE_JUICE_UNIT
export const FPC_MIN_BALANCE = process.env.FPC_MIN_BALANCE
  ? BigInt(process.env.FPC_MIN_BALANCE)
  : 100n * FEE_JUICE_UNIT

// ClaimFPC float off sandbox: skim refuels are the funding path past bootstrap, so testnet gets a
// deliberately small float — it drains within hours of real use, which is what exercises the refuel
// race on staging. Mainnet gets a launch-sized float. The threshold sits under the float so re-runs
// skip instead of stacking a float each run. Sandbox keeps the fat defaults — its e2e suites spend
// from the deployed FPC and have no skim pool to refuel from.
export const TESTNET_CLAIM_FPC_FEE_JUICE_AMOUNT = 100n * FEE_JUICE_UNIT
export const CLAIM_FPC_MIN_BALANCE = 10n * FEE_JUICE_UNIT

/** Bridge `amount` into an FPC whose public fee-juice balance is below `threshold` (both wei). */
export interface FpcFloat {
  threshold: bigint
  amount: bigint
}

/** The float the deploy keeps ClaimFPC at on `network`. */
export function claimFpcFloat(network: Network): FpcFloat {
  if (network === Network.SANDBOX) {
    return { threshold: FPC_MIN_BALANCE, amount: FPC_FEE_JUICE_AMOUNT }
  }
  return {
    threshold: CLAIM_FPC_MIN_BALANCE,
    amount:
      network === Network.MAINNET ? MAINNET_CLAIM_FPC_FLOAT : TESTNET_CLAIM_FPC_FEE_JUICE_AMOUNT,
  }
}

/** The float every other FPC (sponsorFPC, passwordFPC) is kept at. */
export const DEFAULT_FPC_FLOAT: FpcFloat = {
  threshold: FPC_MIN_BALANCE,
  amount: FPC_FEE_JUICE_AMOUNT,
}

/** Per-slot address space: the deploy salt is a pure function of the registry slot. */
export function slotSalt(version: string): Fr {
  return sha256ToField([Buffer.from(`obsidion-deploy-slot:${version}`)])
}

export interface ChainEnvOptions {
  network: Network
  nodeUrl?: string
  l1RpcUrl?: string
  l1ChainId?: number
  adminSecretKey?: Fr
}

export interface ChainEnv {
  nodeUrl: string
  l1RpcUrl: string
  l1ChainId: number
  adminSecretKey: Fr
  l1FunderKey?: Hex
}

/** The node, the L1 connection, the admin secret and (off sandbox) the L1 funder key. */
export function resolveChainEnv(options: ChainEnvOptions): ChainEnv {
  const { network } = options
  const networkDefaults = NETWORK_DEFAULTS[network]

  const nodeUrl = options.nodeUrl ?? networkDefaults.nodeUrl
  if (!nodeUrl) {
    throw new Error(
      `Aztec node URL is not configured for network=${network}. Pass --nodeUrl — mainnet has no ` +
        `default node until oxide's mainnet deployment is live.`,
    )
  }

  const l1RpcUrl = options.l1RpcUrl ?? networkDefaults.l1RpcUrl
  if (!l1RpcUrl) {
    const envVar = network === Network.MAINNET ? "L1_RPC_URL_MAINNET" : "L1_RPC_URL_TESTNET"
    throw new Error(
      `L1 RPC URL is not configured for network=${network}. Set ${envVar} in env (or pass ` +
        `--l1RpcUrl). Mainnet has no public fallback — provide your own private endpoint. ` +
        `Alchemy/Infura URLs carry private API keys and must not be hardcoded.`,
    )
  }
  const l1ChainId = options.l1ChainId ?? networkDefaults.l1ChainId

  // ADMIN_SECRET_KEY must come from env; we won't auto-generate (leaks to logs).
  if (!options.adminSecretKey && !process.env.ADMIN_SECRET_KEY) {
    throw new Error(
      "ADMIN_SECRET_KEY is required. Generate one out-of-band (e.g. `openssl rand -hex 32`) " +
        "and provide it via env or the configured secret manager.",
    )
  }
  const adminSecretKey = options.adminSecretKey ?? Fr.fromString(process.env.ADMIN_SECRET_KEY!)

  // Off sandbox every bridge (admin fee juice + FPC floats) signs with this key; on sandbox the
  // framework defaults to anvil's dev key and the fee-asset faucet.
  let l1FunderKey: Hex | undefined
  if (network !== Network.SANDBOX) {
    const raw = process.env.L1_PRIVATE_KEY
    if (!raw) {
      throw new Error("L1_PRIVATE_KEY env is required for testnet/mainnet fee-juice bridging")
    }
    l1FunderKey = (raw.startsWith("0x") ? raw : `0x${raw}`) as Hex
  }

  return { nodeUrl, l1RpcUrl, l1ChainId, adminSecretKey, l1FunderKey }
}
