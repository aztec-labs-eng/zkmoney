/**
 * Web glue for the onboarding rails, over shared front-core primitives
 * (`startOxideRegistrationSession`, `resolveTagViaRegistry`): the gasless L1 NameClaim
 * (account-service), the ClaimFPC eligibility witness every sponsored rail batches its
 * subscription with, and the returning-user recovery flows (reuse a passkey for a new
 * tag; fresh-device enter via on-chain lookup). Fresh passkey-account creation runs
 * through front-core's `useAccount().createAccount`, same as mobile.
 *
 * Onboarding's account-service gate accepts a synthetic keyId against an `IS_TEST_MODE`
 * deployment (sandbox, the e2e); a real deployment still needs a credential provider wired
 * into `claimTag`'s `AccountServiceClient` before its gated routes will pass (tracked
 * alongside the registration-by-deposit rewrite — see docs/proposals/registration-fee-plan.md).
 */
import { Fr } from "@aztec/aztec.js/fields"
import { keccak256, concatHex, toBytes, toHex, type Address, type Hex } from "viem"
import type { PrivateKeyAccount } from "viem/accounts"
import { L2_BINDING_MESSAGE_PREFIX } from "@obsidion/core/constants"
import { isAllZeroHex } from "@obsidion/core/oxide"
import {
  AccountServiceClient,
  AccountStorage,
  composeWireNameHash,
  matchWireNameHash,
  createOxideL1Reader,
  resolveStoredCredentialId,
  createRegistrationSipaDeriver,
  deriveBootstrapKey,
  pubkeyToR1KeyArg,
  resolveOxideAccountFactory,
  resolveRecoveredMsk,
  startOxideRegistrationSession,
  type AnchorTier,
  type BootstrapKeyProvider,
  type NameClaimResponse,
  type NameTakenReason,
  type OxideRegistrationSessionDeps,
  type RecoveredCandidates,
  type ResolvedMsk,
  type OxideRegistrationStage,
  type OxideSignDeps,
  type RegistrationBroadcaster,
} from "@obsidion/front-core"
import { SANDBOX_REGISTRATION_BENEFICIARY_ID } from "@obsidion/core/constants"
import { makeRegistrationDepositSeeder } from "./registrationDepositSeed"
import { readRegistrationAmounts, resolveBeneficiary } from "./registrationTerms"
import { getPendingStore } from "./webRegistration"
import { updateTicketSignup, type TicketSignupStash } from "../paylink/claimStash"
import { registrationSliceGross } from "../paylink/paylinkSignupQuote"
import { redeemGoldenTicketForLink } from "./goldenTicket"
import { createWebRegistrationBroadcaster } from "./webRegistrationBroadcast"
import {
  readFpcFundingCut,
  ContractService,
  type ObsidionWallet,
  type ObsidionAccount,
  type AlphaAuthProvider,
  type NameClaimWitness,
  type OxideAccountBinding,
  type PrfSlot,
  type RecoverPasskeyResult,
} from "@obsidion/sdk"
import {
  getOxideTuple,
  l1PublicClient,
  oxideEnvFor,
  requireTupleField,
} from "../../config/oxideTuple"
import type { WebWalletConfig } from "../../config/env"
import { NoPrfError, PasskeyPolicyError, currentDevicePosture } from "@obsidion/passkey-web"
import { GateCancelledError, type CeremonyGate } from "../identity/ceremonyGate"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { type BeginRecoveryResult, isUnsettled } from "../../platform/auth/WebAlphaAuthService"
import { usertagFor } from "../../platform/auth/WebPasskeyIdentityMap"
import { awaitHandoffMaterial } from "../../platform/storage/handoffMaterial"
import { anchorTiers, requireResolved } from "./recoveryProbes"
import { resolveTagForCommit } from "../contacts/registryResolution"

const NAME_GRANT_KEY = "obsidion.name-grant"
let nameGrant: string | undefined

export function stashInboundNameGrant(): void {
  const url = new URL(window.location.href)
  if (!url.searchParams.has("grant")) return

  nameGrant = url.searchParams.get("grant") || undefined
  try {
    if (nameGrant) window.sessionStorage.setItem(NAME_GRANT_KEY, nameGrant)
    else window.sessionStorage.removeItem(NAME_GRANT_KEY)
  } catch {
    // The in-memory copy still keeps this page's claim usable when storage is unavailable.
  }

  url.searchParams.delete("grant")
  window.history.replaceState(window.history.state, "", url)
}

export function nameGrantToken(): string | undefined {
  if (nameGrant) return nameGrant
  try {
    return window.sessionStorage.getItem(NAME_GRANT_KEY) ?? undefined
  } catch {
    return undefined
  }
}

export type ClaimStatus = "reserved" | "claimed"

export type EnterResult =
  | { entered: true; handle: string; address: string; account: ObsidionAccount }
  /** The passkey's predicted account has no Registry record: a nameless account, or onboarding
   *  died before the claim. The caller decides — nameless re-entry needs the recovered account
   *  and the bootstrap key for the admission check. */
  | {
      entered: false
      reason: "unclaimed"
      account: ObsidionAccount
      bootstrap: PrivateKeyAccount
    }
  /** Claim found; the plaintext tag is needed to name it (hash-only on-chain). */
  | { entered: false; reason: "confirm"; claim: EnteredClaim; account: ObsidionAccount }
  /** No anchor named either candidate key. Nothing was committed or written. */
  | { entered: false; reason: "unknown" }

/** The recovered on-chain claim, pending a plaintext tag to name it. */
export interface EnteredClaim {
  nameHash: string
  address: string
  ensDomain: string
}

/**
 * Key material the L1 claim + FPC subscribe steps need, gathered after
 * `useAccount().createAccount` (or a recovery flow here) has committed the MSK.
 */
export interface OnboardingKeys {
  account: ObsidionAccount
  secretKey: Fr
  authProvider: AlphaAuthProvider
  /** 0x-prefixed 64-byte (x‖y) passkey R1 pubkey. */
  pubkeyHex: string
}

function bigintTo32(value: bigint): Uint8Array {
  return toBytes(toHex(value, { size: 32 }))
}

function pubkeyHexFrom(x: Buffer, y: Buffer): string {
  return `0x${Buffer.concat([x, y]).toString("hex")}`
}

/** Persist the account so a reload's `useAccount` mount can recover it. */
async function persistAccount(account: ObsidionAccount, credentialId: string, pubkey: string) {
  await AccountStorage.get().addWebauthnAccount(
    "Account 1",
    account.getCompleteAddress().toString(),
    { credentialId, pubkey, authenticatorType: "platform" },
  )
}

/**
 * Adopt a resolved candidate: rebuild the account on this wallet, record the breadcrumb, then
 * commit the MSK and persist the account record — the shared tail of every recovery flow. Only
 * called with a candidate an anchor named. Everything that can fail runs before the session
 * switches, and the identity-map record precedes the commit so a failure after it still leaves a
 * record the next unlock verifies against. `beforeCommit` runs once the account and its record
 * exist and before storage moves to the new account: the last moment the previous account's
 * records can be closed where they live.
 */
async function adoptRecoveredAccount(
  wallet: ObsidionWallet,
  recovered: RecoverPasskeyResult,
  msk: Fr,
  slot: PrfSlot,
  attempt: AbortSignal,
  beforeCommit?: () => Promise<void>,
): Promise<ObsidionAccount> {
  const auth = getAuthService()
  throwIfCancelled(attempt)
  const account = await wallet.createObsidionAccount(msk, recovered.authProvider)
  await auth.recordRecoveryMetadata({
    credentialId: recovered.credentialId,
    l2Address: account.getAddress().toString(),
    pubkey: recovered.pubkey,
    prfSlot: slot,
    isMskRoot: true,
    authenticatorType: "platform",
  })
  await beforeCommit?.()
  // The session switches here; a cancel that landed during the awaits above must not switch it.
  throwIfCancelled(attempt)
  await auth.commitSecret({ secretKey: msk, authProvider: recovered.authProvider })
  await persistAccount(account, recovered.credentialId, recovered.pubkey)
  return account
}

/** `deriveAccountAddress` bound to the wallet and a settled signing key, in the string form every anchor compares. */
const deriveAddressWith = (wallet: ObsidionWallet, pubkeyHex: string) => async (msk: Fr) =>
  (await wallet.deriveAccountAddress(msk, pubkeyHex)).toString()

/**
 * Gather the key material the claim + FPC steps need. Call right after
 * `createAccount` — `getAuthService()` is the same singleton `useAccount` drove,
 * so the MSK / auth provider are already committed.
 */
export async function collectOnboardingKeys(account: ObsidionAccount): Promise<OnboardingKeys> {
  const auth = getAuthService()
  const secretKey = await auth.getSecretKey()
  const authProvider = await auth.getAuthProvider()
  if (!secretKey || !authProvider) {
    throw new Error("wallet is locked — cannot continue onboarding")
  }
  const [x, y] = await authProvider.getPubkeys()
  return { account, secretKey, authProvider, pubkeyHex: pubkeyHexFrom(x, y) }
}

export async function getClaimStatus(handle: string): Promise<ClaimStatus> {
  const resolution = await resolveTagForCommit(handle)
  // Unclaimed names are reserved for whoever typed them; a claimed one (incl. a
  // stale-rollup record) routes to /enter, where the passkey proves ownership.
  return resolution.status === "notFound" ? "reserved" : "claimed"
}

/**
 * The tag cannot be claimed, and why. The reason decides where the user goes next, so it survives
 * as far as the copy rather than collapsing into one failure.
 */
export class NameTakenError extends Error {
  constructor(readonly reason: NameTakenReason, readonly handle: string) {
    super(`@${handle} is already taken`)
    this.name = "NameTakenError"
  }
}

/** The asserted passkey derives a different account than the one the claim was started with. */
export class PasskeyMismatchError extends PasskeyPolicyError {
  constructor() {
    super("that isn't the passkey this claim was started with")
    this.name = "PasskeyMismatchError"
  }
}

/**
 * What a hand-off can tell the wallet about an existing passkey so entering is a single prompt:
 * the credential to assert with, and its public key (raw 64-byte `x||y`, hex), which saves the
 * second assertion that would otherwise recover it. Both are checked against the signature; a
 * hint that does not match throws rather than selecting a key. `expectedL2Address` and
 * `policyVersion` come from a campaign that already follows this wallet's slot rule; the address
 * only orders and narrows the candidates, it never anchors one on its own. `discover` leaves the
 * browser's list open instead of naming a credential; `chooser` bypasses the cache and hand-off so
 * the user picking a different passkey is never answered by a saved key.
 */
export interface PasskeyHints {
  credentialId?: string
  pubkeyHex?: string
  expectedL2Address?: string
  policyVersion?: string
  discover?: boolean
  chooser?: boolean
}

/** The hand-off contract version whose `expectedL2Address` was derived under this wallet's slot rule. */
export const HANDOFF_POLICY_VERSION = "phone-v1"

/**
 * Which passkey a ceremony asks for: a hinted hand-off, a known credential, or the open chooser.
 * `handoff` marks the hand-off navigation itself, the one place bridge material may be taken.
 * `discover` runs a discoverable ceremony (no credential pinned); `chooser` bypasses the
 * ceremony-free sources (cache and hand-off) so no saved key answers.
 */
export type CeremonyRequest = {
  credentialId?: string
  pubkeyHex?: string
  discover?: boolean
  chooser?: boolean
  handoff?: boolean
}

/**
 * Where the key comes from, decided without a ceremony: material the campaign bridge left for
 * this hand-off, the key this session already holds, or a ceremony described by `request`.
 */
export type KeySource =
  | { kind: "handoff"; result: RecoverPasskeyResult }
  | { kind: "cache"; result: RecoverPasskeyResult }
  | { kind: "ceremony-required"; request: CeremonyRequest }

/** How long a hand-off waits for the bridge's write when the material is not there yet. */
const HANDOFF_MATERIAL_WAIT_MS = 2_000

export async function resolveKeySource(hints?: CeremonyRequest): Promise<KeySource> {
  const request: CeremonyRequest = { ...hints }
  // The chooser is the user asking for a different passkey: no cached source may answer for them.
  if (request.chooser) return { kind: "ceremony-required", request }
  const service = getAuthService()
  if (request.handoff && request.credentialId) {
    const material = await awaitHandoffMaterial(
      request.credentialId,
      service.rpId,
      HANDOFF_MATERIAL_WAIT_MS,
    )
    if (material) {
      try {
        return { kind: "handoff", result: await service.recoverFromHandoffMaterial(material) }
      } catch (err) {
        // Material with no usable candidate is spent, and what follows decides. A rotated
        // credential is refused here as it would be after a ceremony.
        if (!(err instanceof NoPrfError)) throw err
      }
    }
  }
  const cached = await service.recoverFromCache()
  if (cached && (!request.credentialId || cached.credentialId === request.credentialId)) {
    return { kind: "cache", result: cached }
  }
  return { kind: "ceremony-required", request }
}

/**
 * The recovery `request` describes; unsettled when this browser holds no record for the passkey.
 * `signal`, when the gate handed one out, ends the prompt on the attempt's cancel.
 */
async function ceremonyFor(
  request: CeremonyRequest,
  signal: AbortSignal | undefined,
): Promise<BeginRecoveryResult> {
  const cancel = signal ? { signal } : {}
  if (request.discover) return getAuthService().beginRecovery({ discover: true, ...cancel })
  return request.credentialId && request.pubkeyHex
    ? await getAuthService().adoptKnownPasskey({
        credentialId: request.credentialId,
        pubkeyHex: request.pubkeyHex,
        ...cancel,
      })
    : await getAuthService().beginRecovery({ credentialId: request.credentialId, ...cancel })
}

/** A gate that hands out no attempt signal (the tests' stand-ins) gets one that never cancels. */
const attemptFrom = (signal: AbortSignal | undefined): AbortSignal =>
  signal ?? new AbortController().signal

/** The ceremony `request` describes, after the screen's gate, with the attempt the gate started. */
async function ceremonyPath(request: CeremonyRequest, gate: CeremonyGate) {
  const signal = await gate()
  const attempt = attemptFrom(signal)
  try {
    return { recovered: await ceremonyFor(request, signal), attempt }
  } catch (err) {
    // A cancel mid-prompt comes back as the browser's abort; it is reported as the cancel.
    throwIfCancelled(attempt)
    throw err
  }
}

/** Key material for `hints`: a ceremony-free source when one answers, else the gate and a ceremony. */
async function keyMaterial(
  hints: CeremonyRequest | undefined,
  gate: CeremonyGate,
): Promise<{ recovered: BeginRecoveryResult; source: KeySource["kind"]; attempt?: AbortSignal }> {
  const source = await resolveKeySource(hints)
  if (source.kind !== "ceremony-required") return { recovered: source.result, source: source.kind }
  return { ...(await ceremonyPath(source.request, gate)), source: "ceremony-required" }
}

const throwIfCancelled = (attempt: AbortSignal) => {
  if (attempt.aborted) throw new GateCancelledError()
}

/**
 * Settle a recovery's public key before the master key is resolved: the address depends on both,
 * so the key comes first. A key the caller can name (the one the L1 account installed at
 * registration) settles without a prompt; otherwise the passkey is asked a second time, behind
 * the gate so the user taps before a prompt that would otherwise open seconds after the last one.
 * The attempt's cancel is checked before every step this adds; nothing here writes.
 */
async function settleRecovery(
  recovered: BeginRecoveryResult,
  gate: CeremonyGate,
  attempt: AbortSignal = attemptFrom(undefined),
  key?: string,
): Promise<RecoverPasskeyResult> {
  if (!isUnsettled(recovered)) return recovered
  throwIfCancelled(attempt)
  if (key) return recovered.settle(key)
  await gate({ again: attempt })
  throwIfCancelled(attempt)
  let settled: RecoverPasskeyResult
  try {
    settled = await recovered.settle(undefined, attempt)
  } catch (err) {
    // A cancel mid-prompt comes back as the browser's abort; it is reported as the cancel.
    throwIfCancelled(attempt)
    throw err
  }
  throwIfCancelled(attempt)
  return settled
}

async function keysFor(
  account: ObsidionAccount,
  recovered: RecoverPasskeyResult,
  secretKey: Fr,
): Promise<OnboardingKeys> {
  const [x, y] = await recovered.authProvider.getPubkeys()
  return {
    account,
    secretKey,
    authProvider: recovered.authProvider,
    pubkeyHex: pubkeyHexFrom(x, y),
  }
}

/** The candidate that derives `address`, if either does. A failed derivation propagates. */
async function candidateDeriving(
  recovered: RecoveredCandidates,
  address: string,
  deriveAddress: (msk: Fr) => Promise<string>,
): Promise<{ msk: Fr; slot: PrfSlot } | undefined> {
  const wanted = address.toLowerCase()
  for (const slot of ["first", "second"] as const) {
    const msk = recovered.candidates[slot]
    if (msk && (await deriveAddress(msk)).toLowerCase() === wanted) return { msk, slot }
  }
  return undefined
}

/**
 * Reuse an EXISTING passkey for an account this browser already knows the address of (a pending
 * registration's `l2Address`, or a nameless identity's) instead of minting a fresh credential.
 * Both candidate keys are derived and the one that reproduces `expectedL2Address` is adopted; when
 * neither does, `PasskeyMismatchError` is thrown having mutated nothing.
 */
export async function reusePasskeyAccount(
  wallet: ObsidionWallet,
  expectedL2Address: string,
  hints: PasskeyHints | undefined,
  gate: CeremonyGate,
): Promise<OnboardingKeys> {
  const { recovered, attempt } = await keyMaterial(hints, gate)
  const settled = await settleRecovery(recovered, gate, attempt)
  const picked = await candidateDeriving(
    settled,
    expectedL2Address,
    deriveAddressWith(wallet, settled.pubkey),
  )
  if (!picked) throw new PasskeyMismatchError()
  const account = await adoptRecoveredAccount(wallet, settled, picked.msk, picked.slot, attemptFrom(attempt))
  return keysFor(account, settled, picked.msk)
}

/** A hand-off's key material and the candidate an anchor named. Nothing has been written yet. */
export interface ResolvedHandoff {
  recovered: RecoverPasskeyResult
  msk: Fr
  slot: PrfSlot
  /** The ceremony's attempt, when the gate handed one out; a cancel on it stops the adoption. */
  attempt?: AbortSignal
}

/**
 * Resolve a passkey this browser has no address for: a campaign hand-off, or a returning user
 * with no local record. The candidates go through the hand-off's anchor tiers (the Registry, then
 * the campaign's signup record); a hand-off address, when it names one candidate, orders the
 * candidates and narrows the probes to that one. No anchor → `NoWalletForPasskeyError`. Writes
 * nothing, so the caller can settle what else this origin holds before `adoptHandoff` switches
 * the session.
 */
export async function resolveHandoff(
  wallet: ObsidionWallet,
  config: WebWalletConfig,
  hints: PasskeyHints | undefined,
  gate: CeremonyGate,
): Promise<ResolvedHandoff> {
  const tiers = await anchorTiers(config)
  // The deriver is bound per recovery result: a fallback ceremony may recover a different key.
  const decide = async (recovered: RecoverPasskeyResult) => {
    const deriveAddress = deriveAddressWith(wallet, recovered.pubkey)
    const narrowed = await narrowToHint(recovered, hints, deriveAddress)
    let result = await resolveRecoveredMsk(narrowed, deriveAddress, tiers)
    // A hint naming the wrong sibling costs one more pass over both candidates, not the account.
    if (result.kind === "unknown" && narrowed !== recovered) {
      result = await resolveRecoveredMsk(recovered, deriveAddress, tiers)
    }
    return result
  }
  let { recovered: begun, source, attempt } = await keyMaterial({ ...hints, handoff: true }, gate)
  let recovered = await settleRecovery(begun, gate, attempt)
  // Bridge material that does not derive this browser's own record for its passkey (the campaign
  // evaluates one slot) is no candidate for that record: it is spent, and the ceremony decides.
  const usable =
    source !== "handoff" ||
    !recovered.expectedAddress ||
    (await candidateDeriving(
      recovered,
      recovered.expectedAddress,
      deriveAddressWith(wallet, recovered.pubkey),
    )) !== undefined
  let result: ResolvedMsk = usable ? await decide(recovered) : { kind: "unknown" }
  // Bridge material no anchor names was taken once and is gone; the ceremony decides as before.
  if (result.kind === "unknown" && source === "handoff") {
    ;({ recovered: begun, attempt } = await ceremonyPath(
      { credentialId: hints?.credentialId, pubkeyHex: hints?.pubkeyHex, discover: hints?.discover },
      gate,
    ))
    recovered = await settleRecovery(begun, gate, attempt)
    result = await decide(recovered)
  }
  const resolved = requireResolved(result)
  throwIfCancelled(attemptFrom(attempt))
  return { recovered, msk: resolved.msk, slot: resolved.slot, attempt }
}

/**
 * Adopt what `resolveHandoff` named: this is the step that switches the session. `beforeCommit`
 * runs after the account and its record exist, before storage moves to the new account.
 */
export async function adoptHandoff(
  wallet: ObsidionWallet,
  { recovered, msk, slot, attempt }: ResolvedHandoff,
  beforeCommit?: () => Promise<void>,
): Promise<OnboardingKeys> {
  const account = await adoptRecoveredAccount(
    wallet,
    recovered,
    msk,
    slot,
    attemptFrom(attempt),
    beforeCommit,
  )
  return keysFor(account, recovered, msk)
}

/** A hand-off's `l2` in the one form the contract allows: a `0x`-prefixed 32-byte hex address. */
const addressHint = (value: string | undefined) =>
  value && /^0x[0-9a-fA-F]{64}$/.test(value) ? value.toLowerCase() : undefined

/**
 * A hand-off address is a prefilter: when one candidate derives it, that candidate is probed first
 * and alone. A malformed hint, one matching neither candidate, or a browser holding its own record
 * for the passkey leaves the set whole. It never anchors, because both candidates come from the
 * user's own passkey and a stale or altered link could name the sibling.
 */
async function narrowToHint<R extends BeginRecoveryResult>(
  recovered: R,
  hints: PasskeyHints | undefined,
  deriveAddress: (msk: Fr) => Promise<string>,
): Promise<R> {
  const hint = addressHint(hints?.expectedL2Address)
  if (!hint || hints?.policyVersion !== HANDOFF_POLICY_VERSION || recovered.expectedAddress) {
    return recovered
  }
  const named = await candidateDeriving(recovered, hint, deriveAddress)
  if (!named) return recovered
  return { ...recovered, candidates: { [named.slot]: named.msk }, preferredSlot: named.slot }
}

/**
 * `custody` means onboarding may complete: the registration is confirmed on-chain, or the
 * optimistic session proved the bundler holds the op (`confirmed` distinguishes the two — the
 * confirmation event and the claim cache both key on it). The deferred setup recovers the
 * claim witness from the Registry's `NameClaimed` log, never from this session. `pending` is
 * resumable, never a failure — the durable record carries the state, and the UI shows
 * in-progress copy.
 */
export type ClaimTagOutcome =
  | { kind: "custody"; confirmed: boolean; oxideAccount: string }
  /** `claim` is the fresh NameClaim (+ optional fee waiver) the deposit screen renders — in memory
   *  only, same as the session result it comes from; a resumed record has no claim to show.
   *  `broadcastDone` resolves when the deferred broadcast lands (true) or fails (false). */
  | {
      kind: "pending"
      oxideAccount: string
      claim: NameClaimResponse
      broadcastDone?: Promise<boolean>
    }

/**
 * The bootstrap-key request-auth provider for `/domain/sign` (front-core `BootstrapKeyProvider`,
 * PR #1174): the wallet's own bootstrap key signs the request's `clientDataHash` directly.
 */
function bootstrapProviderFor(masterSecret: OnboardingKeys["secretKey"]): BootstrapKeyProvider {
  const bootstrap = deriveBootstrapKey(masterSecret)
  return {
    subject: bootstrap.address.toLowerCase(),
    signClientDataHash: (hash) =>
      bootstrap.sign({ hash: `0x${Buffer.from(hash).toString("hex")}` as Hex }),
  }
}

export function accountServiceFor(
  config: WebWalletConfig,
  keys: Pick<OnboardingKeys, "secretKey">,
): AccountServiceClient {
  return new AccountServiceClient(config.accountServiceUrl, {
    ...(config.accountServiceTestMode ? { testMode: true } : {}),
    // Sandbox testMode skips the HTTP gate; the bootstrap subject still names the ticket owner
    // and the NameClaim's keyId, so the ticket's entitlement prices the claim.
    bootstrapProvider: bootstrapProviderFor(keys.secretKey),
    grantToken: nameGrantToken(),
  })
}

/**
 * The broadcast leg when no wallet is in hand — the machine still returns `awaiting_deposit` (the
 * deposit address is valid; funds wait at the counterfactual address) and a later tick re-broadcasts
 * once the wallet is unlocked. The real rail is {@link createWebRegistrationBroadcaster} (D3a).
 */
const registrationBroadcastSeam: RegistrationBroadcaster = async (payload) => {
  console.warn(
    "[oxideOnboarding] no wallet wired for the registration broadcast — SIPA",
    payload.sipaAddress,
    "will be re-broadcast by a later tick once the wallet is available",
  )
}

/** The registration broadcaster for this session: the real ClaimFPC-sponsored rail when the wallet
 *  is unlocked, else the deposit-address-only fallback a later tick re-broadcasts. */
function broadcasterFor(
  handle: string,
  keys: OnboardingKeys,
  config: WebWalletConfig,
  wallet?: ObsidionWallet,
): RegistrationBroadcaster {
  return wallet
    ? createWebRegistrationBroadcaster({
        wallet,
        account: keys.account,
        contractService: ContractService.getInstance(),
        config,
        handle,
      })
    : registrationBroadcastSeam
}

/** The current account's passkey credential id, or a loud failure — registration installs the r1 key
 *  through the sweep and cannot without it. */
async function requireCredentialId(): Promise<string> {
  const credentialId = await resolveStoredCredentialId()
  if (!credentialId) {
    throw new Error(
      "no passkey credential id for the current account — cannot install the r1 key on registration",
    )
  }
  return credentialId
}

/** Assemble the deposit-driven registration session deps (shared by claimTag + the retry sign deps). */
async function registrationSessionDeps(
  handle: string,
  keys: OnboardingKeys,
  config: WebWalletConfig,
  wallet?: ObsidionWallet,
  onStage?: (stage: OxideRegistrationStage) => void,
): Promise<OxideRegistrationSessionDeps> {
  const { tuple, env, publicClient } = await oxideEnvFor(config)
  return {
    tag: handle,
    env,
    masterSecret: keys.secretKey,
    l2Address: keys.account.getAddress().toString() as Hex,
    accountService: accountServiceFor(config, keys),
    beneficiary: await resolveBeneficiary(config, Number(SANDBOX_REGISTRATION_BENEFICIARY_ID)),
    // Read live at derivation: the committed fee must be exactly what the controller checks at
    // sweep, and signed terms (when the claim carries them) take precedence over this schedule.
    scheduleFee: () => readRegistrationAmounts(config).then((amounts) => amounts.fee),
    r1Key: pubkeyToR1KeyArg(keys.pubkeyHex),
    credentialId: await requireCredentialId(),
    l1: createOxideL1Reader(publicClient),
    deriveRegistrationSipa: createRegistrationSipaDeriver({
      publicClient,
      env,
      tuple,
      network: config.network,
    }),
    broadcast: broadcasterFor(handle, keys, config, wallet),
    seedSipaDeposit: makeRegistrationDepositSeeder({
      feeToken: env.feeToken,
      l1ChainId: env.l1ChainId,
    }),
    // The address is revealed at the checkpoint; the broadcast (client proving + a block) continues
    // behind the pending step and reports through the outcome's broadcastDone.
    deferBroadcast: true,
    pendingStore: getPendingStore(),
    onStage,
  }
}

/**
 * A ticket-funded signup (the visitor chose to receive the link into a new account on a network
 * that issues tickets) redeems its golden ticket first, so the claim below quotes the reduced
 * schedule. Every refusal fails closed before the ticket is spent: a missing PXE, a network that
 * stopped issuing tickets, a note below the threshold or one that cannot cover the registration
 * slice all surface here, never as a paid quote the link was meant to cover. The ticket is the one
 * the hosting wizard hands in: a marker another page left in the tab never reaches this signup.
 */
export async function redeemLinkedGoldenTicket(
  keys: OnboardingKeys,
  config: WebWalletConfig,
  wallet: ObsidionWallet | undefined,
  ticket: TicketSignupStash | null,
): Promise<void> {
  if (!ticket) return
  if (!wallet) throw new Error("wallet is still starting, try again in a moment")
  const outcome = await redeemGoldenTicketForLink({
    wallet,
    accountService: accountServiceFor(config, keys),
    secretKey: keys.secretKey,
    fragment: ticket.fragment,
    covers: async (amount) => amount > (await ticketRegistrationSlice(config, ticket.schedule)),
  })
  if (outcome.amount !== undefined) updateTicketSignup({ amount: outcome.amount.toString() })
  switch (outcome.status) {
    case "unavailable":
      throw new Error("this network is not issuing paylink tickets — the tag price was not waived")
    case "below_threshold":
      throw new Error("this payment is below the amount that waives the tag price")
    case "cannot_cover":
      throw new Error("this payment cannot cover the account deposit")
  }
}

/** The burn the reduced schedule needs, priced with the portal's live funding cut. */
async function ticketRegistrationSlice(
  config: WebWalletConfig,
  schedule: { fee: string; minDeposit: string },
): Promise<bigint> {
  const tuple = await getOxideTuple(config)
  const fundingCut = await readFpcFundingCut(
    l1PublicClient(config),
    requireTupleField(tuple, "portal") as Address,
  )
  return registrationSliceGross(BigInt(schedule.minDeposit), BigInt(schedule.fee), fundingCut)
}

export async function claimTag(
  handle: string,
  keys: OnboardingKeys,
  config: WebWalletConfig,
  wallet?: ObsidionWallet,
  onStage?: (stage: OxideRegistrationStage) => void,
  ticket: TicketSignupStash | null = null,
): Promise<ClaimTagOutcome> {
  await redeemLinkedGoldenTicket(keys, config, wallet, ticket)
  const deps = await registrationSessionDeps(handle, keys, config, wallet, onStage)
  const result = await startOxideRegistrationSession(deps)
  switch (result.status) {
    case "taken":
      throw new NameTakenError(result.reason, handle)
    case "already_registered":
      throw new Error(
        result.name
          ? `this passkey already claimed ${result.name} — use Enter instead`
          : "this passkey already claimed another tag — use Enter to recover it",
      )
    case "registered":
      return { kind: "custody", confirmed: true, oxideAccount: result.oxideAccount }
    // awaiting_deposit: the deposit address is derived + the claim is in hand; the sender must fund
    // it before the name registers. Presented as pending — the onboarding screen's deposit panel
    // shows the address + claim, and the detection loop confirms once the relayer sweeps.
    case "awaiting_deposit":
      return {
        kind: "pending",
        oxideAccount: result.oxideAccount,
        claim: result.claim,
        broadcastDone: result.broadcastDone,
      }
  }
}

/**
 * Sign half of the pending step's forced resume tick — the collaborators the machine's re-broadcast
 * branch needs (re-derive the SIPA, re-request the claim, re-publish). The bootstrap key gates
 * `/domain/sign` directly, so this arms on any deployment with an unlocked wallet. With the wallet in
 * hand the re-broadcast rides the real ClaimFPC-sponsored rail; without it the deposit address stays
 * valid and a still-later tick retries.
 */
export async function buildRetrySignDeps(
  handle: string,
  keys: OnboardingKeys,
  config: WebWalletConfig,
  wallet?: ObsidionWallet,
): Promise<OxideSignDeps> {
  const { tuple, env, publicClient } = await oxideEnvFor(config)
  return {
    masterSecret: keys.secretKey,
    accountService: accountServiceFor(config, keys),
    r1Key: pubkeyToR1KeyArg(keys.pubkeyHex),
    credentialId: await requireCredentialId(),
    l1: createOxideL1Reader(publicClient),
    deriveRegistrationSipa: createRegistrationSipaDeriver({
      publicClient,
      env,
      tuple,
      network: config.network,
    }),
    broadcast: broadcasterFor(handle, keys, config, wallet),
    seedSipaDeposit: makeRegistrationDepositSeeder({
      feeToken: env.feeToken,
      l1ChainId: env.l1ChainId,
    }),
  }
}

/**
 * What both ClaimFPC gates rest on: the name the L1 side commits to, the bootstrap key that
 * CREATE2-derives the OxideAccount holding it, and that key's signature over this L2 address. The
 * signature never leaves the device, and every part re-derives from the master secret.
 */
export async function buildOxideAccountBinding(
  keys: Pick<OnboardingKeys, "account" | "secretKey">,
  nameHash: Hex,
): Promise<OxideAccountBinding> {
  const bootstrap = deriveBootstrapKey(keys.secretKey)
  const bootstrapPub = toBytes(bootstrap.publicKey) // 0x04 || x || y
  const bindingSig = await bootstrap.sign({
    hash: keccak256(
      concatHex([
        toHex(new TextEncoder().encode(L2_BINDING_MESSAGE_PREFIX)),
        keys.account.getAddress().toString() as Hex,
      ]),
    ),
  })
  return {
    nameHash: toBytes(nameHash),
    bootstrapPubKeyX: bootstrapPub.slice(1, 33),
    bootstrapPubKeyY: bootstrapPub.slice(33, 65),
    bindingSig: toBytes(bindingSig).slice(0, 64),
  }
}

/**
 * The NameClaim gate's eligibility witness: the binding above plus the REAL NameClaim the domain
 * owner signed.
 *
 * `nameHash` is what the signature actually covers, so a recovered claim passes the value from the
 * Registry's `NameClaimed` log rather than recomposing it — recovery then needs no plaintext tag,
 * and a stale `handle` can't silently produce a node the signature doesn't match.
 */
export async function buildClaimSubscribeWitness(
  handle: string,
  keys: Pick<OnboardingKeys, "account" | "secretKey">,
  claim: NameClaimResponse,
  config: WebWalletConfig,
  nameHash?: Hex,
): Promise<NameClaimWitness> {
  const tuple = await getOxideTuple(config)
  const ensDomain = requireTupleField(tuple, "ensDomain")
  const node = nameHash ?? composeWireNameHash(handle, ensDomain)
  return {
    ...(await buildOxideAccountBinding(keys, node)),
    nonce: bigintTo32(BigInt(claim.nonce)),
    deadline: bigintTo32(BigInt(claim.deadline)),
    claimSig: toBytes(claim.signature).slice(0, 64),
  }
}

/**
 * Returning user, passkey-first: assert the passkey, settle its signing key (`settleKey` names it
 * without a prompt; otherwise a second assertion), derive both candidate master keys, and let the
 * anchors say which one is the account — this browser's record if it has one, else the L1
 * Registry record for the OxideAccount each candidate's bootstrap key predicts. A resolved claim
 * re-registers the account and rebuilds the local records a browser-data wipe destroyed. Only the
 * tag's HASH lives on-chain, so the plaintext still needs a source: a `handle` from the claim
 * link enters directly when its hash matches; otherwise the caller confirms. No anchor →
 * `unknown`, with nothing committed or written.
 */
export async function enterWithPasskey(
  wallet: ObsidionWallet,
  config: WebWalletConfig,
  handle: string | undefined,
  options: { tiers?: AnchorTier[]; gate: CeremonyGate; chooser?: boolean; settleKey?: string },
): Promise<EnterResult> {
  const tuple = await getOxideTuple(config)
  const accountFactory = resolveOxideAccountFactory({ tuple })
  const registry = requireTupleField(tuple, "registry") as Hex
  const ensDomain = requireTupleField(tuple, "ensDomain")
  const l1 = createOxideL1Reader(l1PublicClient(config))

  // A laptop must answer over the cross-device route, so it never names a credential it may not be
  // able to reach; a phone answers with its own authenticator, so it keeps the pin and goes straight
  // to the biometric. The chooser is discoverable on either device.
  const discover = options.chooser || currentDevicePosture() === "laptop"
  const { recovered: begun, attempt } = await keyMaterial(
    discover ? { discover: true, ...(options.chooser ? { chooser: true } : {}) } : undefined,
    options.gate,
  )
  const recovered = await settleRecovery(begun, options.gate, attempt, options.settleKey)
  const resolved = await resolveRecoveredMsk(
    recovered,
    deriveAddressWith(wallet, recovered.pubkey),
    options.tiers ?? (await anchorTiers(config)),
  )
  if (resolved.kind === "unknown") return { entered: false, reason: "unknown" }
  const { msk, slot } = requireResolved(resolved)
  const cancel = attemptFrom(attempt)
  throwIfCancelled(cancel)
  // Read before `adoptRecoveredAccount` rewrites the credential's breadcrumb.
  const remembered = usertagFor(config.rpId, recovered.credentialId)

  // The Registry record names the claim: the MSK's bootstrap key CREATE2-predicts the
  // OxideAccount, and `nameOf[account]` carries the tag's hash. A resolved candidate with a zero
  // record is a nameless account this browser already knew.
  const predicted = await l1.predictAccountAddress(accountFactory, deriveBootstrapKey(msk).address)
  const nameHash = await l1.readNameOf(registry, predicted)
  throwIfCancelled(cancel)
  if (isAllZeroHex(nameHash)) {
    const unclaimed = await adoptRecoveredAccount(wallet, recovered, msk, slot, cancel)
    return {
      entered: false,
      reason: "unclaimed",
      account: unclaimed,
      bootstrap: deriveBootstrapKey(msk),
    }
  }

  const account = await adoptRecoveredAccount(wallet, recovered, msk, slot, cancel)
  const claim: EnteredClaim = {
    nameHash: nameHash.toLowerCase(),
    address: account.getAddress().toString(),
    ensDomain,
  }
  // Naming the claim: the caller-supplied handle (from the claim link) or the tag this
  // credential claimed on this browser, each verified against the on-chain nameHash — a wrong
  // or missing one confirms manually.
  const matched =
    (handle && tagMatches(claim, handle)) || (remembered && tagMatches(claim, remembered)) || null
  if (matched) {
    return { entered: true, handle: matched, address: claim.address, account }
  }
  return { entered: false, reason: "confirm", claim, account }
}

/** The bare form of `handle` that hashes to the entered claim's node; null when none does. */
export function tagMatches(entered: EnteredClaim, handle: string): string | null {
  return matchWireNameHash(handle, entered.ensDomain, entered.nameHash as Hex)
}

export function confirmTag(
  entered: EnteredClaim,
  handle: string,
): { handle: string; address: string } {
  const matched = tagMatches(entered, handle)
  if (!matched) throw new Error(`@${handle} is not the tag this passkey claimed`)
  // The matched form is what re-hashes to the claim on every later detection tick.
  return { handle: matched, address: entered.address }
}
