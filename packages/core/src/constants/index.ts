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
  paylinkDirect: "0x25a64ef672b5028588eef4981bbddd1d4ea54b06b3a2a3f735e6b5f629bd5d5a",
  paylinkEmail: "0x054400d05e77d7d3265629ada88bb48eb87f6e9d2a970741922bc3a0d1d3dc8c",
  paylinkTwitter: "0x05dc74b4631fd8874f42bdfb0644a4674d17b4a9ea6b0e6f90716672dbf43692",
  paylinkZKPName: "0x08db271f7cfc4e5f0bb99930648e3e83f2135c7f772516d6eb6221c4a8767dc4",
}

export const EXPECTED_TOKEN_CLASS_ID =
  "0x051791d94aa32016b25481d6f8d673bb5af379450c1737adc9a2b9b7445f7e06"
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

