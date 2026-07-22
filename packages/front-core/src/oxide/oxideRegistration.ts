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
import { buildXmtpBinding, deriveXmtpSigner } from "@obsidion/sdk"
import { XMTP_KV_KEY } from "@obsidion/core/oxide"

import { composeWireNameHash } from "../core/services/wireDomain"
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

  const user: UserArg = {
    nameHash,
    l2Address: deps.l2Address,
    rollupVersion: env.rollupVersion,
    stealthPublicKey: stealth.publicKey,
    resolver: env.resolver,
  }
  // Publish the account's XMTP binding in the SAME sponsored batch (auto-publish at onboarding). The
  // address is derived from the wallet master secret exactly as the app's XMTP client derives it
  // (`deriveXmtpSigner` over the secret's 0x-hex — byte-identical to the client's bigint form), and
  // the signed envelope binds it to THIS account + chain so a reader can never be pointed at a
  // foreign inbox. Pure/offline: no XMTP client, no revert conditions — safe in the blocking batch.
  const xmtpBinding = buildXmtpBinding({
    xmtpMaterial: deriveXmtpSigner(masterSecret.toString() as Hex),
    account: oxideAccount,
    chainId: env.l1ChainId,
  })

  // The account signs with the bootstrap key at validation (r1 keys are still empty then), so the
  // r1 key is INSTALLED by this same op via a second addAuthKey call — one popup-free sponsored batch.
  const calls = [{ target: env.registry, value: 0n, data: encodeUserSignup(user, domainAuth) }]
  if (r1Key) calls.push({ target: oxideAccount, value: 0n, data: encodeAddAuthKey(r1Key, "0x") })
  calls.push({ target: oxideAccount, value: 0n, data: encodeSetData(XMTP_KV_KEY, xmtpBinding) })
  const callData = encodeExecuteBatch(calls)
  const nonce = await l1.getAccountNonce(env.entryPoint, oxideAccount)
  const userOp = buildUserOp({
    sender: oxideAccount,
    nonce,
    callData,
    gas: { callGasLimit: ONBOARDING_CALL_GAS_LIMIT },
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
