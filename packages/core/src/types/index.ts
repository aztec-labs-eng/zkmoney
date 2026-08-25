// @obsidion/core/types — leaf type declarations for the obsidion workspace.
//
// Invariant: this module must not transitively import contract artifacts,
// any @obsidion workspace package, or @aztec/* runtime entry points.
// All @aztec/* references are type-only.

import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { Fr } from "@aztec/aztec.js/fields"
import type { TxReceipt } from "@aztec/stdlib/tx"
import type { FieldLike } from "@aztec/aztec.js/abi"
import type { TxSendResultImmediate } from "@aztec/aztec.js/contracts"
import type { DEFAULT_CONTRACTS_NAME } from "../constants/index.js"
// ── Network ──────────────────────────────────────────────────────────

// Re-export the runtime Network enum so its TYPE is reachable from the
// types subpath. The single declaration lives in ../constants/index.ts.
export { Network } from "../constants/index.js"
import type { Network } from "../constants/index.js"

/** Alias for call sites that import `NetworkType` instead of `Network`. */
export type NetworkType = Network

export type NetworkMap<T> = Record<Network, Record<string, T>>

// ── Contracts ────────────────────────────────────────────────────────

export type ContractName = (typeof DEFAULT_CONTRACTS_NAME)[number]

// Re-export the FPCPaymentType type identity from constants for the same
// reason — its runtime form lives there, but the type identity is reachable
// from the types subpath.
export { FPCPaymentType } from "../constants/index.js"

// ── Contract service ─────────────────────────────────────────────────

// FetchFunction type for pluggable fetch method
export type FetchFunction = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface ContractServiceOptions {
  useHardcodedArtifact: boolean
  fetchFunction?: FetchFunction
  /** Custom address registry URL (defaults to remote registry, use for sandbox local server) */
  addressRegistryURL?: string
  /**
   * Oxide env-registry profile override. An explicit profile forces it; `null`
   * disables the oxide overlay entirely; omitted → resolved from
   * `OXIDE_ENV_PROFILES[network]`. Regardless of this option, the overlay is
   * unconditionally disabled when `addressRegistryURL === ""` (the deploy
   * script's "local registry file is the source of truth" mode).
   */
  oxideEnvProfile?: OxideEnvProfile | null
  /**
   * Generation seam for hardcoded artifacts: return the canonical generation's
   * compiled artifact JSON for a contract, or null to use this branch's
   * compilation (the dual-stack mobile app supplies its vendored v4 set).
   */
  resolveGenerationArtifact?: (contract: ContractName) => unknown | null
  /** Called after L1 addresses are fetched from registry (token, portal, factory) */
  onL1AddressesLoaded?: (addresses: {
    token: string
    portal: string
    factory: string
    resolver: string
  }) => void
}

/** @deprecated Use ContractServiceOptions instead */
export type ArtifactOptions = ContractServiceOptions

// ── Oxide env-registry ───────────────────────────────────────────────

/**
 * Pointer to oxide's hosted env-registry manifest. This is the ONLY part of
 * the oxide environment that builds bake in — the values behind it roll at
 * runtime. `version` is a pinned stream key (e.g. "v4"), never "latest".
 */
export interface OxideEnvProfile {
  /** HTTPS URL of oxide's `<env>.json` manifest (env-registry schema v2). */
  manifestUrl: string
  /** Pinned key inside the manifest's `versions` map. */
  version: string
  /**
   * Full 40-char git SHA of the deployment this profile is pinned to. When set,
   * the boot-time apply path logs a drift WARN if the live `tuple.gitSha` is
   * non-empty and differs (observability only, non-blocking — see
   * OxideEnvRegistryClient). Compared full-to-full, so it must be the complete
   * sha the manifest carries, not an abbreviation. Optional: set on the shipped
   * staging profile and the dev override, omittable for any profile that opts
   * out of drift observability.
   */
  expectedGitSha?: string
}

/**
 * The resolved env-registry tuple. The attestation-coupled
 * `enclaveUrl` ↔ `portal` ↔ `pcr0` triple is ATOMIC and is always sourced from
 * `versions.<pinned>.current` (the enclave's identity is verified against the
 * on-chain portal binding), so consumers must never mix it across tuples or
 * sources. Schema v2's `dev.json` relocated `token` / `certManager` /
 * `nitroValidator` into a top-level `shared` block; the parser sources those
 * three `shared ?? current` (the `current` fallback covers `staging.json`'s
 * flat layout). `token` stays required.
 */
export interface OxideEnvTuple {
  /** Stream key this tuple belongs to (echoes the pinned version). */
  version: string
  gitSha: string
  /**
   * ISO publish timestamp. Parsed to epoch ms at validation time; drives the
   * monotonic-apply guard (an older tuple is never applied over a newer one).
   */
  timestamp: string
  /** L1 TEE portal address (20-byte hex). */
  portal: string
  /** L1 ERC-20 token address (20-byte hex). */
  token: string
  /** L2 asserted-token address (32-byte hex). */
  l2Token: string
  /** Public TEE proxy /rpc endpoint for this version's enclave. */
  enclaveUrl: string
  pcr0: string
  rollupVersion: string
  certManager?: string
  nitroValidator?: string
  /**
   * Schema-v2 `shared` account-abstraction + ENS block — present on `dev.json`,
   * absent on `staging.json`, sourced `shared ?? current` (so `undefined` when
   * the block is absent). The a1 gasless-onboarding path is the first consumer;
   * `entryPoint` echoes the canonical ERC-4337 EntryPoint.
   */
  registry?: string
  accountFactory?: string
  paymaster?: string
  entryPoint?: string
  ensDomain?: string
  /**
   * SIPA stealth-deposit surface. The first four live in the `shared` block
   * (dev.json), sourced `shared ?? current`; `pool` / `subsidyManager` /
   * `l2SipaBroadcaster` are deployment-coupled — they roll with every
   * redeploy — and are read from `current` only.
   */
  sipaFactory?: string
  depositFeeStore?: string
  resolverProofVerifier?: string
  resolverGatewayUrl?: string
  pool?: string
  subsidyManager?: string
  withdrawalSubsidyManager?: string
  l2SipaBroadcaster?: string
  frozenNotesRefundVerifier?: string
  frozenDepositRefundVerifier?: string
  unprocessedDepositRefundVerifier?: string
  frozenNotesRefundVkSha256?: string
  frozenDepositRefundVkSha256?: string
  /** The ClaimFPC counterfactual oxide's FPCFunder deposits to, and the deploy salt it was derived
   *  with. Oxide derives both from the seeded ClaimFPC inputs at its L1 deploy; our deploy rederives
   *  the address from the salt and refuses to land anywhere else. */
  fpcBeneficiary?: string
  fpcBeneficiarySalt?: string
}

/** Persisted last-good tuple — the middle tier of the fallback chain. */
export interface CachedOxideTuple {
  tuple: OxideEnvTuple
  /** The pinned version key the tuple was fetched under (the fetch input). */
  manifestVersion: string
  /** Epoch ms of the successful live fetch that produced this tuple. */
  fetchedAt: number
}

// IContractServiceStorage.ts
export interface IContractServiceStorage {
  getLocalVersion(): Promise<string>
  setLocalVersion(version: string): Promise<void>
  getArtifactCache(): Map<ContractName, Promise<ContractArtifact>>
  setArtifactCache(contract: ContractName, artifactPromise: Promise<ContractArtifact>): void
  getContractAddressMap(): Promise<Map<ContractName, AztecAddress>>
  getContractAddress(name: ContractName): Promise<AztecAddress | null>
  setContractAddress(name: ContractName, address: AztecAddress): Promise<void>
  getArtifactHashCache(): Promise<Map<ContractName, string>>
  setArtifactHashCache(name: ContractName, hash: string): Promise<void>
  removeContract(name: ContractName): Promise<void>
  clearContractAddressMap(): Promise<void>
  clear(): Promise<void>
  clearAll(): Promise<void>
  /**
   * Optional cache tier for the oxide env-registry tuple (whole-tuple,
   * atomic — see OxideEnvTuple). Implementations without these methods get
   * no cache tier; the manifest client treats their absence as "no cache".
   */
  getOxideTupleCache?(): Promise<CachedOxideTuple | null>
  setOxideTupleCache?(cache: CachedOxideTuple): Promise<void>
}

// ── Auth ─────────────────────────────────────────────────────────────

// Re-export the runtime AUTH_TYPE enum from constants for type identity.
export { AUTH_TYPE } from "../constants/index.js"

/**
 * Which WebAuthn PRF output slot a credential's MSK is derived from.
 *
 * iOS native passkey providers contextualize the PRF salt differently:
 * iCloud Keychain (and Apple's security-key path) produce the
 * browser-reproducible value in `eval.first`; Google Password Manager
 * produces it in `eval.second`. The slot is decided once at credential
 * creation (from the attestation AAGUID) and persisted, because an
 * assertion carries no AAGUID. Shared here so the SDK auth contract and
 * the mobile PRF layer agree on the same union.
 */
export type PrfSlot = "first" | "second"

// ── Cross-cutting transaction/UI enum types ──────────────────────────

export {
  TokenActionEnum,
  PaylinkActionEnum,
  TransactionStatusEnum,
  QueueStatus,
  TransactionProgress,
  OtherActionEnum,
  Visibility,
} from "../constants/index.js"

// ── Transaction result types ─────────────────────────────────────────

/**
 * Base transaction result type with common fields
 */
export type BaseTransactionResult = {
  txHash: string
  revertReason?: {
    functionErrorStack?: {
      functionSelector?: string
    }[]
  }
}

/**
 * Send-time transaction payload returned after the node accepts a NO_WAIT send.
 * This is not mined/checkpointed yet; it carries the tx hash plus offchain
 * artifacts produced during private execution.
 */
export type SentTransaction = {
  txHash: string
} & Omit<TxSendResultImmediate, "txHash"> &
  Record<string, unknown>

/**
 * Pay-to-Email transaction results
 */
export type PayToEmailSendResult = BaseTransactionResult & {
  email: string | null
}

export type PayToEmailCreateResult = BaseTransactionResult & {
  payToEmailSecret: string
  senderAddress: string
  partialAddress: string
  email: string
}

export type PayToEmailClaimResult = BaseTransactionResult & {
  receipt: TxReceipt
}
export type PayToEmailRefundResult = BaseTransactionResult

export type PayToEmailSendTransactionResult = {
  txPromise: Promise<PayToEmailSendResult>
  txHash: Promise<string>
}

export type PayToEmailCreateTransactionResult = {
  txPromise: Promise<PayToEmailCreateResult>
  txHash: Promise<string>
  payToEmailSecret: string
  senderAddress: string
  partialAddress: string
  email: string
  tokenAddress: string
  initHash: string
  classID: string
  ciphertext: Fr[]
}

export type PayToEmailClaimTransactionResult = {
  txPromise: Promise<PayToEmailClaimResult>
  txHash: Promise<string>
}

export type PayToEmailRefundTransactionResult = {
  txPromise: Promise<PayToEmailRefundResult>
  txHash: Promise<string>
}

export type TokenTransactionResult = {
  txPromise: Promise<BaseTransactionResult>
  txHash: Promise<string>
  sentTx: Promise<SentTransaction>
}

export type AutoShieldTransactionResult = {
  txPromise: Promise<BaseTransactionResult>
  txHash: Promise<string>
}

export type AccountTransactionResult = {
  txPromise: Promise<BaseTransactionResult>
  txHash: Promise<string>
}

// ── Pure-data paylink commitment / claim types ─
// Types whose import chains stay clean (only @aztec/* in type position) live
// here. Types carrying SDK-local runtime references stay in @obsidion/sdk's
// services/paylink/types.ts.

/**
 * Email paylink commitment input - just the email
 */
export interface EmailCommitmentInput {
  email: string
}

/**
 * Union type for commitment inputs
 */
export type CommitmentInput = string | EmailCommitmentInput

export type PayLinkAsset = {
  name: string
  symbol: string
  address: string
  decimals: number
  balance?: number
  publicBalance?: number
  privateBalance?: number
  price?: number
  change?: number
  changeAmount?: number
  logo?: string
}

// ── Split paylink (shared pot) pure-data types ─

/** One contribution to a split link's pot, as read back from the escrow's notes. */
export interface SplitContribution {
  memberIndex: number
  amount: bigint
}

/** Who authorizes a split link's payout: `threshold` member signatures, or the creator (roster
 * slot 0) alone. Committed in the config note at setup. */
export type SplitPayoutMode = "multisig" | "creator-only"

/** A decided payout share awaiting (or after) its member's pull. */
export interface SplitPayout {
  memberIndex: number
  amount: bigint
}

/** Full off-chain view of a split link, assembled from utility views + nullifier probes. */
export interface SplitLinkStatus {
  memberCount: number
  mode: SplitPayoutMode
  /** Signatures needed to pay out; always 1 in creator-only mode. */
  threshold: number
  expiresAt: bigint
  tokenAddress: string
  /** True once `distribute` consumed the pot — terminal. */
  settled: boolean
  /** Pot total; 0 once settled (the pot note is gone). */
  potTotal: bigint
  contributions: SplitContribution[]
  /** Unclaimed payout shares; only ever non-empty once settled. */
  pendingPayouts: SplitPayout[]
}

// ── Group paylink (long-running shared balance) pure-data types ─

/** Who authorizes a group's payout: `threshold` member signatures, or the creator (roster slot 0)
 * alone. Committed in the config note at setup, like a pot's. */
export type GroupPayoutMode = SplitPayoutMode

/** A proposed group payout. Recipients are roster indices — v1 pays members only. `salt` makes an
 * otherwise identical repeat payout a distinct proposal (groups legitimately repeat). */
export interface GroupPayout {
  recipients: number[]
  amounts: bigint[]
  salt: string
  /** True when executing this proposal also closes the group, barring further contributions. Signed
   * over, so a payout approval can never be replayed as a close. */
  close?: boolean
}

/** One member's signature over a group proposal. */
export interface GroupSignature {
  memberIndex: number
  /** 0x-prefixed 128 hex chars (s || e). */
  signature: string
}

/** One contribution into a group, as read back from the escrow's notes. */
export interface GroupContribution {
  memberIndex: number
  amount: bigint
}

/** One executed group payout leg. */
export interface GroupPayoutRecord {
  memberIndex: number
  amount: bigint
  proposalHash: string
}

/** Full off-chain view of a group. The balance is the escrow's own token balance — a group has no
 * pot note — and the ledgers drive the per-member running totals. */
export interface GroupStatus {
  memberCount: number
  mode: GroupPayoutMode
  threshold: number
  tokenAddress: string
  /** True once a close ran. Means "accepts no further contributions", NOT "finished": payouts keep
   * working until the balance is drained, so a close that left a residual is still payable out. */
  closed: boolean
  balance: bigint
  contributions: GroupContribution[]
  payouts: GroupPayoutRecord[]
}

/**
 * Base claim input type
 */
export interface BaseClaimInput {
  // Processor-specific data will be added by each implementation
  [key: string]: unknown
}

/**
 * Google email claim input — JWT from Google Sign-In.
 */
export interface GoogleEmailClaimInput {
  jwt: string
  provider: "google"
  /** Random preimage r such that poseidon2(r, address) equals the JWT nonce claim. */
  nonce_preimage: bigint
}

/**
 * Apple email claim input — JWT from Apple Sign-In plus authorization code
 * (required for c_hash verification).
 */
export interface AppleEmailClaimInput {
  jwt: string
  provider: "apple"
  authorizationCode: string
  /** Random preimage r such that poseidon2(r, address) equals the JWT nonce claim. */
  nonce_preimage: bigint
}

/**
 * Email claim input — supports Google and Apple Sign-In.
 * Plain string is kept for backwards compat (treated as Google).
 * Parsing via prepareJwtFromProvider and encoding into
 * EncodedJwtInput both happen inside EmailPaylinkProcessor.
 */
export type EmailClaimInput = string | GoogleEmailClaimInput | AppleEmailClaimInput

/**
 * Direct paylink claim input — no proof needed.
 */
export interface DirectClaimInput extends BaseClaimInput {}

/**
 * Email paylink (ZK-JWT) — nested proof bundle verified in-contract via `verify_jwt`.
 */
export interface ZkProofClaimInput {
  zkProof: {
    vkey: FieldLike[]
    proof: FieldLike[]
    public_inputs: string[]
  }
}

// ── Exit-bundle protocol + generation manifest ──────────────────────
// Cross-generation migration wire types. Pure data; the runtime GENERATIONS
// manifest lives in constants and the wire version in front-core's
// exitBundleCodec.
export type {
  ExitBundleRequest,
  ExitBundleProceed,
  ExitBundleHostMessage,
  ExitBundleStage,
  ExitBundleStatus,
  ExitBundleNotesEnumerated,
  ExitBundleResult,
  ExitBundleError,
  ExitBundleMessage,
  GenerationStatus,
  GenerationManifestEntry,
  GenerationServices,
} from "./exitBundle.js"

// ── Generation stack (migration seam) ────────────────────────────────
// Version-agnostic contract each generation's adapter implements.
export type { GenerationStack, FrozenNotesEnumeration } from "./generationStack.js"

// ── Local config ─────────────────────────────────────────────────────
// Declared next to LOCAL_CONFIG_DEFAULTS in ./constants; re-exported here so
// the type is reachable from the types subpath.
export type { LocalConfig } from "../constants/index.js"

// ── Benchmark DTOs ───────────────────────────────────────────────────
// Time-performance benchmark schema (docs/plans/2026-06-03-001). Pure data.
export type {
  ThermalState,
  BenchmarkFlow,
  BenchmarkSampleStatus,
  PhaseDurations,
  SimFunctionTiming,
  BenchmarkSample,
  BenchmarkProvenance,
  PhaseStat,
  FlowSummary,
  BenchmarkReport,
} from "./benchmark.js"

// ── Bridge lifecycle phases ──────────────────────────────────────────
// Shared vocabulary for L1↔L2 value movement. Defined here (the DTO leaf) so
// sdk services and front-core stores speak the same phase names; front-core
// re-exports them for its storage records.

/** L2→L1 withdrawal lifecycle. */
export type WithdrawalPhase =
  | "submitting" // User tapped Confirm. Pre-mine: no l2TxHash yet. Keyed by localId.
  | "l2_mined" // Burn `withdraw` tx included on L2. l2TxHash + blockNumber known.
  | "awaiting_proven" // Watching the L2 tx receipt until it is proven (or finalized).
  | "finalizing_l1" // L2 proven; polling the portal's `$isWithdrawalSpent` for L1 release.
  | "done" // L1 release observed. l1TxHash set best-effort. Never demotable.
  | "failed" // Terminal — pre-mine local error, or a reorg-dropped burn.

/** SIPA deposit lifecycle (L1→L2). */
export type SIPADepositPhase =
  | "resolved" // self-initiated flow only: the name was resolved to a SIPA address
  | "funding" // self-initiated flow only: the sender's L1 transfer is broadcast, awaiting receipt
  | "funded" // self-initiated flow only: the sender's L1 transfer landed
  | "broadcast" // the resolver's SIPANote was discovered (primary-flow creation phase)
  | "sweeping" // a relayer is deploying the SIPA + sweeping into the pool
  | "pendingClaim" // Sweep log read; waiting for the L1→L2 message to settle
  | "claimed" // store_deposit succeeded — balance-visible. Terminal.
  | "failed" // Terminal.
  | "recoverable" // sweep cannot proceed (e.g. sub-fee funding) — recoverERC20 is the exit
  | "recovered" // recoverERC20 completed. Terminal.
