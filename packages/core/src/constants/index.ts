// @obsidion/core/constants — leaf runtime values for the obsidion workspace.
//
// Invariant: this module must not transitively import contract artifacts,
// any @obsidion workspace package, or @aztec/* runtime entry points.
// All @aztec/* references are type-only and live under ./types.

// ── Network ──────────────────────────────────────────────────────────

export enum Network {
  TESTNET = "testnet",
  SANDBOX = "sandbox",
  MAINNET = "mainnet",
}

export const networks = [Network.TESTNET, Network.SANDBOX]

// ── Contracts catalog ─────────────────────────────────────────────────

export const CONTRACT_SERVICE_VERSION = "0.1.0"

export const DEFAULT_CONTRACTS = {
  obsidionTokenBridge: "obsidionTokenBridge",
  emailRegistry: "emailRegistry",
  identityRegistry: "identityRegistry",
  WETH: "WETH",
  DAI: "DAI",
  USDC: "USDC",
  sponsorFPC: "sponsorFPC",
  fpcContract: "fpcContract",
  fpcUSDContract: "fpcUSDContract",
  fpcEURContract: "fpcEURContract",
  obsidionFPC: "obsidionFPC",
  obsidionAccountAlpha: "obsidionAccountAlpha",
  obsidionAccountAlphaTest: "obsidionAccountAlphaTest",
  paylinkEmail: "paylinkEmail",
  paylinkTwitter: "paylinkTwitter",
  paylinkZKPName: "paylinkZKPName",
  paylinkDirect: "paylinkDirect",
} as const

export const DEFAULT_CONTRACTS_NAME = [
  DEFAULT_CONTRACTS.obsidionTokenBridge,
  DEFAULT_CONTRACTS.emailRegistry,
  DEFAULT_CONTRACTS.identityRegistry,
  DEFAULT_CONTRACTS.WETH,
  DEFAULT_CONTRACTS.DAI,
  DEFAULT_CONTRACTS.USDC,
  DEFAULT_CONTRACTS.sponsorFPC,
  DEFAULT_CONTRACTS.fpcContract,
  DEFAULT_CONTRACTS.fpcUSDContract,
  DEFAULT_CONTRACTS.fpcEURContract,
  DEFAULT_CONTRACTS.obsidionFPC,
  DEFAULT_CONTRACTS.obsidionAccountAlpha,
  DEFAULT_CONTRACTS.obsidionAccountAlphaTest,
  DEFAULT_CONTRACTS.paylinkEmail,
  DEFAULT_CONTRACTS.paylinkTwitter,
  DEFAULT_CONTRACTS.paylinkZKPName,
  DEFAULT_CONTRACTS.paylinkDirect,
] as const

// ── Fee payment ──────────────────────────────────────────────────────

/**
 * FPC Payment Types - specifies which FPC contract to use for fee payments
 */
export enum FPCPaymentType {
  USDC = "USDC",
  EURC = "EURC",
  SPONSOR_FPC = "sponsorFPC",
  OBSIDION_FPC = "obsidionFPC",
}

// Type-only import: erased at runtime; does not pull anything heavy.
import type { ContractName } from "../types/index.js"

/**
 * Maps FPC payment type to the corresponding contract name
 */
export function getFPCContractName(paymentType: FPCPaymentType): ContractName {
  switch (paymentType) {
    case FPCPaymentType.USDC:
      return DEFAULT_CONTRACTS.fpcUSDContract
    case FPCPaymentType.EURC:
      return DEFAULT_CONTRACTS.fpcEURContract
    case FPCPaymentType.SPONSOR_FPC:
      return DEFAULT_CONTRACTS.sponsorFPC
    case FPCPaymentType.OBSIDION_FPC:
      return DEFAULT_CONTRACTS.obsidionFPC
    default:
      throw new Error(`Unknown FPC payment type: ${paymentType}`)
  }
}

// ── Registry URLs ────────────────────────────────────────────────────

export const ADDRESS_REGISTRY_URL =
  process.env.ADDRESS_REGISTRY_URL || "https://registry.obsidion.xyz/addresses"
export const ARTIFACT_REGISTRY_URL = "https://registry.obsidion.xyz/download-artifacts"
