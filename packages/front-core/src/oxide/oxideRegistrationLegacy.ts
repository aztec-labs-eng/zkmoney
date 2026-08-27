/**
 * The 4337 optimistic-claim registration machine — the rail the web wallet's onboarding drives:
 * land `Registry.userSignup` gaslessly through the account-service bundler (claim → build →
 * sponsor → sign → bundle), with the per-user L1 OxideAccount deploying via ERC-4337 `initCode`
 * inside the same sponsored op. The deposit-gated machine lives in `oxideRegistration.ts`; both
 * rails share one entry-point pair there, one `PendingRegistrationRecord` schema, and one
 * serialization tail — `attest` in the session deps (and the absence of `deposits` in the resume
 * deps) routes here.
 *
 * `legacySessionBody` stamps a durable `claiming` record, then claims, signs and hands the op to
 * the server, returning as soon as custody is proven; `legacyResumeTick` ticks the pending record
 * from ANY point in that pipeline to on-chain confirmation — the record exists before the first
 * backend call, so no crash between the stamp and confirmation strands the registration.
 *
 * Pure over injected collaborators (account-service client, L1 reader) so the full request
 * sequence is testable without HTTP/RPC/native passkeys. Deterministic key material makes it
 * resumable: a crash mid-flow re-derives the SAME account and picks up where it left off.
 */

import { type Address, type Hex, zeroAddress } from "viem"
import {
  type DomainAuthArg,
  type PackedUserOperation,
  type R1PublicKeyArg,
  type UserArg,
  DUMMY_K1_SIGNATURE,
  buildUserOp,
  encodeAccountInitCode,
  encodeAddAuthKey,
  encodeExecuteBatch,
  encodeSetData,
  encodeUserSignup,
  signK1UserOpHash,
} from "@oxide/l1-contracts"
import { buildXmtpBinding, deriveXmtpSigner } from "@obsidion/sdk"
import { XMTP_KV_KEY } from "@obsidion/core/oxide"

import { composeWireNameHash } from "../core/services/wireDomain"
import {
  ESCALATION_MAX_RETRIES,
  isRegistrationEscalated,
  isTerminalRegistrationPhase,
} from "../core/services/registration"
import type { PendingRegistrationRecord } from "../core/services/registration"
import type {
  AccountServiceClient,
  NameClaimResponse,
  SponsorResponse,
  UserOpJson,
  UserOpReceipt,
} from "./accountServiceClient"
import {
  AccountServiceError,
  adoptSponsorship,
  isClaimAttemptsExhausted,
  isDuplicateSubmission,
  packedToJson,
} from "./accountServiceClient"
import { deriveBootstrapKey, deriveStealthKey, type FieldLike } from "./oxideAccountKeys"
import type {
  OxideL1Reader,
  OxideRegistrationEnv,
  OxideRegistrationStage,
  OxideResumeDeps,
  OxideResumeOutcome,
  OxideSignDeps,
  PendingRegistrationStoreLike,
  ResumeOptions,
} from "./oxideRegistration"
import { logger } from "src/utils/logger"

/** The account-service routes this rail drives (the attest key is registered separately). */
export type LegacyAccountServiceRoutes = Pick<
  AccountServiceClient,
  "signDomain" | "sponsor" | "bundle" | "receipt"
>

export interface OxideLegacyRegistrationDeps {
  /** Bare tag ("alice"); the wire nameHash is composed from it + `env.ensDomain`. */
  tag: string
  /** Must carry `entryPoint` — this rail's ops are EntryPoint-bound. */
  env: OxideRegistrationEnv
  /** Wallet master secret — derives the deterministic bootstrap + stealth keys. */
  masterSecret: FieldLike
  /** The user's Aztec L2 account address, recorded as `User.l2Address`. */
  l2Address: Hex
  accountService: LegacyAccountServiceRoutes
  /** Registers/returns this device's account-service attestation keyId (gates every route). */
  attest: { ensureRegisteredKey(): Promise<string> }
  /**
   * The device passkey's P-256 public key. When present, it is installed as the account's
   * first r1 key in the same sponsored batch (popup-free — the stored key, no ceremony).
   * When absent, onboarding claims the name k1-only and control stays with the bootstrap key.
   */
  r1Key?: R1PublicKeyArg
  l1: OxideL1Reader
  /** Optional: persist the stealth scalar. SP-B can also re-derive it from the wallet secret,
   *  so an unset persister is a supported (re-derivable) configuration, not a gap. */
  persistStealthScalar?: (scalar: bigint) => Promise<void>
  /** Fired as each network phase begins (progress/timing UIs). */
  onStage?: (stage: OxideRegistrationStage) => void
}

export interface OxideOptimisticSessionDeps extends OxideLegacyRegistrationDeps {
  pendingStore: PendingRegistrationStoreLike
  /** Maps an on-chain nameHash to a locally-known plaintext tag (adoption gate). */
  resolveLocalTag?: (nameHash: Hex) => Promise<string | null>
  /** ms clock, injectable for tests. */
  now?: () => number
}

/**
 * `claim` is the NameClaim this session obtained, handed to the caller in memory and persisted
 * nowhere. Absent on the already-registered short-circuit, which mints nothing.
 *
 * `submitted` is only ever reported with server custody proven (an accepted POST or a typed
 * duplicate). `pending_ambiguous` and `needs_credentials` are resumable — the record and its
 * bookmarks survive, and the resume tick carries the registration; foreground UI must render
 * them as in-progress, never as failure.
 */
export type OxideLegacySessionResult =
  | { status: "registered"; name: string; oxideAccount: Address; claim?: NameClaimResponse }
  | { status: "submitted"; name: string; oxideAccount: Address; claim: NameClaimResponse }
  | { status: "pending_ambiguous"; name: string; oxideAccount: Address; claim: NameClaimResponse }
  | { status: "needs_credentials"; name: string; oxideAccount: Address; claim: NameClaimResponse }
  | { status: "taken" }
  /** The account already holds a different name on-chain — the chain wins. `name` is set only
   *  when a local source maps that nameHash to a tag AND the Registry l2Address matches;
   *  otherwise the caller routes to the existing enter/recovery flow, never a guessed identity. */
  | { status: "already_registered"; name: string | null; nameHash: Hex; oxideAccount: Address }

const eqAddr = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

// Bundling is async: /bundler/bundle returns a userOpHash and the client polls /bundler/receipt
// until the op lands (the timeout covers L1 congestion).
const RECEIPT_TIMEOUT_MS = 180_000

// The onboarding batch always carries a setData publishing the 86-byte XMTP binding (cold
// SSTOREs + a DataChanged LOG) on top of userSignup [+ addAuthKey]. All batch calls draw from
// this ONE limit. The sponsor re-estimates and overwrites it; the self-mode dev paymaster echoes
// it, so it must still cover the real 3-call batch.
const ONBOARDING_CALL_GAS_LIMIT = 500_000n

// The submit window: how long a POSTed-but-unreceipted hash is polled before re-signing.
export const SUBMIT_WINDOW_MS = RECEIPT_TIMEOUT_MS
// After a successful receipt, how long registry lag is tolerated before the record escalates.
export const CONFIRMING_WINDOW_MS = 10 * 60_000
// Client-side backoffs; the server's Retry-After (when present) takes precedence via retryDelayMs.
const RESUME_TRANSIENT_RETRY_MS = 30_000
const RESUME_RECEIPT_POLL_MS = 5_000
const RESUME_CONFIRM_POLL_MS = 5_000

const ZERO_HASH_RE = /^0x0+$/

/** This rail's ops are built against the EntryPoint; an env without one cannot drive it. */
function requireEntryPoint(env: OxideRegistrationEnv): Address {
  if (!env.entryPoint) {
    throw new Error("oxide env lacks entryPoint — the 4337 onboarding rail requires it")
  }
  return env.entryPoint
}

/** Back off for at least the server's Retry-After (429/503) but never below our own floor. */
function retryDelayMs(err: unknown, floorMs: number): number {
  return err instanceof AccountServiceError && err.retryAfterSec !== undefined
    ? Math.max(floorMs, err.retryAfterSec * 1000)
    : floorMs
}

/**
 * The signup op build shared by the session and the re-sign cycle. A fixture pin holds its
 * sponsor and bundle payloads against drift.
 */
async function buildSignupUserOp(p: {
  env: OxideRegistrationEnv
  entryPoint: Address
  l1: OxideL1Reader
  masterSecret: FieldLike
  l2Address: Hex
  oxideAccount: Address
  nameHash: Hex
  bootstrap: ReturnType<typeof deriveBootstrapKey>
  stealth: ReturnType<typeof deriveStealthKey>
  r1Key?: R1PublicKeyArg
  claim: NameClaimResponse
  /** Skips the nonce/code reads when the caller already fetched them concurrently. */
  prefetched?: { nonce: bigint; code: Hex | undefined }
}): Promise<PackedUserOperation> {
  const { env, l1 } = p
  const domainAuth: DomainAuthArg = {
    nonce: BigInt(p.claim.nonce),
    deadline: BigInt(p.claim.deadline),
    signature: p.claim.signature,
  }
  const user: UserArg = {
    nameHash: p.nameHash,
    l2Address: p.l2Address,
    rollupVersion: env.rollupVersion,
    publicKey: p.stealth.publicKey,
    resolver: env.resolver,
  }
  const xmtpBinding = buildXmtpBinding({
    xmtpMaterial: deriveXmtpSigner(p.masterSecret.toString() as Hex),
    account: p.oxideAccount,
    chainId: env.l1ChainId,
  })
  const calls = [{ target: env.registry, value: 0n, data: encodeUserSignup(user, domainAuth) }]
  if (p.r1Key) {
    calls.push({ target: p.oxideAccount, value: 0n, data: encodeAddAuthKey(p.r1Key, "0x") })
  }
  calls.push({ target: p.oxideAccount, value: 0n, data: encodeSetData(XMTP_KV_KEY, xmtpBinding) })
  const callData = encodeExecuteBatch(calls)
  const [nonce, code] = p.prefetched
    ? [p.prefetched.nonce, p.prefetched.code]
    : await Promise.all([
        l1.getAccountNonce(p.entryPoint, p.oxideAccount),
        l1.getCode(p.oxideAccount),
      ])
  const deployed = code !== undefined && code !== "0x"
  return buildUserOp({
    sender: p.oxideAccount,
    nonce,
    callData,
    initCode: deployed
      ? undefined
      : encodeAccountInitCode(env.factory, p.bootstrap.address as Address),
    signature: DUMMY_K1_SIGNATURE,
    gas: { callGasLimit: ONBOARDING_CALL_GAS_LIMIT },
  })
}

/** Claim → build → sponsor → adopt → derive the local hash → sign. A sponsor 409 is
 *  disambiguated on-chain: our own account is registered, another claimant is taken, a
 *  still-unclaimed name re-throws as retryable. Claim errors propagate typed. */
async function claimSponsorSign(p: {
  env: OxideRegistrationEnv
  entryPoint: Address
  l1: OxideL1Reader
  accountService: LegacyAccountServiceRoutes
  keyId: string
  masterSecret: FieldLike
  l2Address: Hex
  oxideAccount: Address
  nameHash: Hex
  bootstrap: ReturnType<typeof deriveBootstrapKey>
  stealth: ReturnType<typeof deriveStealthKey>
  r1Key?: R1PublicKeyArg
  persistStealthScalar?: (scalar: bigint) => Promise<void>
  onStage?: (stage: OxideRegistrationStage) => void
}): Promise<
  | { kind: "signed"; signedOp: UserOpJson; userOpHash: Hex; claim: NameClaimResponse }
  | { kind: "registered" }
  | { kind: "taken" }
> {
  const { env, l1, accountService } = p
  p.onStage?.("claim")
  // Nonce + code don't depend on the claim — fetch them while the service signs. The stray catch
  // keeps a reads failure from surfacing as unhandled when signDomain throws first; awaiting the
  // original promise below still rejects.
  const readsPromise = Promise.all([
    l1.getAccountNonce(p.entryPoint, p.oxideAccount),
    l1.getCode(p.oxideAccount),
  ])
  readsPromise.catch(() => {})
  const tClaim = Date.now()
  const claim = await accountService.signDomain({
    keyId: p.keyId,
    nameHash: p.nameHash,
    userAddress: p.oxideAccount,
  })
  logger.info("[oxideRegistration] NameClaim signed", `${Date.now() - tClaim}ms`)
  const [nonce, code] = await readsPromise
  const userOp = await buildSignupUserOp({ ...p, claim, prefetched: { nonce, code } })
  await p.persistStealthScalar?.(p.stealth.scalar)

  p.onStage?.("sponsor")
  let sponsored: SponsorResponse
  const tSponsor = Date.now()
  try {
    sponsored = await accountService.sponsor({ keyId: p.keyId, userOp: packedToJson(userOp) })
  } catch (err) {
    if (err instanceof AccountServiceError && err.status === 409) {
      const claimant = await l1.readUserAddress(env.registry, p.nameHash)
      if (eqAddr(claimant, p.oxideAccount)) return { kind: "registered" }
      if (claimant !== zeroAddress) return { kind: "taken" }
    }
    throw err
  }
  logger.info("[oxideRegistration] sponsored", `${Date.now() - tSponsor}ms`)

  const finalOp = adoptSponsorship(userOp, sponsored)
  const userOpHash = await l1.getUserOpHash(p.entryPoint, finalOp)
  const signedOp: UserOpJson = {
    ...packedToJson(finalOp),
    signature: await signK1UserOpHash(p.bootstrap, userOpHash),
  }
  logger.info("[oxideRegistration] op signed:", userOpHash)
  return { kind: "signed", signedOp, userOpHash, claim }
}

type BundleOutcome =
  | { kind: "accepted" }
  | { kind: "duplicate" }
  | { kind: "definite"; err: AccountServiceError }
  | { kind: "no_custody_credentials"; err: AccountServiceError }
  | { kind: "no_custody_limited"; err: AccountServiceError }
  | { kind: "ambiguous" }

/**
 * The five-way bundle outcome (R8). 401/403 and the pre-handler limiter 429 fire before the
 * server touches the bundler, so they are known no-custody — the dead attempt is cleared by the
 * caller and a re-sign may run immediately. An accepted response whose hash differs from the
 * locally-derived one (wrong env, EntryPoint skew) is never promoted — it degrades to ambiguous
 * and the durable attempt stays the poll target.
 */
async function postBundle(
  routes: Pick<AccountServiceClient, "bundle">,
  keyId: string,
  signedOp: UserOpJson,
  localHash: Hex,
): Promise<BundleOutcome> {
  try {
    const { userOpHash } = await routes.bundle({ keyId, userOp: signedOp, userOpHash: localHash })
    if (userOpHash.toLowerCase() !== localHash.toLowerCase()) return { kind: "ambiguous" }
    return { kind: "accepted" }
  } catch (err) {
    if (isDuplicateSubmission(err)) return { kind: "duplicate" }
    if (err instanceof AccountServiceError) {
      if (err.status === 400) return { kind: "definite", err }
      if (err.status === 401 || err.status === 403) return { kind: "no_custody_credentials", err }
      if (err.status === 429) return { kind: "no_custody_limited", err }
    }
    return { kind: "ambiguous" }
  }
}

/**
 * The one-shot optimistic session: precheck → persist the `claiming` record (a strict write — a
 * failed persist aborts with nothing spent) → attest → claim → build → sponsor → sign → stamp the
 * attempt bookmark (strict, pre-POST) → POST the bundle in the foreground → the five-way outcome,
 * surfaced as the typed result. Runs behind `oxideRegistration.ts`'s serialization tail.
 */
export async function legacySessionBody(
  deps: OxideOptimisticSessionDeps,
): Promise<OxideLegacySessionResult> {
  const { env, l1, accountService, pendingStore } = deps
  const entryPoint = requireEntryPoint(env)
  const now = deps.now ?? Date.now
  const name = `${deps.tag}.${env.ensDomain}`
  const t0 = Date.now()

  const bootstrap = deriveBootstrapKey(deps.masterSecret)
  const stealth = deriveStealthKey(deps.masterSecret)
  const nameHash = composeWireNameHash(deps.tag, env.ensDomain)
  // The name precheck keys on the hash alone — no need to wait for the address prediction.
  const [oxideAccount, existing] = await Promise.all([
    l1.predictAccountAddress(env.factory, bootstrap.address as Address),
    l1.readUserAddress(env.registry, nameHash),
  ])
  logger.info("[oxideRegistration] session start:", name, "as", oxideAccount)

  if (eqAddr(existing, oxideAccount)) {
    await pendingStore.close(oxideAccount, "confirmed").catch(() => {})
    logger.info("[oxideRegistration] already registered on-chain", `(${Date.now() - t0}ms)`)
    return { status: "registered", name, oxideAccount }
  }
  if (existing !== zeroAddress) {
    logger.info("[oxideRegistration] name taken by", existing, `(${Date.now() - t0}ms)`)
    return { status: "taken" }
  }

  // The account may already hold a DIFFERENT name (an earlier claim that landed after a crash) —
  // the chain wins over whatever tag the user just typed.
  const user = await l1.getUser(env.registry, oxideAccount)
  if (!ZERO_HASH_RE.test(user.nameHash) && user.nameHash.toLowerCase() !== nameHash.toLowerCase()) {
    const localTag = (await deps.resolveLocalTag?.(user.nameHash)) ?? null
    const adoptable = localTag !== null && eqAddr(user.l2Address, deps.l2Address)
    return {
      status: "already_registered",
      name: adoptable ? `${localTag}.${env.ensDomain}` : null,
      nameHash: user.nameHash,
      oxideAccount,
    }
  }

  // Durable checkpoint BEFORE the first backend call: a crash anywhere in attest / claim /
  // sponsor / sign leaves a `claiming` record the resume tick re-drives through its re-sign
  // branch — nothing between here and confirmation depends on the foreground surviving. A failed
  // strict write propagates (retriable) with nothing spent. A live record for the SAME name is
  // left untouched so its custody bookmarks survive a re-entry (the rebuild reproduces the same
  // op in-window and the bundle's typed duplicate re-proves custody); any other prior record —
  // terminal, or a different name after a lost race — is overwritten wholesale, since the
  // account keys the record.
  const prior = pendingStore.get(oxideAccount)
  const reentry =
    prior !== null &&
    !isTerminalRegistrationPhase(prior.phase) &&
    prior.nameHash.toLowerCase() === nameHash.toLowerCase()
  if (!reentry) {
    const base: Omit<PendingRegistrationRecord, "account"> = {
      tag: deps.tag,
      nameHash,
      l2Address: deps.l2Address,
      r1Key: deps.r1Key ? { qx: deps.r1Key.qx, qy: deps.r1Key.qy } : undefined,
      l1ChainId: env.l1ChainId,
      phase: "claiming",
      retries: 0,
      startTime: now(),
    }
    await pendingStore.upsert(
      oxideAccount,
      {
        ...base,
        attempt: undefined,
        userOpHash: undefined,
        receiptConfirmedAt: undefined,
        receiptFailedHash: undefined,
        submittedAt: undefined,
        nextAttemptAt: undefined,
        endTime: undefined,
      },
      base,
    )
  }

  const keyId = await deps.attest.ensureRegisteredKey()
  const result = await claimSponsorSign({
    env,
    entryPoint,
    l1,
    accountService,
    keyId,
    masterSecret: deps.masterSecret,
    l2Address: deps.l2Address,
    oxideAccount,
    nameHash,
    bootstrap,
    stealth,
    r1Key: deps.r1Key,
    persistStealthScalar: deps.persistStealthScalar,
    onStage: deps.onStage,
  })
  if (result.kind === "registered") {
    await pendingStore.close(oxideAccount, "confirmed").catch(() => {})
    return { status: "registered", name, oxideAccount }
  }
  if (result.kind === "taken") {
    // Foreground-visible loss: the caller renders it (and may retry another tag in the same
    // loop), so drop the claiming record rather than leaving a failed close to double-report.
    await pendingStore.remove(oxideAccount).catch(() => {})
    return { status: "taken" }
  }

  // Strict pre-POST stamp: no POST ever happens without a durable pollable bookmark; a failed
  // persist propagates (retriable) before the POST.
  const attempt = { userOpHash: result.userOpHash, attemptedAt: now() }
  await pendingStore.upsert(oxideAccount, { attempt, phase: "submitted" })
  logger.info("[oxideRegistration] attempt stamped; posting bundle")

  deps.onStage?.("bundle")
  const tBundle = Date.now()
  const outcome = await postBundle(accountService, keyId, result.signedOp, result.userOpHash)
  logger.info(
    "[oxideRegistration] bundle",
    outcome.kind,
    result.userOpHash,
    `${Date.now() - tBundle}ms; session total ${Date.now() - t0}ms`,
  )
  switch (outcome.kind) {
    case "accepted":
    case "duplicate": {
      // Custody observed. A failed promotion write is resumable, not fatal — the durable
      // attempt remains the poll target and a later tick promotes on receipt.
      await pendingStore
        .upsert(oxideAccount, {
          userOpHash: result.userOpHash,
          submittedAt: now(),
          attempt: undefined,
        })
        .catch(() => {})
      return { status: "submitted", name, oxideAccount, claim: result.claim }
    }
    case "definite":
      await pendingStore.remove(oxideAccount).catch(() => {})
      throw outcome.err
    case "no_custody_credentials":
      await pendingStore
        .upsert(oxideAccount, {
          attempt: undefined,
          nextAttemptAt: now() + retryDelayMs(outcome.err, RESUME_TRANSIENT_RETRY_MS),
        })
        .catch(() => {})
      return { status: "needs_credentials", name, oxideAccount, claim: result.claim }
    case "no_custody_limited":
      await pendingStore
        .upsert(oxideAccount, {
          attempt: undefined,
          nextAttemptAt: now() + retryDelayMs(outcome.err, RESUME_TRANSIENT_RETRY_MS),
        })
        .catch(() => {})
      return { status: "pending_ambiguous", name, oxideAccount, claim: result.claim }
    case "ambiguous":
      await pendingStore
        .upsert(oxideAccount, { nextAttemptAt: now() + RESUME_RECEIPT_POLL_MS })
        .catch(() => {})
      return { status: "pending_ambiguous", name, oxideAccount, claim: result.claim }
  }
}

/**
 * One 4337-rail resume tick. Every tick that reaches a live record either closes it or stamps a
 * backoff — including one that dies on an unexpected throw (an RPC blip in the detection reads,
 * an attest failure). Without this the caller's poll interval becomes the only throttle, and a
 * transient failure turns into a hot retry loop against the same failing dependency. Runs behind
 * `oxideRegistration.ts`'s serialization tail.
 */
export async function legacyResumeTick(
  deps: OxideResumeDeps,
  opts: ResumeOptions,
): Promise<OxideResumeOutcome> {
  const now = deps.now ?? Date.now
  const record = deps.pendingStore.current()
  if (!record) return "idle"
  const t0 = Date.now()
  try {
    const outcome = await legacyResumeTickBody(deps, opts, record)
    logger.info(
      "[oxideRegistration] resume tick:",
      outcome,
      "for",
      record.account,
      `phase=${record.phase} ${Date.now() - t0}ms`,
    )
    return outcome
  } catch (err) {
    logger.warn("[oxideRegistration] resume tick failed:", err)
    await deps.pendingStore
      .upsert(record.account, { nextAttemptAt: now() + RESUME_TRANSIENT_RETRY_MS })
      .catch(() => {})
    return "pending"
  }
}

async function legacyResumeTickBody(
  deps: OxideResumeDeps,
  opts: ResumeOptions,
  record: PendingRegistrationRecord,
): Promise<OxideResumeOutcome> {
  const { env, pendingStore, readClient } = deps
  // This rail's deps carry the full reader (BASE web wallet wires `createOxideL1Reader`).
  const l1 = deps.l1 as OxideL1Reader
  const now = deps.now ?? Date.now
  // `deps` were snapshotted for a specific record before this tick queued behind the tail. If a
  // different registration became current meanwhile, skip — its own tick drives it.
  if (
    opts.expectedRecord &&
    (record.account.toLowerCase() !== opts.expectedRecord.account.toLowerCase() ||
      record.nameHash.toLowerCase() !== opts.expectedRecord.nameHash.toLowerCase())
  ) {
    return "pending"
  }
  // A record from another chain must not be driven by this environment.
  if (record.l1ChainId !== env.l1ChainId) return "pending"

  const escalated = isRegistrationEscalated(record, now())
  if (!opts.force && record.nextAttemptAt !== undefined && now() < record.nextAttemptAt) {
    return "pending"
  }

  const account = record.account as Address
  const nameHash = record.nameHash as Hex
  const backoff = async (ms: number): Promise<OxideResumeOutcome> => {
    await pendingStore.upsert(account, { nextAttemptAt: now() + ms }).catch(() => {})
    return "pending"
  }

  // ── Detection half: read-only client + public RPC, no secrets, no credential. ──

  const owner = await l1.readUserAddress(env.registry, nameHash)
  if (eqAddr(owner, account)) {
    // Name is ours. With a pinned r1 key, confirmation additionally requires that exact key
    // installed — non-empty is not enough; a persistent mismatch stays pending and reaches
    // escalation rather than silently confirming.
    if (record.r1Key) {
      const keys = await l1.getAuthKeys(account)
      const match = keys.some(
        (k) =>
          k.key.qx.toLowerCase() === record.r1Key!.qx.toLowerCase() &&
          k.key.qy.toLowerCase() === record.r1Key!.qy.toLowerCase(),
      )
      if (!match) return backoff(RESUME_TRANSIENT_RETRY_MS)
    }
    await pendingStore.close(account, "confirmed")
    return "confirmed"
  }
  if (owner !== zeroAddress) {
    await pendingStore.close(account, "failed_taken")
    return "taken"
  }

  // Reverse lookup: the account may hold a DIFFERENT name — the chain wins. Adopt only when a
  // local source maps the hash to a tag AND the Registry l2Address matches the record's;
  // otherwise close and route to enter/recovery — never a guessed identity.
  const user = await l1.getUser(env.registry, account)
  if (!ZERO_HASH_RE.test(user.nameHash) && user.nameHash.toLowerCase() !== nameHash.toLowerCase()) {
    const localTag = (await deps.resolveLocalTag?.(user.nameHash)) ?? null
    if (localTag !== null && eqAddr(user.l2Address, record.l2Address)) {
      await pendingStore.upsert(account, { tag: localTag, nameHash: user.nameHash })
      await pendingStore.close(account, "confirmed")
      return "confirmed"
    }
    await pendingStore.upsert(account, { nameHash: user.nameHash })
    await pendingStore.close(account, "confirmed")
    return "needs_recovery"
  }

  // ── Confirming marker: a receipt was seen; only the registry read closes. Bounded. ──
  let forceResign = false
  if (record.receiptConfirmedAt !== undefined) {
    const confirmingElapsed = now() - record.receiptConfirmedAt > CONFIRMING_WINDOW_MS
    if (!confirmingElapsed) return backoff(RESUME_CONFIRM_POLL_MS)
    if (!opts.force) {
      // A receipt that never reconciles with the registry (reorg, wrong env, provider
      // divergence) must not pin the record in a silent no-retry state: escalate visibly.
      if (!isRegistrationEscalated(record, now())) {
        await pendingStore
          .upsert(account, { retries: Math.max(record.retries, ESCALATION_MAX_RETRIES) })
          .catch(() => {})
      }
      return backoff(RESUME_CONFIRM_POLL_MS)
    }
    // Manual forced tick past the window: clear the marker and go straight to re-sign —
    // re-polling the same hash would only re-observe the same receipt and re-pin.
    await pendingStore.upsert(account, { receiptConfirmedAt: undefined })
    forceResign = true
  }

  // ── Receipt polling: the attempt is the active target while it exists; a hash whose
  //    receipt failed is skipped so the next tick reaches re-sign. ──
  if (!forceResign) {
    const candidate = record.attempt?.userOpHash ?? record.userOpHash
    const pollable =
      candidate !== undefined &&
      (record.receiptFailedHash === undefined ||
        candidate.toLowerCase() !== record.receiptFailedHash.toLowerCase())
    if (pollable) {
      // The receipt route is this rail's detection collaborator; without it the tick can only wait.
      if (!readClient) return backoff(RESUME_TRANSIENT_RETRY_MS)
      const anchor = record.attempt?.attemptedAt ?? record.submittedAt ?? record.startTime
      let receipt: UserOpReceipt | null
      try {
        receipt = (await readClient.receipt({ userOpHash: candidate })).receipt
      } catch {
        return backoff(RESUME_TRANSIENT_RETRY_MS)
      }
      if (receipt?.success) {
        await pendingStore.upsert(account, {
          userOpHash: candidate,
          submittedAt: record.submittedAt ?? anchor,
          attempt: undefined,
          receiptConfirmedAt: now(),
          receiptFailedHash: undefined,
        })
        return backoff(RESUME_CONFIRM_POLL_MS)
      }
      if (receipt && !receipt.success) {
        // The op mined but reverted: exclude this hash from polling (without blanking the
        // promoted hash) and clear a matching attempt — the NEXT tick finds no poll target
        // and re-signs if the direct reads still show unregistered.
        await pendingStore.upsert(account, {
          receiptFailedHash: candidate,
          attempt:
            record.attempt &&
            record.attempt.userOpHash.toLowerCase() === candidate.toLowerCase()
              ? undefined
              : record.attempt,
        })
        return backoff(RESUME_RECEIPT_POLL_MS)
      }
      // Receipt null: poll through the submit window before considering a re-sign.
      if (now() - anchor < SUBMIT_WINDOW_MS) return backoff(RESUME_RECEIPT_POLL_MS)
    }
  }

  // ── Re-sign branch. Escalated records re-sign only on a manual (forced) tick. ──
  if (escalated && !opts.force) return backoff(RESUME_TRANSIENT_RETRY_MS)

  let signDeps: OxideSignDeps | null = null
  try {
    signDeps = (await deps.getSignDeps?.(record)) ?? null
  } catch {
    signDeps = null
  }
  // Blocked (locked wallet, expired session, no provider wired): stay pending, zero budget.
  if (!signDeps) return backoff(RESUME_TRANSIENT_RETRY_MS)
  // Deposit-rail-shaped sign deps cannot drive a 4337 re-sign.
  if (!signDeps.attest) return backoff(RESUME_TRANSIENT_RETRY_MS)
  const accountService = signDeps.accountService as LegacyAccountServiceRoutes

  // Account-scoped: the unlocked secret must derive THIS record's account — the wrong account's
  // key must never sign a NameClaim (or burn budget) for it.
  const bootstrap = deriveBootstrapKey(signDeps.masterSecret)
  const predicted = await l1.predictAccountAddress(env.factory, bootstrap.address as Address)
  if (!eqAddr(predicted, account)) return backoff(RESUME_TRANSIENT_RETRY_MS)

  const entryPoint = requireEntryPoint(env)
  const keyId = await signDeps.attest.ensureRegisteredKey()
  // Arm the cycle: sign-deps are in hand and signDomain is next. A strict-write failure aborts
  // before anything is spent.
  try {
    await pendingStore.upsert(account, { retries: record.retries + 1 })
  } catch {
    return backoff(RESUME_TRANSIENT_RETRY_MS)
  }

  let claim: NameClaimResponse
  try {
    claim = await accountService.signDomain({ keyId, nameHash, userAddress: account })
  } catch (err) {
    if (isClaimAttemptsExhausted(err)) {
      await pendingStore.close(account, "failed_terminal")
      return "failed"
    }
    return backoff(retryDelayMs(err, RESUME_TRANSIENT_RETRY_MS))
  }

  const stealth = deriveStealthKey(signDeps.masterSecret)
  let signed: { signedOp: UserOpJson; userOpHash: Hex }
  try {
    const userOp = await buildSignupUserOp({
      env,
      entryPoint,
      l1,
      masterSecret: signDeps.masterSecret,
      l2Address: record.l2Address,
      oxideAccount: account,
      nameHash,
      bootstrap,
      stealth,
      r1Key: record.r1Key ? { qx: record.r1Key.qx, qy: record.r1Key.qy } : undefined,
      claim,
    })
    await signDeps.persistStealthScalar?.(stealth.scalar)
    let sponsored: SponsorResponse
    try {
      sponsored = await accountService.sponsor({
        keyId,
        userOp: packedToJson(userOp),
      })
    } catch (err) {
      if (err instanceof AccountServiceError && err.status === 409) {
        const claimant = await l1.readUserAddress(env.registry, nameHash)
        if (eqAddr(claimant, account)) return backoff(0)
        if (claimant !== zeroAddress) {
          await pendingStore.close(account, "failed_taken")
          return "taken"
        }
      }
      throw err
    }
    const finalOp = adoptSponsorship(userOp, sponsored)
    const userOpHash = await l1.getUserOpHash(entryPoint, finalOp)
    signed = {
      signedOp: {
        ...packedToJson(finalOp),
        signature: await signK1UserOpHash(bootstrap, userOpHash),
      },
      userOpHash,
    }
  } catch (err) {
    return backoff(retryDelayMs(err, RESUME_TRANSIENT_RETRY_MS))
  }

  // Strict pre-POST stamp: the fresh attempt must be durable before the POST — a failed persist
  // aborts the cycle.
  try {
    await pendingStore.upsert(account, {
      attempt: { userOpHash: signed.userOpHash, attemptedAt: now() },
    })
  } catch {
    return backoff(RESUME_TRANSIENT_RETRY_MS)
  }

  const outcome = await postBundle(accountService, keyId, signed.signedOp, signed.userOpHash)
  switch (outcome.kind) {
    case "accepted":
    case "duplicate":
      await pendingStore
        .upsert(account, {
          userOpHash: signed.userOpHash,
          submittedAt: now(),
          attempt: undefined,
          receiptFailedHash: undefined,
          phase: "submitted",
        })
        .catch(() => {})
      return backoff(RESUME_RECEIPT_POLL_MS)
    case "definite":
      // Deterministic for this exact op — a rebuild reproduces it; it cannot self-heal.
      await pendingStore.close(account, "failed_terminal")
      return "failed"
    case "no_custody_credentials":
      await pendingStore.upsert(account, { attempt: undefined }).catch(() => {})
      return backoff(retryDelayMs(outcome.err, RESUME_TRANSIENT_RETRY_MS))
    case "no_custody_limited":
      await pendingStore.upsert(account, { attempt: undefined }).catch(() => {})
      return backoff(retryDelayMs(outcome.err, RESUME_TRANSIENT_RETRY_MS))
    case "ambiguous":
      return backoff(RESUME_RECEIPT_POLL_MS)
  }
}
