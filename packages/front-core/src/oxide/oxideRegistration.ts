/**
 * The a1 gasless-onboarding orchestration: land `Registry.userSignup` gaslessly,
 * sponsored through our account-service (Pimlico in production, the self-mode dev
 * paymaster on anvil/sandbox). The per-user L1 OxideAccount deploys via ERC-4337
 * `initCode` inside the SAME sponsored op.
 * The account is bootstrapped by a secp256k1 key that signs its own UserOps until
 * the first r1 key is installed, so onboarding is one k1-signed sponsored
 * `[userSignup, addAuthKey, setData]` batch — no passkey ceremony, no popup — that
 * also publishes the account's XMTP binding (§ forward discovery) into its own KV
 * slot in the same op. When no r1 key is available yet, the batch is
 * `[userSignup, setData]` and control stays with the bootstrap key.
 *
 * Pure over injected collaborators (account-service client, L1 reader) so the full
 * request sequence is testable without HTTP/RPC/native passkeys. Deterministic key
 * material makes it resumable: a crash mid-flow re-derives the SAME account and
 * picks up where it left off.
 */

import { type Address, type Hex, zeroAddress } from "viem"
import {
  type AuthKeyEntry,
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
import type {
  AccountServiceClient,
  NameClaimResponse,
  SponsorResponse,
  UserOpJson,
  UserOpReceipt,
} from "./accountServiceClient"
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
  /** EntryPoint.getUserOpHash over a locally-built op — the value we independently derive and sign. */
  getUserOpHash(entryPoint: Address, op: PackedUserOperation): Promise<Hex>
  /** The account's installed r1 keys; used to confirm the addAuthKey landed. */
  getAuthKeys(account: Address): Promise<readonly AuthKeyEntry[]>
  /** Deployed bytecode at `address`, or undefined/"0x" when absent — decides whether the op carries initCode. */
  getCode(address: Address): Promise<Hex | undefined>
}

/** The account-service routes the flow drives (the attest key is registered separately). */
export type OxideAccountServiceRoutes = Pick<
  AccountServiceClient,
  "signDomain" | "sponsor" | "bundle" | "receipt"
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
  /** Delay between polls (receipt + post-verify); defaults to real setTimeout, injectable for tests. */
  sleep?: (ms: number) => Promise<void>
  /** Fired as each network phase begins (progress/timing UIs). */
  onStage?: (stage: OxideRegistrationStage) => void
}

export type OxideRegistrationStage = "claim" | "sponsor" | "bundle" | "receipt" | "verify"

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

// Post-verify polls the Registry read: the receipt confirmed inclusion on the bundler's node, but
// the client reads on its own (possibly lagging) RPC, so tolerate cross-provider propagation.
const POST_VERIFY_MAX_RETRIES = 5
const POST_VERIFY_RETRY_DELAY_MS = 2000

// Bundling is async: /bundler/bundle returns a userOpHash and the client polls /bundler/receipt
// until the op lands (Pimlico bundles within a block or two; the timeout covers L1 congestion).
const RECEIPT_POLL_MS = 2000
const RECEIPT_TIMEOUT_MS = 180_000

// The onboarding batch always carries a setData publishing the 86-byte XMTP binding (cold
// SSTOREs + a DataChanged LOG) on top of userSignup [+ addAuthKey]. All batch calls draw from
// this ONE limit. Pimlico re-estimates and overwrites it at sponsorship; the self-mode dev
// paymaster echoes it, so it must still cover the real 3-call batch — the account-service anvil
// e2e drives that batch under this exact limit.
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

/**
 * Adopt the sponsored fields into the locally-built op. ONLY the four fields the
 * sponsorship fixes are taken from the server — sender, nonce, initCode, and
 * callData stay ours, so a malicious sponsor can re-price gas (its own spend) but
 * never redirect what the op does.
 */
export function adoptSponsorship(
  op: PackedUserOperation,
  sponsored: SponsorResponse,
): PackedUserOperation {
  return {
    ...op,
    accountGasLimits: sponsored.accountGasLimits,
    preVerificationGas: BigInt(sponsored.preVerificationGas),
    gasFees: sponsored.gasFees,
    paymasterAndData: sponsored.paymasterAndData,
  }
}

/** Polls the bundler until the op lands. Throws on timeout. */
export async function waitForUserOpReceipt(
  accountService: Pick<AccountServiceClient, "receipt">,
  userOpHash: Hex,
  sleep: (ms: number) => Promise<void>,
  timeoutMs: number = RECEIPT_TIMEOUT_MS,
): Promise<UserOpReceipt> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const { receipt } = await accountService.receipt({ userOpHash })
    if (receipt) return receipt
    if (Date.now() >= deadline) {
      throw new Error(`userOp ${userOpHash} not included within ${Math.round(timeoutMs / 1000)}s`)
    }
    await sleep(RECEIPT_POLL_MS)
  }
}

export async function runOxideRegistration(
  deps: OxideRegistrationDeps,
): Promise<OxideRegistrationResult> {
  const { env, masterSecret, l1, accountService, r1Key } = deps
  const name = `${deps.tag}.${env.ensDomain}`
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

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

  // Name claim → build the k1-signed batch (initCode deploys the account when absent) →
  // sponsor → adopt the sponsored fields → sign → bundle → poll the receipt.
  deps.onStage?.("claim")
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

  // First op for a fresh account: `initCode` CREATE2-deploys it through OUR factory during
  // validation — the deploy, the claim, and the key install land in one atomic op. A resumed
  // run against an already-deployed account goes without initCode. The dummy signature is
  // shaped like the real k1 sig so the sponsor's gas estimation simulates accurately.
  const code = await l1.getCode(oxideAccount)
  const deployed = code !== undefined && code !== "0x"
  const userOp = buildUserOp({
    sender: oxideAccount,
    nonce,
    callData,
    initCode: deployed
      ? undefined
      : encodeAccountInitCode(env.factory, bootstrap.address as Address),
    signature: DUMMY_K1_SIGNATURE,
    gas: { callGasLimit: ONBOARDING_CALL_GAS_LIMIT },
  })

  // Persist the stealth scalar before the gas-burning bundle (SP-B recovers from it).
  await deps.persistStealthScalar?.(stealth.scalar)

  deps.onStage?.("sponsor")
  let sponsored: SponsorResponse
  try {
    sponsored = await accountService.sponsor({ keyId, userOp: packedToJson(userOp) })
  } catch (err) {
    // A 409 can be a genuinely-claimed name or transient contention. Disambiguate on-chain:
    // only a real claimant is terminal — our own late-landed registration is "registered", a
    // different claimant is "taken", and a still-unclaimed name re-throws (retryable) rather
    // than a silently-permanent (mislabeled) "taken".
    if (err instanceof AccountServiceError && err.status === 409) {
      const claimant = await l1.readUserAddress(env.registry, nameHash)
      if (eqAddr(claimant, oxideAccount)) return { status: "registered", name, oxideAccount, claim }
      if (claimant !== zeroAddress) return { status: "taken" }
    }
    throw err
  }

  // Adopt ONLY the sponsored fields into OUR locally-built op (see adoptSponsorship), derive the
  // userOpHash independently, and sign it — with the bootstrap k1 key. The server never dictates
  // sender/nonce/initCode/callData, so nothing it returns can redirect the op.
  const finalOp = adoptSponsorship(userOp, sponsored)
  const userOpHash = await l1.getUserOpHash(env.entryPoint, finalOp)
  const signedOp: UserOpJson = {
    ...packedToJson(finalOp),
    signature: await signK1UserOpHash(bootstrap, userOpHash),
  }
  deps.onStage?.("bundle")
  const { userOpHash: bundledHash } = await accountService.bundle({
    keyId,
    userOp: signedOp,
    userOpHash,
  })

  deps.onStage?.("receipt")
  const receipt = await waitForUserOpReceipt(accountService, bundledHash, sleep)
  if (!receipt.success) {
    throw new Error(`onboarding userOp ${bundledHash} reverted on-chain (tx ${receipt.txHash})`)
  }

  // Success bar: the Registry now resolves the name to our L1 account (and, when an r1 key was sent,
  // it landed atomically in the same op). Poll briefly so the client's own RPC lagging the block the
  // bundler already confirmed doesn't false-negative a registration that actually landed.
  deps.onStage?.("verify")
  for (let attempt = 0; ; attempt++) {
    const owner = await l1.readUserAddress(env.registry, nameHash)
    if (eqAddr(owner, oxideAccount)) {
      if (r1Key && (await l1.getAuthKeys(oxideAccount)).length === 0) {
        throw new Error(
          `userSignup landed for ${name} but no r1 key was installed on ${oxideAccount}`,
        )
      }
      return { status: "registered", name, oxideAccount, claim }
    }
    if (attempt >= POST_VERIFY_MAX_RETRIES) {
      throw new Error(
        `userSignup landed but Registry resolves ${name} to ${owner}, not ${oxideAccount}`,
      )
    }
    await sleep(POST_VERIFY_RETRY_DELAY_MS)
  }
}
