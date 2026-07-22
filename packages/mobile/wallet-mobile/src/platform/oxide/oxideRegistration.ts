/**
 * The a1 gasless-onboarding orchestration: deploy the per-user L1 OxideAccount and
 * land `Registry.userSignup` gaslessly, sponsored by our account-service. The account
 * is bootstrapped by a secp256k1 key that signs its own UserOps until the first r1 key
 * is installed, so onboarding is one k1-signed sponsored `[userSignup, addAuthKey, setData]`
 * batch — no passkey ceremony, no popup — that also publishes the account's XMTP binding
 * (§ forward discovery) into its own KV slot in the same op. When no r1 key is available
 * yet, the batch is `[userSignup, setData]` and control stays with the bootstrap key.
 *
 * Pure over injected collaborators (account-service client, L1 reader) so the full
 * request sequence is testable without HTTP/RPC/native passkeys. Deterministic key
 * material makes it resumable: a crash between deploy and signup re-derives the SAME
 * account and picks up where it left off.
 */

import { type Address, type Hex, zeroAddress } from "viem"
import {
  type AuthKeyEntry,
  type DomainAuthArg,
  type PackedUserOperation,
  type R1PublicKeyArg,
  type UserArg,
  buildUserOp,
  encodeAddAuthKey,
  encodeExecuteBatch,
  encodeSetData,
  encodeUserSignup,
  signK1UserOpHash,
} from "@oxide/l1-contracts"

import type { AccountServiceClient, UserOpJson } from "../accountService/AccountServiceClient"
import { AccountServiceError } from "../accountService/AccountServiceClient"
import {
  composeWireNameHash,
  type PendingRegistrationPhase,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"
import { buildXmtpBinding, deriveXmtpSigner } from "@obsidion/sdk"
import { XMTP_KV_KEY } from "@obsidion/core/oxide"
import { deriveBootstrapKey, deriveStealthKey, type FieldLike } from "./oxideAccountKeys"

/** L1 reads the flow needs; the real impl wraps @oxide/l1-contracts + a viem PublicClient. */
export interface OxideL1Reader {
  predictAccountAddress(factory: Address, bootstrap: Address): Promise<Address>
  getAccountNonce(entryPoint: Address, account: Address): Promise<bigint>
  readUserAddress(registry: Address, nameHash: Hex): Promise<Address>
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

/** The async session/resume additionally polls status and reads the advertised fee floor. */
export type OxideAccountServiceAsyncRoutes = Pick<
  AccountServiceClient,
  "signDomain" | "sponsor" | "deploy" | "bundle" | "status" | "bundlerInfo"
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
  /** The phone's Aztec L2 account address, recorded as `User.l2Address`. */
  l2Address: Hex
  accountService: OxideAccountServiceRoutes
  /** Registers/returns this device's account-service App-Attest keyId (gates every route). */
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
  | { status: "registered"; name: string; oxideAccount: Address }
  | { status: "taken" }

const eqAddr = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

// Post-verify polls the Registry read: the bundler waited for the receipt on ITS node, but the
// mobile reads on its own (possibly lagging) RPC, so tolerate cross-provider propagation.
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
    gas: { callGasLimit: ONBOARDING_CALL_GAS_LIMIT, ...(p.gasFees ?? {}) },
  })
}

/** PackedUserOperation → the account-service JSON wire shape (bigints → decimal strings). */
function packedToJson(op: PackedUserOperation): UserOpJson {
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

  // Phase 1 — deploy the account (idempotent; the service waits + verifies server-side).
  const deploy = await accountService.deploy({ keyId, bootstrap: bootstrap.address as Hex })
  // The service returns the account it actually CREATE2-deployed. If it disagrees with the account
  // we predicted, the factory we predicted from (mainnet: the published registry's) is stale or wrong
  // — fail closed before signing rather than sign for an account the service never created.
  if (!eqAddr(deploy.account, oxideAccount)) {
    throw new Error(
      `account-service deployed ${deploy.account} but onboarding predicted ${oxideAccount} — ` +
        "the account factory is stale or wrong; refusing to sign",
    )
  }

  // Phase 2 — name claim → build the k1-signed batch → sponsor → adopt paymasterAndData → bundle.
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
      if (eqAddr(claimant, oxideAccount)) return { status: "registered", name, oxideAccount }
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
    // deriveBootstrapKey yields a mobile-viem account; @oxide/l1-contracts is typed against
    // @aztec/viem. The two are runtime-identical but nominally distinct to tsc, so bridge here.
    signature: await signK1UserOpHash(
      bootstrap as unknown as Parameters<typeof signK1UserOpHash>[0],
      localHash,
    ),
  }
  await accountService.bundle({ keyId, userOp: signedOp, userOpHash: localHash })

  // Success bar: the Registry now resolves the name to our L1 account (and, when an r1 key was sent,
  // it landed atomically in the same op). Poll briefly so the mobile's own RPC lagging the block the
  // bundler already confirmed doesn't false-negative a registration that actually landed.
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  for (let attempt = 0; ; attempt++) {
    const owner = await l1.readUserAddress(env.registry, nameHash)
    if (eqAddr(owner, oxideAccount)) {
      if (r1Key && (await l1.getAuthKeys(oxideAccount)).length === 0) {
        throw new Error(`userSignup landed for ${name} but no r1 key was installed on ${oxideAccount}`)
      }
      return { status: "registered", name, oxideAccount }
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

export type OxideSessionResult =
  | { status: "registered"; name: string; oxideAccount: Address }
  | { status: "submitted"; name: string; oxideAccount: Address }
  | { status: "taken" }

export type OxideResumeOutcome = "idle" | "pending" | "confirmed" | "taken" | "failed"

// Resume backoffs. The server's Retry-After arrives as a header the client doesn't surface, so
// these client-side defaults implement the same intent per error class.
const RESUME_NOT_DEPLOYED_RETRY_MS = 15_000
const RESUME_TRANSIENT_RETRY_MS = 30_000
const RESUME_POLL_AFTER_BUNDLE_MS = 15_000

/** validUntil is the binding bound (the U10 cap keeps it under the domain deadline). */
function grantExpired(record: PendingRegistrationRecord, nowSec: number): boolean {
  return record.validUntil !== undefined && nowSec > record.validUntil
}

async function fetchGasFeesFloor(
  accountService: OxideAccountServiceAsyncRoutes,
): Promise<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } | undefined> {
  try {
    const info = await accountService.bundlerInfo()
    const floor = info.userOpGasFeesFloor
    if (!floor) return undefined
    return {
      maxFeePerGas: BigInt(floor.maxFeePerGas),
      maxPriorityFeePerGas: BigInt(floor.maxPriorityFeePerGas),
    }
  } catch {
    // The floor is an optimization (avoid one 400 round-trip); sponsor's 400 carries the
    // required values as the authoritative fallback.
    return undefined
  }
}

/**
 * Claim → build (at/above the advertised floor) → sponsor → verify → sign. Shared by the
 * foreground session and the expiry re-sign. A sponsor 400 carrying required fee values triggers
 * exactly one rebuild; a 409 is disambiguated on-chain like the sync flow.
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
  | { kind: "signed"; signedOp: UserOpJson; userOpHash: Hex; validUntil: number; domainDeadline: number }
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

  const gasFees = await fetchGasFeesFloor(accountService)
  const nonce = await l1.getAccountNonce(env.entryPoint, ctx.oxideAccount)
  const build = (fees?: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }) =>
    buildSignupUserOp({
      env,
      masterSecret: deps.masterSecret,
      l2Address: deps.l2Address,
      oxideAccount: ctx.oxideAccount,
      nameHash: ctx.nameHash,
      stealth: ctx.stealth,
      r1Key: ctx.useR1 ? deps.r1Key : undefined,
      domainAuth,
      nonce,
      gasFees: fees,
    })
  let userOp = build(gasFees)

  await deps.persistStealthScalar?.(ctx.stealth.scalar)

  let sponsored
  try {
    sponsored = await accountService.sponsor({ keyId: ctx.keyId, userOp: packedToJson(userOp) })
  } catch (err) {
    if (err instanceof AccountServiceError && err.status === 400) {
      const body = err.body as { requiredMaxFeePerGas?: string; requiredMaxPriorityFeePerGas?: string }
      if (body?.requiredMaxFeePerGas && body?.requiredMaxPriorityFeePerGas) {
        userOp = build({
          maxFeePerGas: BigInt(body.requiredMaxFeePerGas),
          maxPriorityFeePerGas: BigInt(body.requiredMaxPriorityFeePerGas),
        })
        sponsored = await accountService.sponsor({ keyId: ctx.keyId, userOp: packedToJson(userOp) })
      } else {
        throw err
      }
    } else if (err instanceof AccountServiceError && err.status === 409) {
      const claimant = await l1.readUserAddress(env.registry, ctx.nameHash)
      if (eqAddr(claimant, ctx.oxideAccount)) return { kind: "registered" }
      if (claimant !== zeroAddress) return { kind: "taken" }
      throw err
    } else {
      throw err
    }
  }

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
  }
}

/**
 * The one-shot foreground session: deploy (submit-only) → claim → sponsor → sign → persist the
 * pending record. Returns `submitted` without ever waiting on a receipt; the resume driver (and,
 * once it ships, the server) carries the registration to confirmation.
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

  const deploy = await accountService.deploy({ keyId, bootstrap: bootstrap.address as Hex, wait: false })
  if (!eqAddr(deploy.account, oxideAccount)) {
    throw new Error(
      `account-service deployed ${deploy.account} but onboarding predicted ${oxideAccount} — ` +
        "the account factory is stale or wrong; refusing to sign",
    )
  }

  await pendingStore.upsert(
    oxideAccount,
    {
      deployTxHash: deploy.txHash,
      // A response without `pending` is either the idempotent fast-path (code exists) or an
      // async-disabled server that completed the deploy synchronously — both mean mined.
      deployKnownComplete: !deploy.pending,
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
  return { status: "submitted", name, oxideAccount }
}

/**
 * One resume tick, driven on app-open / foreground / poll. Status-first (the mutating routes are
 * rate-limited; the status GET is not), then: bundle the persisted signed op once the account is
 * deployed, silently re-sign after a genuine grant expiry, and close the record on confirmation
 * or terminal failure.
 */
export async function resumeOxideRegistration(deps: OxideAsyncRegistrationDeps): Promise<OxideResumeOutcome> {
  const { env, l1, accountService, pendingStore } = deps
  const now = deps.now ?? Date.now
  const record = pendingStore.current()
  if (!record) return "idle"
  if (record.nextAttemptAt !== undefined && now() < record.nextAttemptAt) return "pending"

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

  if (!grantExpired(record, nowSec)) {
    if (!record.signedOp || !record.userOpHash) return backoff(RESUME_TRANSIENT_RETRY_MS)
    if (!status.deployed && !record.deployKnownComplete) return backoff(RESUME_NOT_DEPLOYED_RETRY_MS)
    try {
      // Re-POST the persisted op VERBATIM while its grant is live — a rebuild would change the
      // sponsor fingerprint and 409 against our own grant.
      await accountService.bundle({
        keyId,
        userOp: record.signedOp as unknown as UserOpJson,
        userOpHash: record.userOpHash as Hex,
        wait: false,
      })
      return backoff(RESUME_POLL_AFTER_BUNDLE_MS)
    } catch (err) {
      if (err instanceof AccountServiceError) {
        const reason = (err.body as { reason?: string } | undefined)?.reason
        if (err.status === 503 && reason === "not_deployed") return backoff(RESUME_NOT_DEPLOYED_RETRY_MS)
        if (err.status === 503 || err.status === 429) return backoff(RESUME_TRANSIENT_RETRY_MS)
        if (err.status === 409) {
          const claimant = await l1.readUserAddress(env.registry, nameHash)
          if (eqAddr(claimant, account)) {
            await pendingStore.close(account, "confirmed")
            return "confirmed"
          }
          if (claimant !== zeroAddress) {
            await pendingStore.close(account, "failed_taken")
            return "taken"
          }
          return backoff(RESUME_TRANSIENT_RETRY_MS)
        }
        if (err.status === 502) {
          // Near the grant boundary a 502 is the on-chain expiry check firing ahead of our
          // clock — fall through to the re-sign path. Otherwise the op itself is bad.
          if (record.validUntil !== undefined && nowSec >= record.validUntil - 60) {
            await pendingStore.upsert(account, { validUntil: nowSec })
            return backoff(0)
          }
          await pendingStore.close(account, "failed_terminal")
          return "failed"
        }
      }
      return backoff(RESUME_TRANSIENT_RETRY_MS)
    }
  }

  // Genuine expiry: count it, then silently re-sign (bootstrap k1 — no ceremony). The ledgers
  // refresh/reissue per the server's grant guards.
  await pendingStore.upsert(account, {
    consecutiveExpiries: record.consecutiveExpiries + 1,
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
    nextAttemptAt: now(),
  })
  return "pending"
}
