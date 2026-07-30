/**
 * Web glue for the onboarding rails, over shared front-core primitives
 * (`runOxideRegistration`, `resolveTagViaRegistry`, `buildClaimSubscribePayload`).
 * Fresh passkey-account creation is NOT here — that runs through front-core's
 * `useAccount().createAccount`, same as mobile. This module is the residue that
 * can't live in a hook: the gasless L1 NameClaim (account-service), the
 * ClaimFPC-sponsored account-setup subscribe, and the returning-user recovery
 * flows (reuse a passkey for a new tag; fresh-device enter via on-chain lookup).
 *
 * Onboarding's credential is an X session (`signInWithX`), the browser's stand-in for the App Attest
 * a device would carry. Against an `IS_TEST_MODE` account-service the gate accepts anything, so
 * sandbox and the e2e keep using a synthetic keyId and never open a popup.
 */
import { Fr } from "@aztec/aztec.js/fields"
import { NO_FROM } from "@aztec/aztec.js/account"
import { Contract } from "@aztec/aztec.js/contracts"
import { computeSaltedInitializationHash } from "@aztec/stdlib/contract"
import { createPublicClient, http, keccak256, concatHex, toBytes, toHex, type Hex } from "viem"
import { DEFAULT_CONTRACTS, L2_BINDING_MESSAGE_PREFIX } from "@obsidion/core/constants"
import {
  AccountServiceClient,
  AccountStorage,
  createXSession,
  startXSignIn,
  XSessionCredential,
  composeWireNameHash,
  createOxideL1Reader,
  deriveBootstrapKey,
  fetchSignupResolver,
  oxideEnvFromTuple,
  pubkeyToR1KeyArg,
  resolveTagViaRegistry,
  runOxideRegistration,
  startOxideRegistrationSession,
  isTerminalRegistrationPhase,
  type NameClaimResponse,
  type PendingRegistrationRecord,
  type PendingRegistrationStoreLike,
} from "@obsidion/front-core"
import type {
  ObsidionWallet,
  ObsidionAccount,
  AlphaAuthProvider,
  ContractService,
  RecoverPasskeyResult,
} from "@obsidion/sdk"
import {
  buildClaimSubscribePayload,
  computeIntentsOnlySignatureHash,
  padIntentHashes,
} from "@obsidion/sdk"
import { getOxideTuple, requireTupleField } from "../../config/oxideTuple"
import type { WebWalletConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"

/** Tag format shared by every handle input (X handle rules). */
export const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/

export type ClaimStatus = "reserved" | "claimed"

export type EnterResult =
  | { entered: true; handle: string; address: string; account: ObsidionAccount }
  /** The passkey's predicted account has no Registry record — claim first. */
  | { entered: false; reason: "unclaimed" }
  /** Claim found; the plaintext tag is needed to name it (hash-only on-chain). */
  | { entered: false; reason: "confirm"; claim: EnteredClaim; account: ObsidionAccount }

export type FpcStage = "deriving" | "signing" | "proving" | "submitting"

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
  return createPublicClient({ transport: http(config.l1RpcUrl) })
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
 * keep the synthetic keyId. X supplies IDENTITY, never the tag — the tag stays the user's own input,
 * checked on-chain.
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
/** The popup posts its message and immediately closes — give delivery a beat past the close. */
const X_POPUP_CLOSE_GRACE_MS = 1_500

/**
 * Opens X's authorize page in a popup and waits for the callback route to relay the code back. The
 * popup (rather than a full redirect) is what lets onboarding keep its in-memory keys — a redirect
 * would reload the SPA and lose the passkey-derived material mid-flow.
 */
async function awaitXAuthorization(authorizeUrl: string, expectedState: string): Promise<string> {
  const popup = window.open(authorizeUrl, "x-signin", "width=600,height=760")
  if (!popup) throw new Error("the X sign-in popup was blocked — allow popups and try again")

  return new Promise<string>((resolve, reject) => {
    let closeGrace: ReturnType<typeof setTimeout> | undefined
    const settle = (fn: () => void) => {
      window.removeEventListener("message", onMessage)
      clearInterval(closedPoll)
      clearTimeout(timeout)
      clearTimeout(closeGrace)
      fn()
    }
    const onMessage = (event: MessageEvent) => {
      // Same-origin only: the callback route is ours, so anything else is not the popup.
      if (event.origin !== window.location.origin) return
      const data = event.data as { source?: string; code?: string; state?: string; error?: string }
      if (data?.source !== "obsidion-x-callback") return
      if (data.error) return settle(() => reject(new Error(`X sign-in failed: ${data.error}`)))
      if (data.state !== expectedState) {
        return settle(() => reject(new Error("X sign-in state mismatch — start over")))
      }
      if (!data.code) return settle(() => reject(new Error("X sign-in returned no code")))
      settle(() => resolve(data.code!))
    }
    // A user who closes the popup gets an error, not a hang — after a grace
    // period, because the callback posts its message and then closes ITSELF,
    // and delivery may land just after the poll sees the window gone.
    const closedPoll = setInterval(() => {
      if (popup.closed) {
        clearInterval(closedPoll)
        closeGrace = setTimeout(
          () => settle(() => reject(new Error("X sign-in was cancelled"))),
          X_POPUP_CLOSE_GRACE_MS,
        )
      }
    }, 500)
    const timeout = setTimeout(
      () => settle(() => reject(new Error("X sign-in timed out — try again"))),
      X_SIGNIN_TIMEOUT_MS,
    )
    window.addEventListener("message", onMessage)
  })
}

export async function signInWithX(
  prefillHandle: string | undefined,
  config: WebWalletConfig,
): Promise<XSession> {
  if (config.accountServiceTestMode) {
    // Synthetic handle only here — the gate is a pass-through and the e2e
    // needs unique tags per run.
    const handle = (prefillHandle || `web${Date.now().toString(36)}`).toLowerCase()
    return { handle }
  }
  if (!prefillHandle) throw new Error("choose your @tag before signing in")

  const { authorizeUrl, state } = await startXSignIn(config.accountServiceUrl)
  const code = await awaitXAuthorization(authorizeUrl, state)
  return {
    handle: prefillHandle.toLowerCase(),
    credential: await createXSession(config.accountServiceUrl, { code, state }),
  }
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

/**
 * Reuse an EXISTING passkey to derive a stable account (one assertion recovers
 * the MSK) instead of minting a fresh credential — for returning users whose
 * on-chain claim is gone (e.g. a fresh sandbox). Persists + returns the account
 * so the caller seeds `useAccount`'s context and continues the claim.
 */
export async function reusePasskeyAccount(wallet: ObsidionWallet): Promise<OnboardingKeys> {
  const recovered = await getAuthService().recoverPasskey()
  const secretKey = recovered.candidates.first
  if (!secretKey) throw new Error("the passkey returned no key material — cannot reuse it")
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
 * Non-durable stand-in for front-core's `PendingRegistrationStore`, which requires an
 * `EncryptedStorageAdapter` this package does not have yet — the record holds a signed sponsored op,
 * so persisting it in the clear is not an option. Held in module scope so the resume path within one
 * page life sees the session's stamps; a reload drops it, at which point only the server's journal
 * carries the registration (which is exactly what it is for).
 */
function inMemoryPendingStore(): PendingRegistrationStoreLike {
  let record: PendingRegistrationRecord | null = null
  return {
    current: () => (record && !isTerminalRegistrationPhase(record.phase) ? record : null),
    upsert: async (account, patch, fallback) => {
      const base = record ?? (fallback ? { ...fallback, account } : null)
      if (!base) throw new Error(`no pending registration for ${account} and no fallback supplied`)
      record = { ...base, ...patch, account }
      return record
    },
    close: async (account, phase) => {
      record = { ...(record as PendingRegistrationRecord), account, phase }
      return record
    },
  }
}

export async function claimTag(
  handle: string,
  keys: OnboardingKeys,
  config: WebWalletConfig,
  credential?: XSessionCredential,
): Promise<NameClaimResponse> {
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
  }
  // Both flows hand back the NameClaim, because the L2 step still needs it: ClaimFPC verifies it
  // in-circuit to sponsor the account setup. Under the async flow that L2 work now overlaps the L1
  // op instead of queueing behind it.
  const result = config.asyncOnboarding
    ? await startOxideRegistrationSession({ ...deps, pendingStore: inMemoryPendingStore() })
    : await runOxideRegistration(deps)
  if (result.status === "taken") throw new Error(`@${handle} is already taken`)
  if (!result.claim)
    throw new Error("registration resumed without claim artifacts — cannot subscribe")
  return result.claim
}

/** ClaimFPC `subscribe_with_name_claim` carrying the sponsored account-setup batch. */
export async function connectFpc(
  args: {
    wallet: ObsidionWallet
    handle: string
    keys: OnboardingKeys
    claim: NameClaimResponse
    config: WebWalletConfig
    contractService: ContractService
  },
  onStage: (stage: FpcStage) => void,
): Promise<void> {
  const { wallet, handle, keys, claim, config, contractService } = args
  onStage("deriving")

  const address = keys.account.getAddress()
  const tuple = await getOxideTuple(config)
  const ensDomain = requireTupleField(tuple, "ensDomain")

  const fpcAddress = (await contractService.getContractAddress(DEFAULT_CONTRACTS.claimFpc))!
  const fpcArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.claimFpc)
  const fpcInstance = await wallet.node.getContract(fpcAddress)
  if (!fpcInstance) throw new Error(`ClaimFPC not found on-chain at ${fpcAddress}`)
  await wallet.registerContract(fpcInstance, fpcArtifact)

  // The account's ByClass witness (fresh instance — the address is unknowable to the
  // whitelist, its class isn't).
  const userInstance = await wallet.pxe.getContractInstance(address)
  if (!userInstance) throw new Error("user account instance not registered in PXE")
  const accountWitness = {
    classId: userInstance.originalContractClassId,
    saltedInitializationHash: await computeSaltedInitializationHash(userInstance),
    publicKeys: userInstance.publicKeys.toNoirStruct() as never,
  }

  onStage("signing")
  // No execution intents — the batch is setup-only; ONE WebAuthn assertion over the
  // intents-only hash (all-zero padded) both enables the key and authorizes the batch.
  const combinedAuthWitness = await keys.authProvider.createAuthWit(
    await computeIntentsOnlySignatureHash([]),
  )
  const accountArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.obsidionAccountAlpha,
  )
  const pub = Buffer.from(keys.pubkeyHex.replace(/^0x/, ""), "hex")
  const setupCall = (
    await Contract.at(address, accountArtifact, wallet).methods.entrypoint_setup_intents_only!(
      padIntentHashes([]),
      Array.from(pub.subarray(0, 32)),
      Array.from(pub.subarray(32, 64)),
    ).request()
  ).calls[0]!

  // The eligibility witness: the REAL NameClaim from account-service + the bootstrap
  // key's L2 binding signature (never leaves this device).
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
  const nameHash = composeWireNameHash(handle, ensDomain)

  const payload = await buildClaimSubscribePayload({
    fpcAddress,
    fpcArtifact,
    user: address,
    innerCalls: [setupCall],
    classWitnesses: [accountWitness],
    intentHashes: [],
    combinedAuthWitness,
    claim: {
      nameHash: toBytes(nameHash),
      nonce: bigintTo32(BigInt(claim.nonce)),
      deadline: bigintTo32(BigInt(claim.deadline)),
      claimSig: toBytes(claim.signature).slice(0, 64),
      bootstrapPubKeyX: bootstrapPub.slice(1, 33),
      bootstrapPubKeyY: bootstrapPub.slice(33, 65),
      bindingSig: toBytes(bindingSig).slice(0, 64),
    },
  })

  onStage("proving")
  await wallet.sendTx(payload, {
    from: NO_FROM,
    sendMessagesAs: address,
    additionalScopes: [fpcAddress, address],
  })
  onStage("submitting")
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
  if (handle && tagMatches(claim, handle)) {
    return { entered: true, handle, address: claim.address, account }
  }
  return { entered: false, reason: "confirm", claim, account }
}

export function tagMatches(entered: EnteredClaim, handle: string): boolean {
  return composeWireNameHash(handle, entered.ensDomain).toLowerCase() === entered.nameHash
}

export function confirmTag(
  entered: EnteredClaim,
  handle: string,
): { handle: string; address: string } {
  if (!tagMatches(entered, handle))
    throw new Error(`@${handle} is not the tag this passkey claimed`)
  return { handle, address: entered.address }
}
