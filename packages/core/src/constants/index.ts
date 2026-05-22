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
  paylinkDirect: "0x18b961440ef158589fe44d9585a847430062488801fc7b89c6aec689dcda4119",
  paylinkEmail: "0x0398afe5c69876074abf830f59b216694358c7afaf8cdbfef0fd1f324945f205",
  paylinkTwitter: "0x08a4ad509ba65c74e5b63c9672aac6d41fa5e17488c6bf25d81a6bee5e8bc5d3",
  paylinkZKPName: "0x2d1ec119e2439efbe18682388af88a56a140b358272bbaa8e962ecd5d3a111b2",
}

export const EXPECTED_TOKEN_CLASS_ID =
  "0x2fdc7aa4fc910698b6a0ba65471497fa0a9bb310908de53a364da54b2e6772ed"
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
export const APP_ATTEST_VK_BASE64 = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFAAAAAAAAAAAAAAAAAAAAa4RHX5voN4WKeacSyrKwZTgAAAAAAAAAAAAAAAAAAAAAAA2xiGEEFHOfuQmzGnKeqQAAAAAAAAAAAAAAAAAAAP/72XfZuNpnvpxUR/KdlNpKAAAAAAAAAAAAAAAAAAAAAAAp48nAxkAqXtkuoyLvnxYAAAAAAAAAAAAAAAAAAAASNbZvZKZNhQJU1h3H0+cWqAAAAAAAAAAAAAAAAAAAAAAAIwH4BcGS2TNIs1kbcwE/AAAAAAAAAAAAAAAAAAAAiJasmeHFOn1NeUZnJ4hk6QkAAAAAAAAAAAAAAAAAAAAAACffpCxnCF/PJmRbImok8gAAAAAAAAAAAAAAAAAAAGKkjDNW/jkhnmBrLuTCZxtAAAAAAAAAAAAAAAAAAAAAAAAYV5BuKs0VaQGbX0zd2tQAAAAAAAAAAAAAAAAAAACCsl0A7pJLzXtyB2ZXukp+fwAAAAAAAAAAAAAAAAAAAAAACEbdqKVsQo3egqViJ+XoAAAAAAAAAAAAAAAAAAAAn6bqmBQEmiUMaZ38yGn/XQEAAAAAAAAAAAAAAAAAAAAAAA8XNzxYEGVrPE946slx1wAAAAAAAAAAAAAAAAAAADZYEI4K38HrZgQH22HcL3uHAAAAAAAAAAAAAAAAAAAAAAAKF0xtQZcftfYqyum4oM8AAAAAAAAAAAAAAAAAAADv/PoeBFuf121Ikrm+wQBqPAAAAAAAAAAAAAAAAAAAAAAAK3GRowfp4WFJTNqei9aFAAAAAAAAAAAAAAAAAAAAjGQROUljTeUeKZQC0bfZg04AAAAAAAAAAAAAAAAAAAAAAABxxtVVV0UvROVZtpBtEAAAAAAAAAAAAAAAAAAAAPW3MZQRNKtg581sy47f9AKPAAAAAAAAAAAAAAAAAAAAAAAQC6Q+Hbqh53W3/uBXZ+QAAAAAAAAAAAAAAAAAAABNch107zG9eGLp1/e4mQn+dQAAAAAAAAAAAAAAAAAAAAAALQeXlI9DXE6F4IsqHcoPAAAAAAAAAAAAAAAAAAAAvLOmhfjZcjPnBP70L6mFOEMAAAAAAAAAAAAAAAAAAAAAACmA7/YKz/pDizCpZ2TM6gAAAAAAAAAAAAAAAAAAANt8gznWr9ue2JoyoqZqH2gKAAAAAAAAAAAAAAAAAAAAAAAtNN3PdDpSdUSbsAsgVBYAAAAAAAAAAAAAAAAAAAAxAH/MiausIrWdVRjFJVh4iwAAAAAAAAAAAAAAAAAAAAAAGiDiwEY1aSeeYGdXdwxBAAAAAAAAAAAAAAAAAAAArPnl05DaR/1QwFJsvEvWCUAAAAAAAAAAAAAAAAAAAAAAAANFYBx4CjaFtELMj0MeQAAAAAAAAAAAAAAAAAAAALaWga4qEk03EhjPsnz6QUiIAAAAAAAAAAAAAAAAAAAAAAAQogw+FJWa/zovPCd4sD4AAAAAAAAAAAAAAAAAAABAqyCQLoqLQ4r/FMp8dQuNMgAAAAAAAAAAAAAAAAAAAAAAFH9FrLU3wO9Fpr/2/6BIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA+pu0UMwAbVhux2l02fVa7KQAAAAAAAAAAAAAAAAAAAAAAIZBIejQrAQkuDoBuEX7WAAAAAAAAAAAAAAAAAAAAItJjlHc5O7t4CCkPXJiJBc4AAAAAAAAAAAAAAAAAAAAAAADZYQuqLWC9Yz4meC2BMQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAANGETQr36aDwGRdps3d9WwuUAAAAAAAAAAAAAAAAAAAAAAB7lOFtLGLdkFpd9TwTgGgAAAAAAAAAAAAAAAAAAAMkASCUp2I9fe+1TVQSNTrNYAAAAAAAAAAAAAAAAAAAAAAAuoGb3mD/CUAqACMs7gxgAAAAAAAAAAAAAAAAAAACOJ+vrdmACb/NnILOftN2XlwAAAAAAAAAAAAAAAAAAAAAADB29oqOW0e5L/IaMT+D1AAAAAAAAAAAAAAAAAAAAcs1uwQ/WT5RvWa27zCXCONwAAAAAAAAAAAAAAAAAAAAAAALvO5bT2qLxZlzvAWATEQAAAAAAAAAAAAAAAAAAAKqcr2Lo90FuZonGU7yodugtAAAAAAAAAAAAAAAAAAAAAAAaAZcNyJpE8nOO+DZ+h9cAAAAAAAAAAAAAAAAAAAC7xjAO179PglS6tgqiai49kwAAAAAAAAAAAAAAAAAAAAAADSMLCEXsv1oB4C+ZOfI9AAAAAAAAAAAAAAAAAAAAR5VOr/m98UyxALS8q8ycNH4AAAAAAAAAAAAAAAAAAAAAAAmJp6DQG/tnHOxZCdAMIgAAAAAAAAAAAAAAAAAAAOaAC6XQS1EbbjElJXzRMRmsAAAAAAAAAAAAAAAAAAAAAAASlZK2vWezrlwNxHHFQJ4AAAAAAAAAAAAAAAAAAADdjrBQknqyVC18kthw2RzZygAAAAAAAAAAAAAAAAAAAAAAHQFoyDrgT4g0ifuMuAbXAAAAAAAAAAAAAAAAAAAAZExYPYZakvx9sqxdVIRhSawAAAAAAAAAAAAAAAAAAAAAAC8wk004zMk/PnXUmXXxowAAAAAAAAAAAAAAAAAAAGbt32qB1Pk6Wdiv5ekxwTEHAAAAAAAAAAAAAAAAAAAAAAAsg/om/Kcubbz2BYEOIM8AAAAAAAAAAAAAAAAAAABEGrN6iLnutovF84O0+ZSVDgAAAAAAAAAAAAAAAAAAAAAAJDBDmHZFRN+LqDNDlFyuAAAAAAAAAAAAAAAAAAAAlmEPwZ8sc83WK1aJB7Ms63oAAAAAAAAAAAAAAAAAAAAAABgDbOmtm6IN9aKEMtUXowAAAAAAAAAAAAAAAAAAAEkzHldKCaNHGQzA41gD7mHhAAAAAAAAAAAAAAAAAAAAAAAQbEZ2r4f8CDq/Pc7PHEgAAAAAAAAAAAAAAAAAAAB2t8NShp7diATtRliJ0c3HXAAAAAAAAAAAAAAAAAAAAAAAEsFNF2Ap0PhsroHorSY4AAAAAAAAAAAAAAAAAAAAORye9Al7UFOimGKw6vOvCRUAAAAAAAAAAAAAAAAAAAAAAAyv3UAeLwXIliQ3oibMBQAAAAAAAAAAAAAAAAAAAFYIF5io9/QqVYX7NAi29XA2AAAAAAAAAAAAAAAAAAAAAAAjE9JPpnaNjqr/P08GXDUAAAAAAAAAAAAAAAAAAAA1ax9gxGQgDt63aQsREeFDhQAAAAAAAAAAAAAAAAAAAAAAJpbwdtaDQp4FeDyqexGBAAAAAAAAAAAAAAAAAAAAgzy/Lxxj9IVXO92ySHpeav0AAAAAAAAAAAAAAAAAAAAAAB6cZHvKJMY4uXPmNgIAYgAAAAAAAAAAAAAAAAAAABW2u2qLjrsqV/khOmJToLBAAAAAAAAAAAAAAAAAAAAAAAAiUYnEqQs63YdJkyphJ/0AAAAAAAAAAAAAAAAAAAChbik+dycYHYWhwAesA482+wAAAAAAAAAAAAAAAAAAAAAADdcAKUs3FOn3sOFLXVMrAAAAAAAAAAAAAAAAAAAAisIOHph6pMQAJ/1Pnv1Z+gUAAAAAAAAAAAAAAAAAAAAAABVO9zHIde8hZHhej/McMAAAAAAAAAAAAAAAAAAAABkR/whHlVE8gjpP2no4M16MAAAAAAAAAAAAAAAAAAAAAAAwLFTmK4W8Q1IwQz8IFyUAAAAAAAAAAAAAAAAAAADEd555hvzy7wZUFldjKfHEfAAAAAAAAAAAAAAAAAAAAAAAHr7/tNuqxBhSZw7rnt6dAAAAAAAAAAAAAAAAAAAA8DDgtckR2GrvHvhv/2xUDZEAAAAAAAAAAAAAAAAAAAAAAAuuelwj+gg8cjE4fPjXigAAAAAAAAAAAAAAAAAAABlC/BcCt6Kv7IXJqEc9RMSHAAAAAAAAAAAAAAAAAAAAAAAAIQlmx5qGS3+YfPMasScAAAAAAAAAAAAAAAAAAAD3f8r8OOww5xHAbFdV0EFE1gAAAAAAAAAAAAAAAAAAAAAALbdGDqfF4XOD5dG4r/60AAAAAAAAAAAAAAAAAAAAf0MMzrrh+jjAe5icuaxMyy0AAAAAAAAAAAAAAAAAAAAAAB2BXRkIics3yswsz0z8lgAAAAAAAAAAAAAAAAAAAB7ugbI6iH8pkEmxTBHphGDWAAAAAAAAAAAAAAAAAAAAAAAqVs5B9rC+E7nCZ0diG4IAAAAAAAAAAAAAAAAAAADVgn1jOMeGVsDRLKGupu8sfAAAAAAAAAAAAAAAAAAAAAAAGqmPLePd2lR9j23k5yXeAAAAAAAAAAAAAAAAAAAA0ocFmQq/l58EtEi7dxUOTuYAAAAAAAAAAAAAAAAAAAAAACXRNqxbGxAXz9Bj61s78wAAAAAAAAAAAAAAAAAAACwX6R+jIKkfMMueeRpViGGHAAAAAAAAAAAAAAAAAAAAAAAkJ6Ks9tVFIkQNWJ45VYY="
// ── END AUTO-GEN: app_attest_chain vkey ──

