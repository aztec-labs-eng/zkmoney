/**
 * The a1 gasless-onboarding orchestration: create the per-user L1 OxideAccount and land
 * `Registry.userSignup` gaslessly in ONE transaction, sponsored by our account-service.
 * Account creation rides in the op's `initCode`, so the EntryPoint deploys the account and
 * executes the batch together. The account is bootstrapped by a secp256k1 key that signs
 * its own UserOps until the first r1 key is installed, so onboarding is one k1-signed
 * sponsored `[userSignup, addAuthKey, setData]` batch — no passkey ceremony, no popup —
 * that also publishes the account's XMTP binding (§ forward discovery) into its own KV
 * slot in the same op. When no r1 key is available yet, the batch is `[userSignup, setData]`
 * and control stays with the bootstrap key.
 *
 * Pure over injected collaborators (account-service client, L1 reader) so the full
 * request sequence is testable without HTTP/RPC/native passkeys. Deterministic key
 * material makes it resumable: a crash before the op mines re-derives the SAME account
 * and picks up where it left off.
 */

import { type Address, type Hex, concat, encodeFunctionData, zeroAddress } from "viem"
import {
  type AuthKeyEntry,
  type DomainAuthArg,
  type PackedUserOperation,
  type R1PublicKeyArg,
  type UserArg,
  OxideAccountFactoryAbi,
  buildUserOp,
  encodeAddAuthKey,
  encodeExecuteBatch,
  encodeSetData,
  encodeUserSignup,
  signK1UserOpHash,
} from "@oxide/l1-contracts"
import { buildXmtpBinding, deriveXmtpSigner } from "@obsidion/sdk"
import { XMTP_KV_KEY } from "@obsidion/core/oxide"

import { composeWireNameHash } from "../core/services/wireDomain"
import type {
  PendingRegistrationPhase,
  PendingRegistrationRecord,
} from "../core/services/registration/PendingRegistrationStore"
import type { AccountServiceClient, NameClaimResponse, UserOpJson } from "./accountServiceClient"
import { AccountServiceError } from "./accountServiceClient"
import { deriveBootstrapKey, deriveStealthKey, type FieldLike } from "./oxideAccountKeys"

/** The Registry `User` fields recovery consumes; nameHash zero means unregistered. */
export interface RegistryUser {
  nameHash: Hex
  l2Address: Hex
}

/** L1 reads the flow needs; the real impl wraps @oxide/l1-contracts + a viem PublicClient. */
export interface OxideL1Reader {
  predictAccountAddress(factory: Address, bootstrap: Address): Promise<Address>
  /**
   * Whether the account is already deployed. Decides the op's `initCode`: the EntryPoint rejects
   * any op carrying one for an address that already has code, and an account survives a signup
   * that reverted in execution — so every retry after that has to build without it.
   */
  accountHasCode(account: Address): Promise<boolean>
  getAccountNonce(entryPoint: Address, account: Address): Promise<bigint>
  readUserAddress(registry: Address, nameHash: Hex): Promise<Address>
  /** The `users[account]` record — reverse lookup for passkey-first recovery. */
  getUser(registry: Address, account: Address): Promise<RegistryUser>
  /** EntryPoint.getUserOpHash over a locally-built op — the value we independently re-derive and sign. */
  getUserOpHash(entryPoint: Address, op: PackedUserOperation): Promise<Hex>
  /** The account's installed r1 keys; used to confirm the addAuthKey landed. */
  getAuthKeys(account: Address): Promise<readonly AuthKeyEntry[]>
}

/** The account-service routes the flow drives (the attest key is registered separately). */
export type OxideAccountServiceRoutes = Pick<
  AccountServiceClient,
  "signDomain" | "sponsor" | "deploy" | "bundle"
>

/** The async session/resume additionally polls status. */
export type OxideAccountServiceAsyncRoutes = Pick<
  AccountServiceClient,
  "signDomain" | "sponsor" | "deploy" | "bundle" | "status"
>

/** Resolved a1 environment (from the OxideEnvTuple + the known dev resolver). */
export interface OxideRegistrationEnv {
  registry: Address
  factory: Address
  entryPoint: Address
  ensDomain: string
  resolver: Address
  rollupVersion: bigint
  l1ChainId: number
}

export interface OxideRegistrationDeps {
  /** Bare tag ("alice"); the wire nameHash is composed from it + `env.ensDomain`. */
  tag: string
  env: OxideRegistrationEnv
  /** Wallet master secret — derives the deterministic bootstrap + stealth keys. */
  masterSecret: FieldLike
  /** The user's Aztec L2 account address, recorded as `User.l2Address`. */
  l2Address: Hex
  accountService: OxideAccountServiceRoutes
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
  /** Delay between post-verify polls; defaults to real setTimeout, injectable for tests. */
  sleep?: (ms: number) => Promise<void>
}

export type OxideRegistrationResult =
  | {
      status: "registered"
      name: string
      oxideAccount: Address
      /**
       * The claim artifacts this run obtained, when it claimed (absent on the
       * idempotent already-registered paths). They feed ClaimFPC eligibility
       * (`subscribe_with_name_claim`); recovery without them reads L1 back.
       */
      claim?: NameClaimResponse
    }
  | { status: "taken" }

const eqAddr = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

// Post-verify polls the Registry read: the bundler waited for the receipt on ITS node, but the
// client reads on its own (possibly lagging) RPC, so tolerate cross-provider propagation.
const POST_VERIFY_MAX_RETRIES = 5
const POST_VERIFY_RETRY_DELAY_MS = 2000

// The onboarding batch now always carries a setData publishing the 86-byte XMTP binding (cold
// SSTOREs + a DataChanged LOG) on top of userSignup [+ addAuthKey], which shipped under the
// buildUserOp 300k callGasLimit default. All batch calls draw from that ONE limit, so raise it with
// headroom for the extra write — comfortably under the account-service 1M cap — or the BLOCKING
// onboarding op could OOG-revert. The account-service anvil e2e drives the real 3-call batch under
// this exact limit, so an under-provision fails the suite rather than only surfacing live.
const ONBOARDING_CALL_GAS_LIMIT = 500_000n

/**
 * The deterministic signup batch: [userSignup, addAuthKey?, setData]. Everything derives from the
 * wallet secret + env, so a resumed rebuild reproduces the same op (and thus the same sponsor
 * fingerprint) as long as the same r1Key presence and gasFees are used.
 */
function buildSignupUserOp(p: {
  env: OxideRegistrationEnv
  masterSecret: FieldLike
  l2Address: Hex
  oxideAccount: Address
  nameHash: Hex
  stealth: ReturnType<typeof deriveStealthKey>
  r1Key?: R1PublicKeyArg
  domainAuth: DomainAuthArg
  nonce: bigint
  gasFees?: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }
  /** Batches account creation into the op: factory ++ deploy(bootstrap). */
  initCode: Hex
}): PackedUserOperation {
  const user: UserArg = {
    nameHash: p.nameHash,
    l2Address: p.l2Address,
    rollupVersion: p.env.rollupVersion,
    stealthPublicKey: p.stealth.publicKey,
    resolver: p.env.resolver,
  }
  // Publish the account's XMTP binding in the SAME sponsored batch (auto-publish at onboarding).
  // The address is derived from the wallet master secret exactly as the app's XMTP client derives
  // it, and the signed envelope binds it to THIS account + chain so a reader can never be pointed
  // at a foreign inbox. Pure/offline: no XMTP client, no revert conditions.
  const xmtpBinding = buildXmtpBinding({
    xmtpMaterial: deriveXmtpSigner(p.masterSecret.toString() as Hex),
    account: p.oxideAccount,
    chainId: p.env.l1ChainId,
  })
  // The account signs with the bootstrap key at validation (r1 keys are still empty then), so the
  // r1 key is INSTALLED by this same op via a second addAuthKey call — one popup-free batch.
  const calls = [{ target: p.env.registry, value: 0n, data: encodeUserSignup(user, p.domainAuth) }]
  if (p.r1Key) calls.push({ target: p.oxideAccount, value: 0n, data: encodeAddAuthKey(p.r1Key, "0x") })
  calls.push({ target: p.oxideAccount, value: 0n, data: encodeSetData(XMTP_KV_KEY, xmtpBinding) })
  return buildUserOp({
    sender: p.oxideAccount,
    nonce: p.nonce,
    callData: encodeExecuteBatch(calls),
    initCode: p.initCode,
    gas: { callGasLimit: ONBOARDING_CALL_GAS_LIMIT, ...(p.gasFees ?? {}) },
  })
}

/**
 * The op's `initCode`: the EntryPoint creates the account from this as it executes, so onboarding
 * is ONE transaction and never has to order a deploy ahead of the signup. The service allowlist
 * accepts it only for the configured factory's `deploy(bootstrap)`.
 */
function signupInitCode(factory: Address, bootstrap: Address): Hex {
  return concat([
    factory,
    encodeFunctionData({ abi: OxideAccountFactoryAbi, functionName: "deploy", args: [bootstrap] }),
  ])
}

/** PackedUserOperation → the account-service JSON wire shape (bigints → decimal strings). */
export function packedToJson(op: PackedUserOperation): UserOpJson {
  return {
    sender: op.sender,
    nonce: op.nonce.toString(),
    initCode: op.initCode,
    callData: op.callData,
    accountGasLimits: op.accountGasLimits,
    preVerificationGas: op.preVerificationGas.toString(),
    gasFees: op.gasFees,
    paymasterAndData: op.paymasterAndData,
    signature: op.signature,
  }
}

export async function runOxideRegistration(deps: OxideRegistrationDeps): Promise<OxideRegistrationResult> {
  const { env, masterSecret, l1, accountService, r1Key } = deps
  const name = `${deps.tag}.${env.ensDomain}`

  const keyId = await deps.attest.ensureRegisteredKey()
  const bootstrap = deriveBootstrapKey(masterSecret)
  const stealth = deriveStealthKey(masterSecret)

  const oxideAccount = await l1.predictAccountAddress(env.factory, bootstrap.address as Address)
  const nameHash = composeWireNameHash(deps.tag, env.ensDomain)

  // Resume / contention pre-check before spending: our own prior registration is
  // idempotent-done; a different claimant means the name is taken.
  const existing = await l1.readUserAddress(env.registry, nameHash)
  if (eqAddr(existing, oxideAccount)) return { status: "registered", name, oxideAccount }
  if (existing !== zeroAddress) return { status: "taken" }

  // Account creation rides along in the op's initCode, so there is no deploy to order ahead of
  // the signup and no window where the account exists but the name was never claimed. It is
  // omitted once the account exists — a signup that reverted in execution leaves it behind, and
  // the EntryPoint rejects an op that asks to create an address that already has code.
  const initCode = (await l1.accountHasCode(oxideAccount))
    ? "0x"
    : signupInitCode(env.factory, bootstrap.address as Address)

  // Name claim → build the k1-signed batch → sponsor → adopt paymasterAndData → bundle.
  const claim = await accountService.signDomain({ keyId, nameHash, userAddress: oxideAccount })
  const domainAuth: DomainAuthArg = {
    nonce: BigInt(claim.nonce),
    deadline: BigInt(claim.deadline),
    signature: claim.signature,
  }

  const nonce = await l1.getAccountNonce(env.entryPoint, oxideAccount)
  const userOp = buildSignupUserOp({
    env,
    masterSecret,
    l2Address: deps.l2Address,
    oxideAccount,
    nameHash,
    stealth,
    r1Key,
    domainAuth,
    nonce,
    initCode,
  })

  // Persist the stealth scalar before the gas-burning bundle (SP-B recovers from it).
  await deps.persistStealthScalar?.(stealth.scalar)

  let sponsored
  try {
    sponsored = await accountService.sponsor({ keyId, userOp: packedToJson(userOp) })
  } catch (err) {
    // The sponsor ledger 409s for BOTH a genuinely-claimed name and transient contention (an
    // in-flight / superseded grant for the same name). Disambiguate on-chain: only a real
    // claimant is terminal — our own late-landed registration is "registered", a different
    // claimant is "taken", and a still-unclaimed name is transient contention that re-throws
    // (retryable) rather than a silently-permanent (mislabeled) "taken".
    if (err instanceof AccountServiceError && err.status === 409) {
      const claimant = await l1.readUserAddress(env.registry, nameHash)
      if (eqAddr(claimant, oxideAccount)) return { status: "registered", name, oxideAccount, claim }
      if (claimant !== zeroAddress) return { status: "taken" }
    }
    throw err
  }

  // Adopt ONLY the server's paymasterAndData into OUR locally-built op, then independently
  // re-derive the userOpHash and require it to equal the server's. Hashing the server-returned op
  // wholesale would be vacuous (it always hashes to its own hash); this instead proves the server
  // did not swap any field we didn't send. Only then do we sign — with the bootstrap k1 key.
  const localOp: PackedUserOperation = { ...userOp, paymasterAndData: sponsored.userOp.paymasterAndData }
  const localHash = await l1.getUserOpHash(env.entryPoint, localOp)
  if (localHash.toLowerCase() !== sponsored.userOpHash.toLowerCase()) {
    throw new Error("sponsor response altered the op: locally-derived userOpHash does not match the server's")
  }
  const signedOp: UserOpJson = {
    ...packedToJson(localOp),
    signature: await signK1UserOpHash(bootstrap, localHash),
  }
  await accountService.bundle({ keyId, userOp: signedOp, userOpHash: localHash })

  // Success bar: the Registry now resolves the name to our L1 account (and, when an r1 key was sent,
  // it landed atomically in the same op). Poll briefly so the client's own RPC lagging the block the
  // bundler already confirmed doesn't false-negative a registration that actually landed.
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  for (let attempt = 0; ; attempt++) {
    const owner = await l1.readUserAddress(env.registry, nameHash)
    if (eqAddr(owner, oxideAccount)) {
      if (r1Key && (await l1.getAuthKeys(oxideAccount)).length === 0) {
        throw new Error(`userSignup landed for ${name} but no r1 key was installed on ${oxideAccount}`)
      }
      return { status: "registered", name, oxideAccount, claim }
    }
    if (attempt >= POST_VERIFY_MAX_RETRIES) {
      throw new Error(`userSignup landed but Registry resolves ${name} to ${owner}, not ${oxideAccount}`)
    }
    await sleep(POST_VERIFY_RETRY_DELAY_MS)
  }
}

// ─── Async (optimistic) onboarding: one-shot signing session + resumable driver ───────────────

/** The slice of PendingRegistrationStore the flows drive (injected for testability). */
export interface PendingRegistrationStoreLike {
  current(): PendingRegistrationRecord | null
  upsert(
    account: string,
    patch: Partial<PendingRegistrationRecord>,
    fallback?: Omit<PendingRegistrationRecord, "account">,
  ): Promise<PendingRegistrationRecord>
  close(account: string, phase: PendingRegistrationPhase): Promise<PendingRegistrationRecord>
}

export interface OxideAsyncRegistrationDeps extends Omit<OxideRegistrationDeps, "accountService"> {
  accountService: OxideAccountServiceAsyncRoutes
  pendingStore: PendingRegistrationStoreLike
  /** ms clock, injectable for tests. */
  now?: () => number
}

/**
 * `claim` is the NameClaim this session obtained. It is carried out because the claim has a second
 * consumer beyond the L1 signup — ClaimFPC verifies it in-circuit to sponsor the L2 account setup —
 * and under the async flow that L2 step runs while the L1 op is still finalizing. Absent on the
 * already-registered short-circuit, which mints nothing.
 */
export type OxideSessionResult =
  | { status: "registered"; name: string; oxideAccount: Address; claim?: NameClaimResponse }
  | { status: "submitted"; name: string; oxideAccount: Address; claim: NameClaimResponse }
  | { status: "taken" }

export type OxideResumeOutcome = "idle" | "pending" | "confirmed" | "taken" | "failed"

// Resume backoffs. The server's Retry-After arrives as a header the client doesn't surface, so
// these client-side defaults implement the same intent per error class.
const RESUME_NOT_DEPLOYED_RETRY_MS = 15_000
const RESUME_TRANSIENT_RETRY_MS = 30_000
const RESUME_POLL_AFTER_BUNDLE_MS = 15_000
// After a bundle POST, poll (don't re-POST) until this elapses — long enough for several L1
// blocks so a slow-mining op mines rather than spawning duplicate handleOps txs, short enough
// that a genuinely dropped tx is re-submitted for liveness.
const BUNDLE_RESUBMIT_AFTER_MS = 90_000

/**
 * Local, advisory read of whether the grant has lapsed — `validUntil` is the binding bound (the
 * sponsor's cap keeps it under the domain deadline), but it is stamped in L1 block time while this
 * compares against the device clock. Skew in either direction is normal, so this only decides
 * whether to bother re-POSTing; the server's `grant_expired` refusal is what settles it.
 */
function grantExpired(record: PendingRegistrationRecord, nowSec: number): boolean {
  return record.validUntil !== undefined && nowSec > record.validUntil
}

/** Back off for at least the server's Retry-After (429/503) but never below our own floor. */
function retryDelayMs(err: AccountServiceError, floorMs: number): number {
  return err.retryAfterSec !== undefined ? Math.max(floorMs, err.retryAfterSec * 1000) : floorMs
}

/**
 * Claim → build (at the deterministic defaults) → sponsor → verify → sign. Shared by the
 * foreground session and the expiry re-sign. A sponsor 400 carrying required fee values triggers
 * exactly one rebuild (the floor handshake); a 409 is disambiguated on-chain like the sync flow.
 */
async function claimSponsorSign(
  deps: OxideAsyncRegistrationDeps,
  ctx: {
    keyId: string
    bootstrap: ReturnType<typeof deriveBootstrapKey>
    stealth: ReturnType<typeof deriveStealthKey>
    oxideAccount: Address
    nameHash: Hex
    useR1: boolean
  },
): Promise<
  | {
      kind: "signed"
      signedOp: UserOpJson
      userOpHash: Hex
      validUntil: number
      domainDeadline: number
      claim: NameClaimResponse
    }
  | { kind: "registered" }
  | { kind: "taken" }
> {
  const { env, accountService, l1 } = deps

  const claim = await accountService.signDomain({
    keyId: ctx.keyId,
    nameHash: ctx.nameHash,
    userAddress: ctx.oxideAccount,
  })
  const domainAuth: DomainAuthArg = {
    nonce: BigInt(claim.nonce),
    deadline: BigInt(claim.deadline),
    signature: claim.signature,
  }

  const nonce = await l1.getAccountNonce(env.entryPoint, ctx.oxideAccount)
  // Carry account creation ONLY while the account is absent. A signup that reverted in execution
  // leaves the account behind (the EntryPoint keeps a creation whose op then failed), and so does a
  // lost name race — after either, an op still asking to create it is rejected outright, so every
  // retry and every fresh-tag reclaim would bounce identically and never self-heal.
  const initCode = (await l1.accountHasCode(ctx.oxideAccount))
    ? "0x"
    : signupInitCode(env.factory, ctx.bootstrap.address as Address)
  const build = (fees?: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }) =>
    buildSignupUserOp({
      env,
      masterSecret: deps.masterSecret,
      l2Address: deps.l2Address,
      oxideAccount: ctx.oxideAccount,
      nameHash: ctx.nameHash,
      stealth: ctx.stealth,
      r1Key: ctx.useR1 ? deps.r1Key : undefined,
      initCode,
      domainAuth,
      nonce,
      gasFees: fees,
    })
  // Build at the vendored buildUserOp defaults (which equal the server's userOp floor defaults),
  // then converge to a raised floor only via the 400-rebuild below. This keeps the op — and thus
  // the sponsor fingerprint — DETERMINISTIC across a crash: a resume that lost its signed op
  // rebuilds the same fingerprint and replays the still-live grant, rather than minting a
  // divergent one that 409s against it. (A pre-fetched /bundler/info floor could differ between
  // the session and the resume and break that.)
  let userOp = build()

  await deps.persistStealthScalar?.(ctx.stealth.scalar)

  // A 409 for the same name is disambiguated on-chain (ours → registered, other → taken, still
  // unclaimed → rethrow as transient), applied to EVERY sponsor call including the raised-floor
  // rebuild — a name can be claimed in the gap between the two calls too.
  type SponsorAttempt =
    | { kind: "ok"; sponsored: Awaited<ReturnType<typeof accountService.sponsor>> }
    | { kind: "registered" }
    | { kind: "taken" }
    | { kind: "floor"; required: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } }
  const attempt = async (op: PackedUserOperation): Promise<SponsorAttempt> => {
    try {
      return { kind: "ok", sponsored: await accountService.sponsor({ keyId: ctx.keyId, userOp: packedToJson(op) }) }
    } catch (err) {
      if (err instanceof AccountServiceError && err.status === 400) {
        const body = err.body as { requiredMaxFeePerGas?: string; requiredMaxPriorityFeePerGas?: string }
        if (body?.requiredMaxFeePerGas && body?.requiredMaxPriorityFeePerGas) {
          return {
            kind: "floor",
            required: {
              maxFeePerGas: BigInt(body.requiredMaxFeePerGas),
              maxPriorityFeePerGas: BigInt(body.requiredMaxPriorityFeePerGas),
            },
          }
        }
        throw err
      }
      if (err instanceof AccountServiceError && err.status === 409) {
        const claimant = await l1.readUserAddress(env.registry, ctx.nameHash)
        if (eqAddr(claimant, ctx.oxideAccount)) return { kind: "registered" }
        if (claimant !== zeroAddress) return { kind: "taken" }
      }
      throw err
    }
  }

  let outcome = await attempt(userOp)
  if (outcome.kind === "floor") {
    // Raised floor: rebuild once at the required values, then the SAME disambiguation applies.
    userOp = build(outcome.required)
    outcome = await attempt(userOp)
    if (outcome.kind === "floor") throw new Error("sponsor rejected the fee floor twice — the advertised floor is unstable")
  }
  if (outcome.kind === "registered") return { kind: "registered" }
  if (outcome.kind === "taken") return { kind: "taken" }
  const sponsored = outcome.sponsored

  const localOp: PackedUserOperation = { ...userOp, paymasterAndData: sponsored.userOp.paymasterAndData }
  const localHash = await l1.getUserOpHash(env.entryPoint, localOp)
  if (localHash.toLowerCase() !== sponsored.userOpHash.toLowerCase()) {
    throw new Error("sponsor response altered the op: locally-derived userOpHash does not match the server's")
  }
  const signedOp: UserOpJson = {
    ...packedToJson(localOp),
    signature: await signK1UserOpHash(
      ctx.bootstrap as unknown as Parameters<typeof signK1UserOpHash>[0],
      localHash,
    ),
  }
  return {
    kind: "signed",
    signedOp,
    userOpHash: localHash,
    validUntil: Number(sponsored.validUntil),
    domainDeadline: Number(claim.deadline),
    claim,
  }
}

/**
 * The one-shot foreground session: claim → sponsor → sign → persist the pending record → hand the
 * op to the server. Returns `submitted` without ever waiting on a receipt — the server's driver
 * carries it to completion from there, and the resume driver only has to re-sign after an expiry
 * or surface the outcome.
 *
 * The hand-off is inside the session on purpose: a `submitted` reported before anything durable
 * holds the op is a claim about work that may exist nowhere.
 */
export async function startOxideRegistrationSession(
  deps: OxideAsyncRegistrationDeps,
): Promise<OxideSessionResult> {
  const { env, l1, accountService, pendingStore } = deps
  const now = deps.now ?? Date.now
  const name = `${deps.tag}.${env.ensDomain}`

  const keyId = await deps.attest.ensureRegisteredKey()
  const bootstrap = deriveBootstrapKey(deps.masterSecret)
  const stealth = deriveStealthKey(deps.masterSecret)
  const oxideAccount = await l1.predictAccountAddress(env.factory, bootstrap.address as Address)
  const nameHash = composeWireNameHash(deps.tag, env.ensDomain)

  const existing = await l1.readUserAddress(env.registry, nameHash)
  if (eqAddr(existing, oxideAccount)) {
    await pendingStore.close(oxideAccount, "confirmed").catch(() => {})
    return { status: "registered", name, oxideAccount }
  }
  if (existing !== zeroAddress) return { status: "taken" }

  // A full record, not a partial patch: the account keys the record, so a fresh claim after a
  // lost name race must overwrite the terminal record wholesale or it would stay closed and the
  // resume driver would never pick it up.
  await pendingStore.upsert(
    oxideAccount,
    {
      tag: deps.tag,
      name,
      nameHash,
      l2Address: deps.l2Address,
      r1KeyUsed: !!deps.r1Key,
      phase: "submitted",
      signedOp: undefined,
      userOpHash: undefined,
      bundleSubmittedAt: undefined,
      validUntil: undefined,
      domainDeadline: undefined,
      consecutiveExpiries: 0,
      nextAttemptAt: undefined,
      startTime: now(),
      endTime: undefined,
    },
    {
      tag: deps.tag,
      name,
      nameHash,
      l2Address: deps.l2Address,
      r1KeyUsed: !!deps.r1Key,
      phase: "submitted",
      consecutiveExpiries: 0,
      startTime: now(),
    },
  )

  const result = await claimSponsorSign(deps, {
    keyId,
    bootstrap,
    stealth,
    oxideAccount,
    nameHash,
    useR1: !!deps.r1Key,
  })
  if (result.kind === "registered") {
    await pendingStore.close(oxideAccount, "confirmed")
    return { status: "registered", name, oxideAccount }
  }
  if (result.kind === "taken") {
    await pendingStore.close(oxideAccount, "failed_taken")
    return { status: "taken" }
  }

  await pendingStore.upsert(oxideAccount, {
    signedOp: result.signedOp as unknown as Record<string, string>,
    userOpHash: result.userOpHash,
    validUntil: result.validUntil,
    domainDeadline: result.domainDeadline,
  })

  // Hand the signed op to the server BEFORE reporting success. The server journals it durably and
  // its driver carries it to completion without this device, so the registration survives a phone
  // that never writes its record to disk (the persistence layer reports success on a failed write)
  // or is killed the moment this returns. Reporting `submitted` off the local record alone would
  // claim work that, in either case, nothing anywhere is holding.
  await accountService.bundle({
    keyId,
    userOp: result.signedOp,
    userOpHash: result.userOpHash,
    wait: false,
  })
  // Stamped only after the server accepted it, so the resume driver polls rather than re-POSTing.
  await pendingStore.upsert(oxideAccount, { bundleSubmittedAt: now() })
  return { status: "submitted", name, oxideAccount, claim: result.claim }
}

/**
 * One resume tick, driven on app-open / foreground / poll. Status-first (the mutating routes are
 * rate-limited; the status GET is not), then: re-POST the persisted signed op, silently re-sign
 * after a genuine grant expiry, and close the record on confirmation or terminal failure.
 *
 * Serialized process-wide: the background poller and a user-forced "Retry now" both land here, and
 * two ticks running concurrently would read the same pre-stamp record and double-submit the bundle.
 * Each call runs after the prior settles, so it sees the prior's stamps.
 */
let resumeTail: Promise<unknown> = Promise.resolve()

/** Options carry the record identity `deps` were built for so a queued tick can't apply them to a
 *  different registration that became current while it waited its turn. */
export interface ResumeOptions {
  force?: boolean
  expectedRecord?: { account: string; nameHash: string }
}

export function resumeOxideRegistration(
  deps: OxideAsyncRegistrationDeps,
  opts: ResumeOptions = {},
): Promise<OxideResumeOutcome> {
  const run = resumeTail.then(
    () => resumeTick(deps, opts),
    () => resumeTick(deps, opts),
  )
  // Keep the chain alive across a rejected tick so serialization survives a thrown resume.
  resumeTail = run.catch(() => undefined)
  return run
}

async function resumeTick(deps: OxideAsyncRegistrationDeps, opts: ResumeOptions): Promise<OxideResumeOutcome> {
  const { env, l1, accountService, pendingStore } = deps
  const now = deps.now ?? Date.now
  const record = pendingStore.current()
  if (!record) return "idle"
  // `deps` (masterSecret / l2Address / tag) were snapshotted for a specific record before this tick
  // queued behind resumeTail. If a different registration became current meanwhile (e.g. a reclaim
  // after a lost name), skip — its own tick drives it with matching deps. Never apply stale deps.
  if (
    opts.expectedRecord &&
    (record.account.toLowerCase() !== opts.expectedRecord.account.toLowerCase() ||
      record.nameHash.toLowerCase() !== opts.expectedRecord.nameHash.toLowerCase())
  ) {
    return "pending"
  }
  // A user-initiated retry (opts.force) skips the backoff gate; the background poller honors it.
  if (!opts.force && record.nextAttemptAt !== undefined && now() < record.nextAttemptAt) return "pending"

  const account = record.account as Address
  const nameHash = record.nameHash as Hex
  const backoff = async (ms: number): Promise<OxideResumeOutcome> => {
    await pendingStore.upsert(account, { nextAttemptAt: now() + ms })
    return "pending"
  }

  let status
  try {
    status = await accountService.status({ account, nameHash })
  } catch {
    return backoff(RESUME_TRANSIENT_RETRY_MS)
  }
  if (status.registered) {
    await pendingStore.close(account, "confirmed")
    return "confirmed"
  }
  const owner = await l1.readUserAddress(env.registry, nameHash)
  if (owner !== zeroAddress && !eqAddr(owner, account)) {
    await pendingStore.close(account, "failed_taken")
    return "taken"
  }

  const nowSec = Math.floor(now() / 1000)
  const keyId = await deps.attest.ensureRegisteredKey()

  // A live signed op is re-POSTed verbatim; anything else (grant expired, or a record left with
  // no signed op by a crash between the initial and post-sign upserts) needs a fresh sign.
  const hasLiveGrant = !!record.signedOp && !!record.userOpHash && !grantExpired(record, nowSec)

  if (hasLiveGrant) {
    // The op is already submitted and recently enough that it should still be mining — poll,
    // don't re-POST (a duplicate handleOps lands a second tx that AA25-reverts once one mines).
    if (record.bundleSubmittedAt !== undefined && now() - record.bundleSubmittedAt < BUNDLE_RESUBMIT_AFTER_MS) {
      return backoff(RESUME_POLL_AFTER_BUNDLE_MS)
    }
    try {
      // POST the persisted op VERBATIM — a rebuild would change the sponsor fingerprint and 409
      // against our own grant. Stamped so subsequent ticks poll rather than re-POST.
      await accountService.bundle({
        keyId,
        userOp: record.signedOp as unknown as UserOpJson,
        userOpHash: record.userOpHash as Hex,
        wait: false,
      })
      await pendingStore.upsert(account, { bundleSubmittedAt: now() })
      return backoff(RESUME_POLL_AFTER_BUNDLE_MS)
    } catch (err) {
      if (err instanceof AccountServiceError) {
        const reason = (err.body as { reason?: string } | undefined)?.reason
        if (err.status === 503 && reason === "not_deployed") {
          return backoff(retryDelayMs(err, RESUME_NOT_DEPLOYED_RETRY_MS))
        }
        if (err.status === 503 || err.status === 429) {
          return backoff(retryDelayMs(err, RESUME_TRANSIENT_RETRY_MS))
        }
        if (err.status === 409 || err.status === 502) {
          // First: did our own op already land? A 502 fires when it mines between the cached
          // status read and this re-POST.
          const claimant = await l1.readUserAddress(env.registry, nameHash)
          if (eqAddr(claimant, account)) {
            await pendingStore.close(account, "confirmed")
            return "confirmed"
          }
          if (claimant !== zeroAddress) {
            await pendingStore.close(account, "failed_taken")
            return "taken"
          }
          // The server decides expiry in block time; this client's clock may disagree in either
          // direction, so its own grantExpired() check cannot be trusted to notice. Drop the dead
          // op on the server's say-so — otherwise the next tick still believes the grant is live
          // and re-POSTs the same lapsed op until the device clock happens to catch up.
          const serverSaysExpired = reason === "grant_expired"
          // A success:false 502 means the op MINED but reverted in execution (OOG / deadline) —
          // its nonce is consumed, so re-POSTing it can only AA25-revert. Drop the dead op and
          // count the failed cycle; the next tick re-signs and the server's consumed-nonce
          // reissue accepts a fresh grant at the next nonce.
          const minedButReverted = (err.body as { success?: boolean } | undefined)?.success === false
          if (minedButReverted || serverSaysExpired) {
            await pendingStore.upsert(account, {
              signedOp: undefined,
              userOpHash: undefined,
              bundleSubmittedAt: undefined,
              consecutiveExpiries: record.consecutiveExpiries + 1,
            })
            return backoff(0)
          }
          // Otherwise a transient relay failure (cross-replica nonce race, RPC blip): retry the
          // SAME op; a genuinely-stuck op self-heals via re-sign once the local grant expires.
          return backoff(RESUME_TRANSIENT_RETRY_MS)
        }
        // A 400 (allowlist/zod reject) is deterministic for this exact op — a rebuild reproduces
        // it, so it cannot self-heal. Close terminally rather than loop.
        if (err.status === 400) {
          await pendingStore.close(account, "failed_terminal")
          return "failed"
        }
      }
      return backoff(RESUME_TRANSIENT_RETRY_MS)
    }
  }

  // Needs a (re-)sign. Count an expiry only when a previously-signed grant is what lapsed — a
  // crash-left record with no signed op never had a grant, and clearing signedOp below keeps a
  // failed re-sign from re-counting the same expiry on the next tick.
  const countsAsExpiry = !!record.signedOp && !!record.userOpHash
  await pendingStore.upsert(account, {
    consecutiveExpiries: record.consecutiveExpiries + (countsAsExpiry ? 1 : 0),
    signedOp: undefined,
    userOpHash: undefined,
  })
  const bootstrap = deriveBootstrapKey(deps.masterSecret)
  const stealth = deriveStealthKey(deps.masterSecret)
  const result = await claimSponsorSign(deps, {
    keyId,
    bootstrap,
    stealth,
    oxideAccount: account,
    nameHash,
    useR1: record.r1KeyUsed,
  }).catch(() => null)
  if (!result) return backoff(RESUME_TRANSIENT_RETRY_MS)
  if (result.kind === "registered") {
    await pendingStore.close(account, "confirmed")
    return "confirmed"
  }
  if (result.kind === "taken") {
    await pendingStore.close(account, "failed_taken")
    return "taken"
  }
  await pendingStore.upsert(account, {
    signedOp: result.signedOp as unknown as Record<string, string>,
    userOpHash: result.userOpHash,
    validUntil: result.validUntil,
    domainDeadline: result.domainDeadline,
    bundleSubmittedAt: undefined,
    nextAttemptAt: now(),
  })
  return "pending"
}
