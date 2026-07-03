/**
 * The a1 gasless-onboarding orchestration: deploy the per-user L1 OxideAccount and
 * land `Registry.userSignup` gaslessly, sponsored by our account-service. Mirrors
 * oxide's `register_name.ts`, adapted to our service (bootstrap waits + verifies
 * server-side, so there is NO client-side receipt wait).
 *
 * Pure over injected collaborators (account-service client, WebAuthn signer, L1
 * reader) so the full request sequence is testable without HTTP/RPC/native passkeys.
 * Deterministic key material makes it 409-resumable: a crash between bootstrap and
 * signup re-derives the SAME account and picks up where it left off.
 */

import { type Address, type Hex, zeroAddress } from "viem"
import {
  type DomainAuthArg,
  type PackedUserOperation,
  type UserArg,
  buildUpgradeDigest,
  buildUserOp,
  encodeExecuteBatch,
  encodeUserOpSignature,
  encodeUserSignup,
} from "@oxide/l1-contracts"

import type { AccountServiceClient, UserOpJson } from "../accountService/AccountServiceClient"
import { AccountServiceError } from "../accountService/AccountServiceClient"
import { composeWireNameHash } from "@obsidion/front-core"
import { deriveBootstrapKey, deriveStealthKey, type FieldLike } from "./oxideAccountKeys"
import type { OxideWebAuthnSigner } from "./oxideWebAuthn"

/** L1 reads the flow needs; the real impl wraps @oxide/l1-contracts + a viem PublicClient. */
export interface OxideL1Reader {
  predictAccountAddress(factory: Address, bootstrap: Address): Promise<Address>
  getAccountNonce(entryPoint: Address, account: Address): Promise<bigint>
  readUserAddress(registry: Address, nameHash: Hex): Promise<Address>
}

/** The account-service routes the flow drives (the attest key is registered separately). */
export type OxideAccountServiceRoutes = Pick<
  AccountServiceClient,
  "signDomain" | "sponsor" | "bootstrap" | "bundle"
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
  webAuthn: OxideWebAuthnSigner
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
  const { env, masterSecret, l1, accountService, webAuthn } = deps
  const name = `${deps.tag}.${env.ensDomain}`

  const keyId = await deps.attest.ensureRegisteredKey()
  const bootstrap = deriveBootstrapKey(masterSecret)
  const stealth = deriveStealthKey(masterSecret)
  const r1Key = webAuthn.getR1Key()

  const oxideAccount = await l1.predictAccountAddress(env.factory, bootstrap.address as Address)
  const nameHash = composeWireNameHash(deps.tag, env.ensDomain)

  // Resume / contention pre-check before spending: our own prior registration is
  // idempotent-done; a different claimant means the name is taken.
  const existing = await l1.readUserAddress(env.registry, nameHash)
  if (eqAddr(existing, oxideAccount)) return { status: "registered", name, oxideAccount }
  if (existing !== zeroAddress) return { status: "taken" }

  // Phase 1 — deploy + upgradeToR1. A 409 means already upgraded (crash-resume): continue.
  const upgradeDigest = buildUpgradeDigest(env.l1ChainId, oxideAccount, r1Key, "0x")
  const upgradeSignature = await bootstrap.signMessage({ message: { raw: upgradeDigest } })
  try {
    await accountService.bootstrap({
      keyId,
      bootstrap: bootstrap.address as Hex,
      r1Key,
      metadata: "0x",
      upgradeSignature,
    })
  } catch (err) {
    if (!(err instanceof AccountServiceError && err.status === 409)) throw err
  }

  // Phase 2 — name claim → userSignup UserOp → sponsor → WebAuthn-sign → bundle.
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
  const callData = encodeExecuteBatch([
    { target: env.registry, value: 0n, data: encodeUserSignup(user, domainAuth) },
  ])
  const nonce = await l1.getAccountNonce(env.entryPoint, oxideAccount)
  const userOp = buildUserOp({ sender: oxideAccount, nonce, callData })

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

  // Sign + bundle the CANONICAL sponsor-returned op (paymasterAndData already set).
  const webAuthnAuth = await webAuthn.sign(sponsored.userOpHash)
  const signedOp: UserOpJson = {
    ...sponsored.userOp,
    signature: encodeUserOpSignature(0n, webAuthnAuth),
  }
  await accountService.bundle({ keyId, userOp: signedOp, userOpHash: sponsored.userOpHash })

  // Success bar: the Registry now resolves the name to our L1 account. Poll briefly so the
  // mobile's own RPC lagging the block the bundler already confirmed doesn't false-negative a
  // registration that actually landed (it self-heals next launch, but shouldn't log a failure).
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  for (let attempt = 0; ; attempt++) {
    const owner = await l1.readUserAddress(env.registry, nameHash)
    if (eqAddr(owner, oxideAccount)) return { status: "registered", name, oxideAccount }
    if (attempt >= POST_VERIFY_MAX_RETRIES) {
      throw new Error(`userSignup landed but Registry resolves ${name} to ${owner}, not ${oxideAccount}`)
    }
    await sleep(POST_VERIFY_RETRY_DELAY_MS)
  }
}
