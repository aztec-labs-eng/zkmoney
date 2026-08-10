/**
 * Web glue for the onboarding rails, over shared front-core primitives
 * (`startOxideRegistrationSession`, `resolveTagViaRegistry`). Fresh passkey-account creation
 * is NOT here — that runs through front-core's `useAccount().createAccount`, same as
 * mobile. This module is the residue that can't live in a hook: the gasless L1
 * NameClaim (account-service), the ClaimFPC eligibility witness every sponsored rail
 * batches its subscription with, and the returning-user recovery flows (reuse a
 * passkey for a new tag; fresh-device enter via on-chain lookup).
 *
 * Onboarding's credential is an X session (`signInWithX`), the browser's stand-in for the App Attest
 * a device would carry. Against an `IS_TEST_MODE` account-service the gate accepts anything, so
 * sandbox and the e2e keep using a synthetic keyId and never open a popup.
 */
import { Fr } from "@aztec/aztec.js/fields"
import { createPublicClient, keccak256, concatHex, toBytes, toHex, type Hex } from "viem"
import { L2_BINDING_MESSAGE_PREFIX } from "@obsidion/core/constants"
import {
  AccountServiceClient,
  AccountStorage,
  createXSession,
  startXSignIn,
  XSessionCredential,
  composeWireNameHash,
  matchWireNameHash,
  createOxideL1Reader,
  deriveBootstrapKey,
  fetchSignupResolver,
  oxideEnvFromTuple,
  pubkeyToR1KeyArg,
  resolveTagViaRegistry,
  startOxideRegistrationSession,
  type NameClaimResponse,
  type OxideRegistrationStage,
  type OxideSignDeps,
} from "@obsidion/front-core"
import { getPendingStore } from "./webRegistration"
import type {
  ObsidionWallet,
  ObsidionAccount,
  AlphaAuthProvider,
  NameClaimWitness,
  RecoverPasskeyResult,
} from "@obsidion/sdk"
import { ALIVE_TIMEOUT_MS, clearRelay, msSinceAlive, readResult, X_RELAY_KEYS } from "./xAuthRelay"
import { getOxideTuple, requireTupleField } from "../../config/oxideTuple"
import { l1Transport, type WebWalletConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"

export type ClaimStatus = "reserved" | "claimed"

export type EnterResult =
  | { entered: true; handle: string; address: string; account: ObsidionAccount }
  /** The passkey's predicted account has no Registry record — claim first. */
  | { entered: false; reason: "unclaimed" }
  /** Claim found; the plaintext tag is needed to name it (hash-only on-chain). */
  | { entered: false; reason: "confirm"; claim: EnteredClaim; account: ObsidionAccount }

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

const KEY_ID_STORAGE = "webwallet.attest-key-id"

/** Stable synthetic attest keyId — accepted only by a test-mode account-service. */
function ensureKeyId(): string {
  let id = localStorage.getItem(KEY_ID_STORAGE)
  if (!id) {
    id = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex")
    localStorage.setItem(KEY_ID_STORAGE, id)
  }
  return id
}

function bigintTo32(value: bigint): Uint8Array {
  return toBytes(toHex(value, { size: 32 }))
}

function l1Client(config: WebWalletConfig) {
  return createPublicClient({ transport: l1Transport(config) })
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
 * Commit a recovered passkey's MSK, rebuild the account on this wallet, and
 * persist the breadcrumbs + account record — the shared tail of both recovery
 * flows (reuse-for-a-new-tag and fresh-device enter).
 */
async function adoptRecoveredAccount(
  wallet: ObsidionWallet,
  recovered: RecoverPasskeyResult,
  msk: Fr,
): Promise<ObsidionAccount> {
  const auth = getAuthService()
  await auth.commitSecret({ secretKey: msk, authProvider: recovered.authProvider })
  const account = await wallet.createObsidionAccount(msk, recovered.authProvider)
  await auth.recordRecoveryMetadata({
    credentialId: recovered.credentialId,
    l2Address: account.getAddress().toString(),
    pubkey: recovered.pubkey,
    prfSlot: "first",
    isMskRoot: true,
    authenticatorType: recovered.authenticatorType,
  })
  await persistAccount(account, recovered.credentialId, recovered.pubkey)
  return account
}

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

/**
 * The onboarding credential. Browsers have no App Attest, so a real deployment proves personhood
 * with an X session instead; a test-mode account-service gates on nothing, so sandbox and the e2e
 * keep the synthetic keyId. X supplies identity AND the tag: `handle` is the server-verified X
 * username, and /domain/sign refuses to sign a claim for anything else (DESIGN.md §3.5) — the typed
 * input is only a prefill hint.
 */
export interface XSession {
  handle: string
  /** Absent against a test-mode account-service, where the gate is a pass-through. */
  credential?: XSessionCredential
}

/** Where X returns the user; must match `OXIDE_ACCOUNT_X_REDIRECT_URI` on the service exactly. */
export const X_CALLBACK_PATH = "/auth/x/callback"

/** A stalled authorize page (or a swallowed callback) must not hang onboarding forever. */
const X_SIGNIN_TIMEOUT_MS = 5 * 60_000
/** The `storage` event normally lands first; this only covers a browser that swallows it. */
const X_RELAY_POLL_MS = 250

/**
 * Opens X's authorize page in a popup and waits for the callback route to relay the code back. The
 * popup (rather than a full redirect) is what lets onboarding keep its in-memory keys — a redirect
 * would reload the SPA and lose the passkey-derived material mid-flow.
 *
 * Delivery is same-origin storage rather than `postMessage`, and `popup.closed` is not consulted:
 * COOP severs both (see `xAuthRelay`) and the severed handle reads `closed` immediately, which is
 * what used to report an open popup as cancelled. Cancellation is now the beacon going stale after
 * the popup returned to our origin, or the caller aborting.
 */
async function awaitXAuthorization(
  authorizeUrl: string,
  expectedState: string,
  signal?: AbortSignal,
): Promise<string> {
  clearRelay()
  const popup = window.open(authorizeUrl, "x-signin", "width=600,height=760")
  if (!popup) throw new Error("the X sign-in popup was blocked — allow popups and try again")

  return new Promise<string>((resolve, reject) => {
    const settle = (fn: () => void) => {
      window.removeEventListener("storage", onStorage)
      signal?.removeEventListener("abort", onAbort)
      clearInterval(poll)
      clearTimeout(timeout)
      clearRelay()
      fn()
    }
    const consume = () => {
      const result = readResult()
      if (!result) return
      if (result.error) return settle(() => reject(new Error(`X sign-in failed: ${result.error}`)))
      if (result.state !== expectedState) {
        return settle(() => reject(new Error("X sign-in state mismatch — start over")))
      }
      if (!result.code) return settle(() => reject(new Error("X sign-in returned no code")))
      settle(() => resolve(result.code!))
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === X_RELAY_KEYS.result) consume()
    }
    const onAbort = () => settle(() => reject(new Error("X sign-in was cancelled")))
    const poll = setInterval(() => {
      consume()
      // A beacon that started and then stopped means the callback window is gone. Its absence
      // proves nothing — the user may still be on x.com, where nothing of ours runs.
      const since = msSinceAlive()
      if (since !== undefined && since > ALIVE_TIMEOUT_MS) {
        settle(() => reject(new Error("X sign-in was cancelled")))
      }
    }, X_RELAY_POLL_MS)
    const timeout = setTimeout(
      () => settle(() => reject(new Error("X sign-in timed out — try again"))),
      X_SIGNIN_TIMEOUT_MS,
    )
    window.addEventListener("storage", onStorage)
    signal?.addEventListener("abort", onAbort)
    if (signal?.aborted) onAbort()
  })
}

export async function signInWithX(
  prefillHandle: string | undefined,
  config: WebWalletConfig,
  signal?: AbortSignal,
): Promise<XSession> {
  if (config.accountServiceTestMode) {
    // Synthetic handle only here — the gate is a pass-through and the e2e
    // needs unique tags per run.
    const handle = (prefillHandle || `web${Date.now().toString(36)}`).toLowerCase()
    return { handle }
  }
  if (!prefillHandle) throw new Error("choose your @tag before signing in")

  const { authorizeUrl, state } = await startXSignIn(config.accountServiceUrl)
  const code = await awaitXAuthorization(authorizeUrl, state, signal)
  const credential = await createXSession(config.accountServiceUrl, { code, state })
  // The verified handle wins over the typed one — /domain/sign only ever signs the verified one.
  return { handle: credential.handle, credential }
}

export async function getClaimStatus(
  handle: string,
  config: WebWalletConfig,
): Promise<ClaimStatus> {
  const resolution = await resolveTagViaRegistry(handle, {
    publicClient: l1Client(config),
    ...config.oxideProfile,
    network: config.network,
    chainId: config.l1ChainId,
  })
  // Unclaimed names are reserved for whoever typed them; a claimed one (incl. a
  // stale-rollup record) routes to /enter, where the passkey proves ownership.
  return resolution.status === "notFound" ? "reserved" : "claimed"
}

/** The asserted passkey derives a different account than the one the claim was started with. */
export class PasskeyMismatchError extends Error {
  constructor() {
    super("that isn't the passkey this claim was started with")
    this.name = "PasskeyMismatchError"
  }
}

/**
 * Reuse an EXISTING passkey to derive a stable account (one assertion recovers
 * the MSK) instead of minting a fresh credential — for returning users whose
 * on-chain claim is gone (e.g. a fresh sandbox). Persists + returns the account
 * so the caller seeds `useAccount`'s context and continues the claim.
 *
 * `expectedL2Address` (the pending record's `l2Address`) is verified with the pure
 * `deriveAccountAddress` BEFORE any commit: a mismatched assertion throws
 * `PasskeyMismatchError` having mutated nothing.
 */
export async function reusePasskeyAccount(
  wallet: ObsidionWallet,
  expectedL2Address?: string,
): Promise<OnboardingKeys> {
  const recovered = await getAuthService().recoverPasskey()
  const secretKey = recovered.candidates.first
  if (!secretKey) throw new Error("the passkey returned no key material — cannot reuse it")
  if (expectedL2Address !== undefined) {
    const derived = await wallet.deriveAccountAddress(secretKey)
    if (derived.toString().toLowerCase() !== expectedL2Address.toLowerCase()) {
      throw new PasskeyMismatchError()
    }
  }
  const account = await adoptRecoveredAccount(wallet, recovered, secretKey)
  const [x, y] = await recovered.authProvider.getPubkeys()
  return {
    account,
    secretKey,
    authProvider: recovered.authProvider,
    pubkeyHex: pubkeyHexFrom(x, y),
  }
}

/**
 * `custody` means onboarding may complete: the registration is confirmed on-chain, or the
 * optimistic session proved the bundler holds the op (`confirmed` distinguishes the two — the
 * confirmation event and the claim cache both key on it). `claim` is absent when the name was
 * already registered before this run claimed (nothing was signed); the deferred setup recovers
 * the witness from the Registry's `NameClaimed` log. `pending` is resumable, never a failure —
 * the durable record carries the state, and the UI shows in-progress / sign-in copy.
 */
export type ClaimTagOutcome =
  | { kind: "custody"; confirmed: boolean; claim?: NameClaimResponse; oxideAccount: string }
  | {
      kind: "pending"
      reason: "ambiguous" | "needs_signin"
      claim: NameClaimResponse
      oxideAccount: string
    }

export async function claimTag(
  handle: string,
  keys: OnboardingKeys,
  config: WebWalletConfig,
  credential?: XSessionCredential,
  onStage?: (stage: OxideRegistrationStage) => void,
): Promise<ClaimTagOutcome> {
  const tuple = await getOxideTuple(config)
  const accountFactory = requireTupleField(tuple, "accountFactory") as Hex
  const publicClient = l1Client(config)
  const resolver = await fetchSignupResolver(publicClient, tuple, config.network)
  const env = oxideEnvFromTuple(tuple, {
    resolver,
    l1ChainId: config.l1ChainId,
    accountFactory,
  })
  const deps = {
    tag: handle,
    env,
    masterSecret: keys.secretKey,
    l2Address: keys.account.getAddress().toString() as Hex,
    accountService: new AccountServiceClient(config.accountServiceUrl, {
      testMode: config.accountServiceTestMode,
      sessionProvider: credential,
    }),
    // The gate re-derives the subject from the credential and rejects a mismatch, so on the X path
    // this MUST be the session's subject rather than a locally-minted id.
    attest: { ensureRegisteredKey: async () => credential?.subject ?? ensureKeyId() },
    r1Key: pubkeyToR1KeyArg(keys.pubkeyHex),
    l1: createOxideL1Reader(publicClient),
    onStage,
  }

  const result = await startOxideRegistrationSession({ ...deps, pendingStore: getPendingStore() })
  switch (result.status) {
    case "taken":
      throw new Error(`@${handle} is already taken`)
    case "already_registered":
      throw new Error(
        result.name
          ? `this passkey already claimed ${result.name} — use Enter instead`
          : "this passkey already claimed another tag — use Enter to recover it",
      )
    case "registered":
      return {
        kind: "custody",
        confirmed: true,
        claim: result.claim,
        oxideAccount: result.oxideAccount,
      }
    case "submitted":
      return {
        kind: "custody",
        confirmed: false,
        claim: result.claim,
        oxideAccount: result.oxideAccount,
      }
    case "pending_ambiguous":
      return {
        kind: "pending",
        reason: "ambiguous",
        claim: result.claim,
        oxideAccount: result.oxideAccount,
      }
    case "needs_credentials":
      return {
        kind: "pending",
        reason: "needs_signin",
        claim: result.claim,
        oxideAccount: result.oxideAccount,
      }
  }
}

/**
 * Sign half of the pending step's forced resume tick — the same account-service client and attest
 * shim `claimTag` builds. The machine invokes it only when a tick reaches the re-sign branch, so
 * the credential is re-checked HERE: one that expired since the leg's upfront check returns null
 * (blocked tick, zero budget) instead of arming a cycle that 401s after the retry stamp. A missing
 * credential is valid only against a test-mode service.
 */
export function buildRetrySignDeps(
  keys: OnboardingKeys,
  config: WebWalletConfig,
  credential?: XSessionCredential,
): OxideSignDeps | null {
  if (credential ? !credential.valid : !config.accountServiceTestMode) return null
  return {
    masterSecret: keys.secretKey,
    accountService: new AccountServiceClient(config.accountServiceUrl, {
      testMode: config.accountServiceTestMode,
      sessionProvider: credential,
    }),
    // The gate re-derives the subject from the credential and rejects a mismatch, so on the X path
    // this MUST be the session's subject rather than a locally-minted id.
    attest: { ensureRegisteredKey: async () => credential?.subject ?? ensureKeyId() },
  }
}

/**
 * The `subscribe_with_name_claim` eligibility witness: the REAL NameClaim the domain owner signed +
 * the bootstrap key's L2 binding signature (never leaves this device).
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
  const address = keys.account.getAddress()
  const tuple = await getOxideTuple(config)
  const ensDomain = requireTupleField(tuple, "ensDomain")
  const bootstrap = deriveBootstrapKey(keys.secretKey)
  const bootstrapPub = toBytes(bootstrap.publicKey) // 0x04 || x || y
  const bindingSig = await bootstrap.sign({
    hash: keccak256(
      concatHex([
        toHex(new TextEncoder().encode(L2_BINDING_MESSAGE_PREFIX)),
        address.toString() as Hex,
      ]),
    ),
  })
  const node = nameHash ?? composeWireNameHash(handle, ensDomain)
  return {
    nameHash: toBytes(node),
    nonce: bigintTo32(BigInt(claim.nonce)),
    deadline: bigintTo32(BigInt(claim.deadline)),
    claimSig: toBytes(claim.signature).slice(0, 64),
    bootstrapPubKeyX: bootstrapPub.slice(1, 33),
    bootstrapPubKeyY: bootstrapPub.slice(33, 65),
    bindingSig: toBytes(bindingSig).slice(0, 64),
  }
}

/** The R1 pubkey halves `entrypoint_setup_intents_only` takes. */
export function setupPubkeyHalves(pubkeyHex: string): { x: number[]; y: number[] } {
  const pub = Buffer.from(pubkeyHex.replace(/^0x/, ""), "hex")
  return { x: Array.from(pub.subarray(0, 32)), y: Array.from(pub.subarray(32, 64)) }
}

/**
 * Returning user, passkey-first: assert the passkey, re-derive the MSK, and
 * reverse-look the claim up on the L1 Registry (`users[predicted account]`).
 * A found claim re-registers the account and rebuilds the local records a
 * browser-data wipe destroyed. Only the tag's HASH lives on-chain, so the
 * plaintext still needs a source: a `handle` from the claim link / X session
 * enters directly when its hash matches; otherwise the caller confirms.
 */
export async function enterWithPasskey(
  wallet: ObsidionWallet,
  config: WebWalletConfig,
  handle?: string,
): Promise<EnterResult> {
  const tuple = await getOxideTuple(config)
  const accountFactory = requireTupleField(tuple, "accountFactory") as Hex
  const registry = requireTupleField(tuple, "registry") as Hex
  const ensDomain = requireTupleField(tuple, "ensDomain")
  const l1 = createOxideL1Reader(l1Client(config))

  const recovered = await getAuthService().recoverPasskey(undefined, {
    // Single-assertion pubkey recovery: the candidate matching the r1 key
    // onboarding installed on the predicted OxideAccount is the credential's
    // key; any miss (unregistered account, rotated key, RPC hiccup) falls back
    // to the second-assertion path.
    selectPubkey: async (candidates, mskCandidate) => {
      try {
        const account = await l1.predictAccountAddress(
          accountFactory,
          deriveBootstrapKey(mskCandidate).address,
        )
        const onchain = new Set(
          (await l1.getAuthKeys(account)).map((k) =>
            (k.key.qx.slice(2) + k.key.qy.slice(2)).toLowerCase(),
          ),
        )
        const matches = candidates.filter((c) => onchain.has(Buffer.from(c).toString("hex")))
        return matches.length === 1 ? matches[0] : undefined
      } catch {
        return undefined
      }
    },
  })
  const msk = recovered.candidates.first
  if (!msk) throw new Error("the passkey returned no key material — cannot re-derive the account")

  // Reverse lookup: the MSK's bootstrap key CREATE2-predicts the OxideAccount,
  // and the Registry's `users[account]` record proves whether it claimed a tag —
  // ownership is by construction (only this passkey derives that account).
  const predicted = await l1.predictAccountAddress(accountFactory, deriveBootstrapKey(msk).address)
  const user = await l1.getUser(registry, predicted)
  if (/^0x0+$/.test(user.nameHash)) return { entered: false, reason: "unclaimed" }

  const account = await adoptRecoveredAccount(wallet, recovered, msk)
  const claim: EnteredClaim = {
    nameHash: user.nameHash.toLowerCase(),
    address: account.getAddress().toString(),
    ensDomain,
  }
  // Naming the claim: the caller-supplied handle (claim link / X session),
  // verified against the on-chain nameHash — a wrong one confirms manually.
  const matched = handle ? tagMatches(claim, handle) : null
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
