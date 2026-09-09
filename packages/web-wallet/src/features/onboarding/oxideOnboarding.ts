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
import { keccak256, concatHex, toBytes, toHex, type Hex } from "viem"
import type { PrivateKeyAccount } from "viem/accounts"
import { L2_BINDING_MESSAGE_PREFIX } from "@obsidion/core/constants"
import { isAllZeroHex } from "@obsidion/core/oxide"
import {
  AccountServiceClient,
  AccountStorage,
  composeWireNameHash,
  matchWireNameHash,
  createOxideL1Reader,
  createRegistrationSipaDeriver,
  deriveBootstrapKey,
  pubkeyToR1KeyArg,
  resolveOxideAccountFactory,
  startOxideRegistrationSession,
  type BootstrapKeyProvider,
  type NameClaimResponse,
  type OxideRegistrationSessionDeps,
  type OxideRegistrationStage,
  type OxideSignDeps,
  type RegistrationBroadcaster,
} from "@obsidion/front-core"
import { SANDBOX_REGISTRATION_BENEFICIARY_ID } from "@obsidion/core/constants"
import { makeRegistrationDepositSeeder } from "./registrationDepositSeed"
import { readRegistrationAmounts, resolveBeneficiary } from "./registrationTerms"
import { getPendingStore } from "./webRegistration"
import { createWebRegistrationBroadcaster } from "./webRegistrationBroadcast"
import {
  ContractService,
  type ObsidionWallet,
  type ObsidionAccount,
  type AlphaAuthProvider,
  type NameClaimWitness,
  type OxideAccountBinding,
  type RecoverPasskeyResult,
} from "@obsidion/sdk"
import {
  getOxideTuple,
  l1PublicClient,
  oxideEnvFor,
  requireTupleField,
} from "../../config/oxideTuple"
import type { WebWalletConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { usertagFor } from "../../platform/auth/WebPasskeyIdentityMap"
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
  | { entered: false; reason: "unclaimed"; account: ObsidionAccount; bootstrap: PrivateKeyAccount }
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

export async function getClaimStatus(handle: string): Promise<ClaimStatus> {
  const resolution = await resolveTagForCommit(handle)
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
/**
 * What a hand-off can tell the wallet about an existing passkey so entering is a single prompt:
 * the credential to assert with, and its public key (raw 64-byte `x||y`, hex), which saves the
 * second assertion that would otherwise recover it. Both are checked against the signature; a
 * hint that does not match throws rather than selecting a key.
 */
export interface PasskeyHints {
  credentialId?: string
  pubkeyHex?: string
}

export async function reusePasskeyAccount(
  wallet: ObsidionWallet,
  expectedL2Address?: string,
  hints?: PasskeyHints,
): Promise<OnboardingKeys> {
  const recovered =
    hints?.credentialId && hints.pubkeyHex
      ? await getAuthService().adoptKnownPasskey({
          credentialId: hints.credentialId,
          pubkeyHex: hints.pubkeyHex,
        })
      : await getAuthService().recoverPasskey(hints?.credentialId)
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
    ...(config.accountServiceTestMode
      ? { testMode: true }
      : { bootstrapProvider: bootstrapProviderFor(keys.secretKey) }),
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

export async function claimTag(
  handle: string,
  keys: OnboardingKeys,
  config: WebWalletConfig,
  wallet?: ObsidionWallet,
  onStage?: (stage: OxideRegistrationStage) => void,
): Promise<ClaimTagOutcome> {
  const deps = await registrationSessionDeps(handle, keys, config, wallet, onStage)
  const result = await startOxideRegistrationSession(deps)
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

/** The R1 pubkey halves `entrypoint_setup_intents_only` takes. */
export function setupPubkeyHalves(pubkeyHex: string): { x: number[]; y: number[] } {
  const pub = Buffer.from(pubkeyHex.replace(/^0x/, ""), "hex")
  return { x: Array.from(pub.subarray(0, 32)), y: Array.from(pub.subarray(32, 64)) }
}

/**
 * Returning user, passkey-first: assert the passkey, re-derive the MSK, and
 * reverse-look the claim up on the L1 NameRegistry (`nameOf[predicted account]`).
 * A found claim re-registers the account and rebuilds the local records a
 * browser-data wipe destroyed. Only the tag's HASH lives on-chain, so the
 * plaintext still needs a source: a `handle` from the claim link
 * enters directly when its hash matches; otherwise the caller confirms.
 */
export async function enterWithPasskey(
  wallet: ObsidionWallet,
  config: WebWalletConfig,
  handle?: string,
): Promise<EnterResult> {
  const tuple = await getOxideTuple(config)
  const accountFactory = resolveOxideAccountFactory({ tuple })
  const registry = requireTupleField(tuple, "registry") as Hex
  const ensDomain = requireTupleField(tuple, "ensDomain")
  const l1 = createOxideL1Reader(l1PublicClient(config))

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
  // Read before `adoptRecoveredAccount` rewrites the credential's breadcrumb.
  const remembered = usertagFor(config.rpId, recovered.credentialId)

  // Reverse lookup: the MSK's bootstrap key CREATE2-predicts the OxideAccount,
  // and the NameRegistry's `nameOf[account]` proves whether it claimed a tag —
  // ownership is by construction (only this passkey derives that account).
  const predicted = await l1.predictAccountAddress(accountFactory, deriveBootstrapKey(msk).address)
  const nameHash = await l1.readNameOf(registry, predicted)
  if (isAllZeroHex(nameHash)) {
    const unclaimed = await adoptRecoveredAccount(wallet, recovered, msk)
    return {
      entered: false,
      reason: "unclaimed",
      account: unclaimed,
      bootstrap: deriveBootstrapKey(msk),
    }
  }

  const account = await adoptRecoveredAccount(wallet, recovered, msk)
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
