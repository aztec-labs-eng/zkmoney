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

export const CONTRACT_SERVICE_VERSION = "0.0.1"

export const DEFAULT_CONTRACTS = {
  // The oxide-owned consolidated token+bridge contract. This is the ONLY
  // token contract identity — "USDC" survives strictly as a display symbol
  // (TOKEN_METADATA in TokenService, UI strings), never as a ContractName.
  assertedToken: "assertedToken",
  oidcKeyRegistry: "oidcKeyRegistry",
  identityRegistry: "identityRegistry",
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
  passwordFPC: "passwordFPC",
} as const

export const DEFAULT_CONTRACTS_NAME = [
  DEFAULT_CONTRACTS.assertedToken,
  DEFAULT_CONTRACTS.oidcKeyRegistry,
  DEFAULT_CONTRACTS.identityRegistry,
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
  DEFAULT_CONTRACTS.passwordFPC,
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
  PASSWORD_FPC = "passwordFPC",
}

// Type-only import: erased at runtime; does not pull anything heavy.
import type { ContractName, OxideEnvProfile } from "../types/index.js"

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
    case FPCPaymentType.PASSWORD_FPC:
      return DEFAULT_CONTRACTS.passwordFPC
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

export const GOOGLE_CLIENT_ID =
  _env("GOOGLE_CLIENT_ID") ||
  "1034085538051-hlu3dd6l0gguos52pjjkns2h0rjothqi.apps.googleusercontent.com"

export const TESTNET_NODE_URL = "https://v4.testnet.rpc.aztec-labs.com"

export const AZTEC_NODE_URL = _env("AZTEC_NODE_URL") || "http://localhost:8080"

// ── Registry URLs ────────────────────────────────────────────────────

export const ADDRESS_REGISTRY_URL =
  _env("ADDRESS_REGISTRY_URL") || "https://registry.obsidion.xyz/addresses"
export const ARTIFACT_REGISTRY_URL = "https://registry.obsidion.xyz/download-artifacts"

// ── Oxide env-registry ───────────────────────────────────────────────
// Builds bake ONLY this pointer (manifest URL + pinned version key); the
// oxide-owned values behind it (enclaveUrl, portal, token, l2Token) roll at
// runtime and are fetched as one atomic tuple by OxideEnvRegistryClient in
// @obsidion/contracts.
//
// "v4" is oxide's designated long-lived stable stream — the one the
// currently deployed addresses/enclave already match. The manifest's other
// keys (vtest, mitch, alvaro) are personal dev streams: never pin those,
// and never follow "latest".
//
// dev.json must NEVER ship in a released binary — wallet-mobile's release
// guard throws on it in non-dev builds. staging.json is the shipped manifest;
// dev.json is reachable only via the local-smoke escape hatch in
// wallet-mobile's config.ts (EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE).
export const OXIDE_ENV_PROFILES: Partial<Record<Network, OxideEnvProfile>> = {
  [Network.TESTNET]: {
    manifestUrl: "https://d1g9k2awa2mp7i.cloudfront.net/staging.json",
    version: "v4",
  },
  // sandbox / mainnet: no manifest — the oxide code path never runs there.
}

// ── Service ports ────────────────────────────────────────────────────
// Default ports for backend services. Each service composes
// `process.env.PORT || SERVICE_PORTS.<service>` at use site; the env
// override stays authoritative. `as const` gives consumers literal
// types (e.g. `5040` not `number`).

export const SERVICE_PORTS = {
  oidcKeyRegistry: 5010,
  ensGateway: 5030,
  fees: 5040,
  senderDiscovery: 5050,
  addressRegistry: 8082,
  bridgeRelayer: 3457,
} as const

// ── BEGIN AUTO-GEN: contract class ids ──
// AUTO-GENERATED by packages/backend/src/deploy.ts. Do NOT add imports or
// runtime computation inside this section — the regenerator rewrites it
// verbatim and only inert literals survive. Refresh via
// `pnpm tsx packages/backend/scripts/deploy.ts --network testnet
// --version <v> --recompilePaylinks` (class ids change only when the
// paylink Noir source changes).

export const EXPECTED_PAYLINK_CLASS_IDS: Partial<Record<ContractName, string>> = {
  paylinkDirect: "0x22787af2c1192bad2a7f0729c0c834685113970bee72e11231e8eaa93b34a4de",
  paylinkEmail: "0x281b74dfb7238476bdc8dc8313fe591a8e91ec994f08c07079d7de324c7f9d36",
  paylinkTwitter: "0x03c362389efdd38af45d770337f9fd5b735b207cfa9703bc6726b243855f00ae",
  paylinkZKPName: "0x0b8d4d8518f9533b9762a6cfb4cc34289b227347d4688620fc58ddd6cb567042",
}

export const EXPECTED_TOKEN_CLASS_ID =
  "0x160e213d31f66f66a0cb1233857c57734d9e5563d8e527ba155cc84dc742eb14"
// ── END AUTO-GEN: contract class ids ──

// ── BEGIN AUTO-GEN: zkjwt vkey hash ──
// AUTO-GENERATED by packages/backend/src/deploy.ts (refreshZkJwtVkeyHash). The zkJWT
// circuit's verifying-key hash: plain Poseidon2 of the `bb write_vk` fields. PaylinkEmail
// .deposit binds it per paylink (ULT-79); the SDK reads it to supply the deposit
// `vkey_hash` arg. Kept in lockstep with circuits/zkJWT/target/vk/vk by Check D in
// packages/backend/scripts/check-paylink-freshness.ts. Do NOT edit by hand.
export const ZKJWT_VKEY_HASH = "0x167f71fd754b7484486379795b851ba401e44a622b032c2a9df1b482d62936c4"
// ── END AUTO-GEN: zkjwt vkey hash ──

// ── Test fixtures ────────────────────────────────────────────────────
// Industry-standard Anvil/Hardhat dev seed. Used by both backend
// (fees, deploy) and wallet (front-core, sdk fixtures) streams as the
// canonical test mnemonic. Centralizing eliminates 9 duplicate copies.

export const ANVIL_TEST_MNEMONIC = "test test test test test test test test test test test junk"

// ── BEGIN AUTO-GEN: app_attest_chain vkey ──
// AUTO-GENERATED by packages/sdk/scripts/app-attest/generate-app-attest-vkey.mjs
// (run via `pnpm build-contracts -c app_attest_chain`). Do NOT edit by hand —
// the regenerator rewrites everything between the BEGIN/END markers verbatim,
// and only inert literals survive. Mobile, sdk, and the SponsorZK fee path all
// import APP_ATTEST_VK_BASE64 from here.
// prettier-ignore
export const APP_ATTEST_VK_BASE64 = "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"
// ── END AUTO-GEN: app_attest_chain vkey ──

// ── BEGIN AUTO-GEN: app_attest_chain_android vkey ──
// AUTO-GENERATED by packages/sdk/scripts/app-attest/generate-app-attest-vkey.mjs
// (run via `pnpm build-contracts -c app_attest_chain_android`). Do NOT edit by hand —
// the regenerator rewrites everything between the BEGIN/END markers verbatim,
// and only inert literals survive. Mobile, sdk, and the SponsorZK fee path all
// import APP_ATTEST_ANDROID_VK_BASE64 from here.
// prettier-ignore
export const APP_ATTEST_ANDROID_VK_BASE64 = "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"
// ── END AUTO-GEN: app_attest_chain_android vkey ──
