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

/** True when a registry value is keyed by network rather than holding one flat value. */
export function isNetworkScoped(value: object): boolean {
  return Object.values(Network).some((network) => network in value)
}

// ── Contracts catalog ─────────────────────────────────────────────────

// Keys the address registry (`registry[version][contract].address[network]`). Each generation must
// resolve its own slot, so this MUST differ from the frozen v4 snapshot's baked "0.0.2".
export const CONTRACT_SERVICE_VERSION = "0.0.3"

export const DEFAULT_CONTRACTS = {
  // The oxide-owned consolidated token+bridge contract. This is the ONLY
  // token contract identity — "BOLD" survives strictly as a display symbol
  // (TOKEN_METADATA in TokenService, UI strings), never as a ContractName.
  assertedToken: "assertedToken",
  oidcKeyRegistry: "oidcKeyRegistry",
  sponsorFPC: "sponsorFPC",
  fpcContract: "fpcContract",
  fpcUSDContract: "fpcUSDContract",
  fpcEURContract: "fpcEURContract",
  obsidionFPC: "obsidionFPC",
  // Campaign sponsorship for clients without App Attest: eligibility is the
  // user's NameClaim + bootstrap-key binding, not a device attestation.
  claimFpc: "claimFpc",
  obsidionAccountAlpha: "obsidionAccountAlpha",
  obsidionAccountAlphaTest: "obsidionAccountAlphaTest",
  paylinkEmail: "paylinkEmail",
  paylinkDirect: "paylinkDirect",
  passwordFPC: "passwordFPC",
} as const

export const DEFAULT_CONTRACTS_NAME = [
  DEFAULT_CONTRACTS.assertedToken,
  DEFAULT_CONTRACTS.oidcKeyRegistry,
  DEFAULT_CONTRACTS.sponsorFPC,
  DEFAULT_CONTRACTS.fpcContract,
  DEFAULT_CONTRACTS.fpcUSDContract,
  DEFAULT_CONTRACTS.fpcEURContract,
  DEFAULT_CONTRACTS.obsidionFPC,
  DEFAULT_CONTRACTS.claimFpc,
  DEFAULT_CONTRACTS.obsidionAccountAlpha,
  DEFAULT_CONTRACTS.obsidionAccountAlphaTest,
  DEFAULT_CONTRACTS.paylinkEmail,
  DEFAULT_CONTRACTS.paylinkDirect,
  DEFAULT_CONTRACTS.passwordFPC,
] as const

// ── Profile contract catalog ──────────────────────────────────────────

/**
 * What shape a contract's facts take, and therefore what counts as evidence it deployed.
 *
 * This is declared rather than inferred, because inference is what broke the deploy path: "an
 * address with no class id" is indistinguishable between a valid L1 entry and a broken L2 one, so a
 * completeness check built on the presence of fields silently accepted the second.
 *
 *  - `l1-address`  an address on L1. No class to verify, no artifact of ours behind it.
 *  - `l2-instance` a canonical instance on L2: an address plus the class id its code hashes to.
 *  - `l2-class`    a class with no canonical instance — paylinks are deployed per link and
 *                  alphaAccount per user, so there is no address to record and none may be invented.
 */
export type ProfileContractKind = "l1-address" | "l2-instance" | "l2-class"

export interface ProfileContractSpec {
  /** Key in the published profile's `contracts` map, and the name a plan refers to. */
  readonly profileKey: string
  /** Key in the address ledger, when the deploy path records one. Absent for standing facts. */
  readonly ledgerKey?: string
  readonly kind: ProfileContractKind
  /**
   * Carries deploy-time config the client cannot derive (ClaimFPC's `configHash` +
   * `policyManifest`). It must travel with the deployment that produced it: consumers recompute the
   * policy root, so a manifest inherited against a new address fails at the wallet, not at publish.
   */
  readonly policyBearing?: boolean
  /**
   * Not produced by any deploy of ours, so it can never make a release "complete" and must stay out
   * of every plan. `accountFactory` is the case: the OxideAccountFactory is deployed by the operator
   * runbook (see `deploy.ts`) and its address is maintained by hand in the ledger's top-level
   * `l1Addresses.<network>.factory`. Reconcile inherits it version to version.
   */
  readonly standing?: boolean
}

/**
 * Every contract a published profile carries, keyed by its profile name.
 *
 * Three vocabularies meet here and none of them agree, which is why the mapping is explicit:
 * the profile's key, the address ledger's key, and the wallet's `ContractName`. The read side of
 * the same translation lives in `toContractServiceConfig` — keep the two in step.
 *
 * `assertedToken` is deliberately absent: it is oxide's consolidated token, reached through the
 * oxide manifest pointer, and must never be copied into a profile even though the ledger holds a
 * row for it.
 */
export const PROFILE_CONTRACTS: readonly ProfileContractSpec[] = [
  { profileKey: "accountFactory", kind: "l1-address", standing: true },
  { profileKey: "adminAccount", ledgerKey: "adminAccount", kind: "l2-instance" },
  { profileKey: "sponsorFPC", ledgerKey: "sponsorFPC", kind: "l2-instance" },
  { profileKey: "obsidionFPC", ledgerKey: "obsidionFPC", kind: "l2-instance" },
  { profileKey: "oidcKeyRegistry", ledgerKey: "oidcKeyRegistry", kind: "l2-instance" },
  { profileKey: "passwordFPC", ledgerKey: "passwordFPC", kind: "l2-instance" },
  { profileKey: "claimFpc", ledgerKey: "claimFpc", kind: "l2-instance", policyBearing: true },
  { profileKey: "paylinkDirect", ledgerKey: "paylinkDirect", kind: "l2-class" },
  { profileKey: "paylinkEmail", ledgerKey: "paylinkEmail", kind: "l2-class" },
  { profileKey: "alphaAccount", ledgerKey: "obsidionAccountAlpha", kind: "l2-class" },
] as const

const PROFILE_CONTRACTS_BY_KEY: ReadonlyMap<string, ProfileContractSpec> = new Map(
  PROFILE_CONTRACTS.map((spec) => [spec.profileKey, spec]),
)

const PROFILE_CONTRACTS_BY_LEDGER_KEY: ReadonlyMap<string, ProfileContractSpec> = new Map(
  PROFILE_CONTRACTS.filter((spec) => spec.ledgerKey).map((spec) => [spec.ledgerKey!, spec]),
)

/** The spec for a profile key, or undefined when the profile carries a name we do not deploy. */
export function profileContractSpec(profileKey: string): ProfileContractSpec | undefined {
  return PROFILE_CONTRACTS_BY_KEY.get(profileKey)
}

/** The spec for a ledger key, or undefined — which is how `assertedToken` gets skipped. */
export function ledgerContractSpec(ledgerKey: string): ProfileContractSpec | undefined {
  return PROFILE_CONTRACTS_BY_LEDGER_KEY.get(ledgerKey)
}

/** Contracts a deploy can actually produce, and therefore the only ones a plan may name. */
export const DEPLOYABLE_PROFILE_CONTRACTS: readonly string[] = PROFILE_CONTRACTS.filter(
  (spec) => !spec.standing,
).map((spec) => spec.profileKey)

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

// Every network runs an 18-dec stablecoin (TestERC20 on sandbox/testnet, BOLD on
// mainnet). The resolver + fail-loud guard are retained so a future token with
// different decimals is a single-entry change. Nothing here reads env or ambient
// network, so this stays outside the eager-evaluation ordering contract for the
// URL block below.
export const TOKEN_DECIMALS_BY_NETWORK: Record<Network, number> = {
  [Network.SANDBOX]: 18,
  [Network.TESTNET]: 18,
  [Network.MAINNET]: 18,
}

export function tokenDecimalsForNetwork(network: Network): number {
  const decimals = TOKEN_DECIMALS_BY_NETWORK[network]
  // Guard the `NETWORK as Network` casts at the call sites: an unrecognized env value would
  // otherwise return undefined and mis-scale every amount as NaN deep in the math. Fail loud instead.
  if (decimals === undefined) throw new Error(`tokenDecimalsForNetwork: unknown network ${network}`)
  return decimals
}

// ── Local config ─────────────────────────────────────────────────────

// Declared here (not in ./types) so the defaults object and the shape stay one
// declaration; ./types re-exports the type, mirroring the Network enum pattern.
export interface LocalConfig {
  devMode: boolean
  /** Opt-in analytics: false (the default) sends nothing. */
  analyticsConsent: boolean
  /** Whether the consent prompt has been answered — a decline is a persisted `false` consent. */
  analyticsAsked: boolean
}

export const LOCAL_CONFIG_DEFAULTS: LocalConfig = {
  devMode: false,
  analyticsConsent: false,
  analyticsAsked: false,
}

/** Every setting persists under its own storage key: `obsidion_config:<key>`. */
export const CONFIG_STORAGE_KEY_PREFIX = "obsidion_config:"

// ── Chain ────────────────────────────────────────────────────────────

export const L1_CHAIN_ID = {
  LOCAL: 31337,
  SEPOLIA: 11155111,
  MAINNET: 1,
}

/** Network → L1 chain id. The only per-network PXE/L1 axis (DESIGN.md §5.7). */
export const L1_CHAIN_ID_BY_NETWORK: Record<Network, number> = {
  [Network.SANDBOX]: L1_CHAIN_ID.LOCAL,
  [Network.TESTNET]: L1_CHAIN_ID.SEPOLIA,
  [Network.MAINNET]: L1_CHAIN_ID.MAINNET,
}

export function l1ChainIdForNetwork(network: Network): number {
  const id = L1_CHAIN_ID_BY_NETWORK[network]
  if (id === undefined) throw new Error(`l1ChainIdForNetwork: unknown network ${network}`)
  return id
}

/**
 * Prefix of the bootstrap key's L2 binding message,
 * keccak(L2_BINDING_MESSAGE_PREFIX || l2_address_be32). Must match ClaimFPC's
 * in-circuit BINDING_PREFIX (claim_fpc/src/eligibility.nr).
 */
export const L2_BINDING_MESSAGE_PREFIX = "OBSIDION_L2_BINDING_V1"

// Keyless public endpoints, used only as the last-resort default when no build supplies its own
// (VITE_L1_RPC_URL / EXPO_PUBLIC_L1_RPC_URL). They are rate-limited — a deployment that reads L1 in
// anger points at a keyed provider.
export const L1_RPC_URL = {
  LOCAL: "http://localhost:8545",
  SEPOLIA: "https://ethereum-sepolia-rpc.publicnode.com",
  MAINNET: "https://ethereum-rpc.publicnode.com",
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

// TODO: This is annoying we have all of these, they need to be cleaned and unified
export const TESTNET_NODE_URL = "https://v5.testnet.rpc.aztec-labs.com"

export const AZTEC_NODE_URL = _env("AZTEC_NODE_URL") || "http://localhost:8080"

// ── Registry URLs ────────────────────────────────────────────────────

export const ADDRESS_REGISTRY_URL =
  _env("ADDRESS_REGISTRY_URL") || "https://addresses.zk.money/addresses/latest.json"

// ── Oxide env-registry ───────────────────────────────────────────────
// Builds bake ONLY this pointer (manifest URL + pinned version key); the
// oxide-owned values behind it (enclaveUrl, portal, token, l2Token) roll at
// runtime and are fetched as one atomic tuple by OxideEnvRegistryClient in
// @obsidion/contracts.
//
// "v5" is the canonical post-cutover stream (its tuple's rollupVersion matches
// the canonical GENERATIONS entry); "v4" is the frozen band's stream, still
// read by the migration exit. The manifest's other keys (vtest, mitch, alvaro)
// are personal dev streams: never pin those, and never follow "latest".
//
// dev.json must NEVER ship in a released binary — wallet-mobile's release
// guard throws on it in non-dev builds. staging.json is the shipped manifest;
// dev.json is reachable only via the local-smoke escape hatch in
// wallet-mobile's config.ts (EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE).
export const OXIDE_ENV_PROFILES: Partial<Record<Network, OxideEnvProfile>> = {
  // `version` and `expectedGitSha` here are FALLBACKS: wallet-mobile derives both from the
  // canonical GENERATIONS entry (same rule boot uses), so the manifest band always matches the
  // booted rollup and cutover needs no edit here. Per-band shas live on the GENERATIONS entries.
  [Network.TESTNET]: {
    manifestUrl: "https://d1g9k2awa2mp7i.cloudfront.net/staging.json",
    version: "v5",
  },
  // Only testnet has a baked default. Sandbox uses the local-smoke override;
  // mainnet's profile is env-supplied (EXPO_PUBLIC_OXIDE_*_MAINNET, Design B),
  // so neither is baked here.
}

// Mainnet a1 values the app supplies itself — prod.json leaves them zero/empty by
// design. entryPoint is the canonical ERC-4337 v0.8 singleton (same address on
// every chain); ensDomain is the naming domain the wallet composes tags under.
// Deployment-invariant, so safe to pin here; the tradeoff is one-way — a change
// only ships via an app release, not a manifest rotation.
export const MAINNET_ENTRY_POINT = "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108"
export const MAINNET_ENS_DOMAIN = "zk.money"

// The `dev` env profile — oxide's live v4 deployment on Sepolia. It is NOT in
// OXIDE_ENV_PROFILES (that map holds the shipped per-network default, staging);
// it is selected only when EXPO_PUBLIC_OXIDE_ENV=dev (wallet-mobile config.ts),
// and the release guard blocks it from a shipped binary unless the local-smoke
// escape hatch (EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE) is set.
// `expectedGitSha` is the FULL 40-char deploy sha of the deployed STAGING cut; the
// boot-time drift WARN (OxideEnvRegistryClient) compares the live tuple.gitSha
// against it full-to-full. This dev override carries the v4 staging cut (the
// shipped testnet profile pins the v5 stream's own cut); each moves only when
// its deployment rolls.
// The `vendor/oxide` pin is separate: it may sit on a NEWER deploy cut than
// this sha when that cut is interface-identical (same contract sources → same
// class-ids/VKs), which serves multiple live deployments from one pin (§5.5).
// So do NOT sync these shas to the vendor pin — bump each only when its own
// deployment rolls. dev.json may deploy a different cut, in which case a dev
// boot fires the drift WARN by design.
export const OXIDE_DEV_ENV_PROFILE: OxideEnvProfile = {
  manifestUrl: "https://d1162cdsa8f9md.cloudfront.net/dev.json",
  version: "v5",
  expectedGitSha: "49f7819abbe323170efcfcc205aa7a3ac8d35669",
}

// ── Service ports ────────────────────────────────────────────────────
// Default ports for backend services. Each service composes
// `process.env.PORT || SERVICE_PORTS.<service>` at use site; the env
// override stays authoritative. `as const` gives consumers literal
// types (e.g. `5060` not `number`).

export const SERVICE_PORTS = {
  senderDiscovery: 5050,
  accountService: 5060,
  zkmoneyApi: 5070,
  addressRegistry: 8082,
  configService: 8083,
} as const

// ── BEGIN AUTO-GEN: contract class ids ──
// AUTO-GENERATED by packages/backend/src/deploy.ts. Do NOT add imports or
// runtime computation inside this section — the regenerator rewrites it
// verbatim and only inert literals survive. Refresh via
// `pnpm tsx packages/backend/scripts/deploy.ts --network testnet
// --version <v> --recompilePaylinks` (class ids change only when the
// paylink Noir source changes).

export const EXPECTED_PAYLINK_CLASS_IDS: Partial<Record<ContractName, string>> = {
  paylinkDirect: "0x1dfb2c0ff2f38d78af265907dd4276da3493ea69898bb3e26dff52427cf028cd",
  paylinkEmail: "0x210255f7feb97bcffd1c4cc6d284239a7f72862e58c9ec24123c8365a1d21f92",
}
// ── END AUTO-GEN: contract class ids ──

// ── BEGIN AUTO-GEN: zkjwt vkey hash ──
// AUTO-GENERATED by packages/backend/src/deploy.ts (refreshZkJwtVkeyHash). The zkJWT
// circuit's verifying-key hash: plain Poseidon2 of the `bb write_vk` fields. PaylinkEmail
// .deposit binds it per paylink; the SDK reads it to supply the deposit
// `vkey_hash` arg. Kept in lockstep with circuits/zkJWT/target/vk/vk by Check D in
// packages/backend/scripts/check-paylink-freshness.ts. Do NOT edit by hand.
export const ZKJWT_VKEY_HASH = "0x154dc26037493f350c1518dce36ed3dc11ed47bc51ea31e56fdca34065188935"
// The vk itself (base64 of the committed circuits/zkJWT/target/vk/vk bytes): the [Field; 115]
// PaylinkEmail.claim takes; hashing it must reproduce ZKJWT_VKEY_HASH (sdk getZkJwtVkey asserts).
// prettier-ignore
export const ZKJWT_VK_BASE64 = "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"
// ── END AUTO-GEN: zkjwt vkey hash ──

/** UltraHonk vk field count for the zkJWT circuit (`bb write_vk` output). */
export const VKEY_FIELD_COUNT = 115
/** UltraHonk proof field count for the zkJWT circuit. */
export const PROOF_FIELD_COUNT = 458
/** Public input count emitted by the zkJWT circuit. */
export const ZKJWT_PUBLIC_INPUT_COUNT = 7

/**
 * Exit-broadcast calls per v5 transaction: the account entrypoint's 5-slot AppPayload
 * (ACCOUNT_MAX_CALLS in payloads.nr) minus the sponsor-FPC fee call in slot 0.
 */
export const MAX_EXIT_CALLS_PER_TX = 4

// ── Generation manifest ──────────────────────────────────────────────
// The rollup generations THIS app build supports, keyed by on-chain rollup
// version (types/exitBundle.ts GenerationManifestEntry). Frozen entries name
// the demoted chain surface + exit-bundle asset; the canonical entry is the
// live generation. Deprecating a generation = deleting its entry + asset.
// The L1 registry (getCanonicalRollup()) stays the runtime source of truth;
// the manifest↔registry cross-check is deferred follow-up work.
//
// PoC wiring: sandbox/harness only. The harness deploys portal/ERC20 fresh per
// run, so those land in the entry at runtime from the migration handoff (the
// dev trigger / test overrides the placeholders); testnet values are added
// when a real cutover is scheduled.
// `version` is the on-chain rollupVersion detectGenerations matches against
// (node_getNodeInfo → rollupVersion), NOT a human "v4/v5" label. The dual-rollup
// sandbox/harness reports these deterministic per-config values (:8080 frozen,
// :8081 canonical); re-read via node_getNodeInfo if the harness rollup config
// changes. Real testnet values replace these when a cutover is scheduled.
export const GENERATIONS = [
  {
    version: 4127419662, // v4 testnet canonical v4 rollup (:8080, pre-upgrade)
    status: "frozen",
    stack: "v4", // wallet/PXE built from the frozen sdk snapshot (sdk-mobile-v4), 4.3.0 node_* RPC
    // v4 native fork: the *_v4 dynamic frameworks (BBRN_v4 / ACVMRN_v4 / NoircAbiRN_v4),
    // acvm/noirc crates pinned to noir 1d9727a6 (v4.3.0). nativeHandles bind the
    // toolchain (prover/simulator) and the honk path (setHonkGeneration) to this fork.
    nativeRuntime: true,
    nativeHandles: { bb: "BBRNV4", acvm: "__acvmnativeV4", noirc: "__noircabinativeV4" },
    contractServiceVersion: "0.0.2", // v4 deployed contracts live in the registry's 0.0.2 slot
    nodeUrl: "https://v4.testnet.rpc.aztec-labs.com",
    // Staging v4 band, from oxide SSM /oxide/staging/versions/v4/* and verified on chain.
    // Sepolia carries a SECOND v4 portal (0x390C2e7B…dc120) with the same ROLLUP_VERSION and
    // the same underlying but a different POOL (0x15Ac385f…B859 vs 0x7c464Ec6…36d6). Pinning
    // that one yields a well-formed payload aimed at the wrong pool rather than a loud failure,
    // so check UNDERLYING() and POOL() against SSM before changing these. The harness still
    // overrides both at runtime from the migration handoff.
    portalAddress: "0x464A098BB52e5D5E2019c78D43BBAF255B2F7fD3",
    erc20Address: "0x6b9ef1a089feeff90695ac7cf19be39f4b8a0334",
    // Exit-flow SubsidyManager for the frozen v4 portal — a required Pool.processWithdrawals
    // argument, which the Pool rejects at zero. SSM-only in this deployment; read from
    // versions.v4.current once oxide publishes it. NOT the deposit-flow subsidyManager the
    // manifest exposes. Require PORTAL() to equal portalAddress above before pinning a
    // replacement — the address first supplied for this slot was the v5 band's.
    exitSubsidyManager: "0xf9103D478DC61Cb41E3cFeF2845EBF14FB7fCd21",
    // Deploy sha of the staging v4 oxide cut; the exit WARNs if the live manifest drifts.
    expectedGitSha: "6e97c0bc0207ab0334734ac941165f3c76479d9b",
    bundleAsset: "exit-v4",
    // Canonical v4 backend pins the staging tier (*.staging.zk.money). Sandbox/local
    // overrides still win via EXPO_PUBLIC_* in wallet-mobile config.ts.
    services: {
      addressRegistry: "https://addresses.staging.zk.money",
      accountService: "https://account.staging.zk.money",
      resolver: "https://d27h6gh6pews1y.cloudfront.net/{sender}/{data}.json",
    },
  },
  {
    version: 1821665230, // v5 testnet rollup (v5.testnet.rpc.aztec-labs.com node_getNodeInfo → rollupVersion)
    status: "canonical",
    stack: "v5", // wallet/PXE built from the current @obsidion/sdk (v5 aztec_* RPC)
    // v5 native fork: the *_v5 dynamic frameworks (BBRN_v5 / ACVMRN_v5 / NoircAbiRN_v5),
    // rust-v5 crate pinned to noir c57152f9 (aztec 5.0.1). Packaged
    // alongside v4 (both nativeRuntime) — the JS toolchain selects per generation.
    nativeRuntime: true,
    nativeHandles: { bb: "BBRNV5", acvm: "__acvmnativeV5", noirc: "__noircabinativeV5" },
    contractServiceVersion: "0.0.3", // v5 deployed contracts live in the registry's 0.0.3 slot
    nodeUrl: "https://v5.testnet.rpc.aztec-labs.com",
    // Staging v5 band's portal. Verified against the manifest before pinning, per the v4 entry's
    // note: POOL() == current.pool and UNDERLYING() == shared.token.
    portalAddress: "0x63106a40897B33Ae00F7b315B1c8D6469AF505f6",
    erc20Address: "0x6b9ef1a089feeff90695ac7cf19be39f4b8a0334",
    // Deploy sha of the staging v5 oxide cut (drift-WARN comparator when v5 is the active band).
    expectedGitSha: "5e839cdbfedb7cba359c20efa0324d52ab3af184",
    // Non-canonical v5 runs its own backend stack on an offset band (+100) so it coexists with the
    // canonical v4 stack on base ports. The v5 launcher must start these on the same ports.
    services: {
      addressRegistry: "https://addresses.staging.zk.money",
      accountService: "https://account.staging.zk.money",
      resolver: "https://d27h6gh6pews1y.cloudfront.net/{sender}/{data}.json", // we need to manually point this to the new rollup
    },
  },
] as const

// ── Test fixtures ────────────────────────────────────────────────────
// Industry-standard Anvil/Hardhat dev seed. Used by both backend
// (deploy) and wallet (front-core, sdk fixtures) streams as the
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

// ── BEGIN AUTO-GEN: sipa_user_resolution vkey ──
// AUTO-GENERATED by packages/sdk/scripts/app-attest/generate-app-attest-vkey.mjs
// (run via `pnpm build-contracts -c sipa_user_resolution`). Do NOT edit by hand —
// the regenerator rewrites everything between the BEGIN/END markers verbatim,
// and only inert literals survive. The web wallet's SIPA self-broadcast and the ClaimFPC deploy config all
// import SIPA_RESOLUTION_VK_BASE64 from here.
// prettier-ignore
export const SIPA_RESOLUTION_VK_BASE64 = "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"
// ── END AUTO-GEN: sipa_user_resolution vkey ──
