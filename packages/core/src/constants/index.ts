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

// ── Auth ─────────────────────────────────────────────────────────────

export enum AUTH_TYPE {
  WEB_AUTHN = 1,
  ECDSA_K256 = 2,
  SCHNORR = 3,
  MULTISIG = 4,
}

// ── Cross-cutting transaction/UI enums ───────────────────────────────

export enum TokenActionEnum {
  SEND = "send",
  RECEIVE = "receive",
}

// PaylinkActionEnum (formerly EmailPaymentActionEnum) — stored string values
// kept unchanged for back-compat with persisted activity rows. The literal
// "Pay To Email" / "Claim With Email" predate the addition of direct paylinks;
// new direct paylinks use the same PAY value plus a flavor: "direct"
// discriminator on the row.
export enum PaylinkActionEnum {
  PAY = "Pay To Email",
  CLAIM = "Claim With Email",
  CLAIM_BACK = "Claim Back",
  REFUNDED = "Refunded",
  CLAIMED = "Claimed",
}

export enum TransactionStatusEnum {
  PENDING = "pending",
  SUCCESS = "success",
  FAILED = "failed",
}

export enum QueueStatus {
  PENDING = "pending",
  INITIALIZING = "initializing",
  SIGNING = "signing",
  PROVING = "proving",
  SIMULATING = "simulating",
  PROVING_AND_SENDING = "proving and sending",
  CONSTRUCTING = "constructing",
  CHECKING = "checking",
  MINING = "mining",
  SENDING = "sending",
  SUCCESS = "success",
  FAILED = "failed",
  CANCELLED = "cancelled",
  REPLACED = "replaced",
}

export enum TransactionProgress {
  PENDING = 0,
  INITIALIZING = 10,
  SIGNING = 15,
  SIMULATING = 20,
  CONSTRUCTING = 30,
  PROVING_AND_SENDING = 40,
  MINING = 80,
  SUCCESS = 100,
  FAILED = 100,
}

export enum OtherActionEnum {
  FAUCET = "faucet",
  CONTRACT_CALL = "contract_call",
}

export enum Visibility {
  PUBLIC = "public",
  PRIVATE = "private",
}

// ── Numeric constants ────────────────────────────────────────────────

export const TESTNET_TIMEOUT = 300000
export const FEE_MULTIPLIER = 2
export const DEFAULT_DECIMALS = 18
export const USDC_DECIMALS = 6
export const FEE_JUICE_DECIMALS = 0

// ── Chain ────────────────────────────────────────────────────────────

export const L1_CHAIN_ID = {
  LOCAL: 31337,
  SEPOLIA: 11155111,
  MAINNET: 1,
}

export const L1_RPC_URL = {
  LOCAL: "http://localhost:8545",
  SEPOLIA: "https://eth-sepolia.public.blastapi.io",
  MAINNET: "https://eth-mainnet.public.blastapi.io",
}

// ── URLs ─────────────────────────────────────────────────────────────
// Preserve eager `process.env || fallback` evaluation timing so consumers
// that write to process.env at module-load time (notably mobile config.ts)
// keep working. Do not memoize; do not lazy-getter; do not consolidate.
//
// The `typeof process` guard makes pure-enum imports (Visibility,
// TransactionStatusEnum, etc.) safe in browser/worker contexts that lack a
// `process` polyfill — without it, importing any symbol from this module
// would throw `ReferenceError: process is not defined` at module evaluation.
// `_env(name)` returns undefined when no process global exists, which falls
// through to the literal fallback exactly as the old code path did on Node.
const _env = (name: string): string | undefined =>
  typeof process !== "undefined" ? process.env[name] : undefined

export const WALLET_URL = "https://app.obsidion.xyz"

export const EMAIL_REGISTRY_URL =
  _env("EMAIL_REGISTRY_URL") || "https://registry.obsidion.xyz/email"

export const PAYLINK_STORAGE_URL =
  _env("PAYLINK_STORAGE_URL") || "https://registry.obsidion.xyz/paylink"

export const GOOGLE_CLIENT_ID =
  _env("GOOGLE_CLIENT_ID") ||
  "1034085538051-hlu3dd6l0gguos52pjjkns2h0rjothqi.apps.googleusercontent.com"

export const TESTNET_NODE_URL = "https://rpc.testnet.aztec-labs.com"

export const AZTEC_NODE_URL = _env("AZTEC_NODE_URL") || "http://localhost:8080"

// ── Registry URLs ────────────────────────────────────────────────────

export const ADDRESS_REGISTRY_URL =
  _env("ADDRESS_REGISTRY_URL") || "https://registry.obsidion.xyz/addresses"
export const ARTIFACT_REGISTRY_URL = "https://registry.obsidion.xyz/download-artifacts"

// ── Service ports ────────────────────────────────────────────────────
// Default ports for backend services. Each service composes
// `process.env.PORT || SERVICE_PORTS.<service>` at use site; the env
// override stays authoritative. `as const` gives consumers literal
// types (e.g. `5040` not `number`).

export const SERVICE_PORTS = {
  emailRegistry: 5010,
  paylinkStorage: 5020,
  ensGateway: 5030,
  fees: 5040,
  senderDiscovery: 5050,
  addressRegistry: 8082,
  bridgeRelayer: 3457,
} as const

// ── BEGIN AUTO-GEN: contract class ids ──
// AUTO-GENERATED by packages/backend/src/deploy.ts (recompilePaylinks /
// default-deploy auto-refresh). Do NOT add imports or runtime
// computation inside this section — the regenerator rewrites it
// verbatim and only inert literals survive. Edit values via
// `pnpm tsx packages/backend/scripts/deploy.ts --network testnet
// --version <v> --recompilePaylinks` (or by redeploying USDC /
// emailRegistry, which auto-triggers the same refresh).

export const EXPECTED_PAYLINK_CLASS_IDS: Partial<Record<ContractName, string>> = {
  paylinkDirect: "0x0705ca5ab2d4d14f50108b54f97c1d60173fcd19d528e4e4980f5dd13d031463",
  paylinkEmail: "0x2af1374067da55aa55b7abafafeda62bfd2f04b402e6f0eed58720563889df1e",
  paylinkTwitter: "0x29d2df99fe3f13b6dcc923fdbfee1c6b75d51a8685e5bd8d360525f714d12d5d",
  paylinkZKPName: "0x16bb39a51b3f4cb8103750c9c0f0bd6d48eb3261d73a1384a9076da2c7a8c55b",
}

export const EXPECTED_TOKEN_CLASS_ID =
  "0x19899a78ba8459b70b77009a69d2217034b7e4e15f1898f27692324239d845ad"
// ── END AUTO-GEN: contract class ids ──

// ── Test fixtures ────────────────────────────────────────────────────
// Industry-standard Anvil/Hardhat dev seed. Used by both backend
// (fees, deploy) and wallet (front-core, sdk fixtures) streams as the
// canonical test mnemonic. Centralizing eliminates 9 duplicate copies.

export const ANVIL_TEST_MNEMONIC =
  "test test test test test test test test test test test junk"

// ── BEGIN AUTO-GEN: app_attest_chain vkey ──
// AUTO-GENERATED by packages/sdk/scripts/app-attest/generate-app-attest-vkey.mjs
// (run via `pnpm build-contracts -c app_attest_chain`). Do NOT edit by hand —
// the regenerator rewrites everything between the BEGIN/END markers verbatim,
// and only inert literals survive. Mobile, sdk, and the SponsorZK fee path all
// import APP_ATTEST_VK_BASE64 from here.
// prettier-ignore
export const APP_ATTEST_VK_BASE64 = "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"
// ── END AUTO-GEN: app_attest_chain vkey ──

