/**
 * The onboarding rails: `claimTag`, which runs `claimWith` over the build's asks, account service, chain reads and ticket, and the returning-user recovery
 * flows (reuse a passkey for a new tag; fresh-device enter via on-chain lookup). Fresh
 * passkey-account creation runs through front-core's `createAccount`.
 *
 * Onboarding's account-service gate accepts a synthetic keyId against an `IS_TEST_MODE`
 * deployment (sandbox, the e2e); a real deployment still needs a credential provider wired
 * into `claimTag`'s `AccountServiceClient` before its gated routes will pass.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { bytesToHex, type Address, type Hex } from "viem"
import type { PrivateKeyAccount } from "viem/accounts"
import {
  answeringKey,
  activeWithdrawalFee,
  type AccountPasskeys,
  type AnchorTier,
  type BackupSignInFacts,
  type BeginRecoveryResult,
  claimedTag,
  collectingDeriver,
  composeWireNameHash,
  deriveBootstrapKey,
  generationAddresses,
  generationFactories,
  isUnsettled,
  judgedMismatch,
  type MismatchVerdict,
  type Observation,
  envelopeSlot,
  installedCredentials,
  installedPasskeyOf,
  credentialIdToMetadata,
  type InstalledPasskey,
  type RecoveryLogs,
  pointerUnder,
  recordUnder,
  type OnboardingKeys,
  type Page,
  type KeyedSession,
  type PageChainCore,
  type PageIdentityConfig,
  type RegistrationConfig,
  type PendingRegistrationRecord,
  type ReadonlyStore,
  type RecoverResult,
  type RegistrationPage,
  type RegistrationRoute,
  requireTupleField,
  type Session,
  signIn,
  type SignInAuth,
  type SignInChain,
  type SignInStep,
  type SignupStash,
  type TicketDeviceKeys,
  type TicketSignupStash,
  type UnsettledRecovery,
  enterTiers,
  type WalletPlatform,
  accountServiceFor,
  registerOxideToken,
  registrationSessionDeps,
  restoreRecordedRegistration,
  within,
} from "@obsidion/front-core/headless"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  backupKeyEntry,
  predictAccountAddressLocally,
  type AccountRecord,
  type ContractService,
  type ObsidionWallet,
  type ObsidionAccount,
} from "@obsidion/sdk"
import type { AskRules } from "../../registration/registrationAsk"
import { lookupPasskeyByTag, type PasskeyByTagLookup, type TagPage } from "./findPasskeyByTag"
import type { RegistrationPayloads } from "../broadcasts/registrationExecutor"
import { gateCancelled, type AttemptGate, isGateCancelled } from "../identity/ceremonyGate"
import { markMovedAccount, movedAccount, type MovedAccount } from "../identity/movedAccount"
import {
  adoptRecoveredAccount,
  attemptFrom,
  ceremonyPath,
  deriveAddressWith,
  keySetOf,
  pageReloads,
  recordedFacts,
  resolveKeySource,
  settleRecovery,
  type AdoptedKey,
  type CeremonyRequest,
  type InstalledKey,
  type RecoveryRecord,
  type SignInDeps,
  type SignInScope,
} from "../identity/passkeyAccount"
import { attributeInboundInvite } from "../invite/inboundInvite"
import type { PreparedTicket } from "./goldenTicket"
import { redeemStashedLinkTicket } from "./linkTicket"
import type { LinkDeposit } from "../../paylink/linkDeposit"
import {
  claimWith,
  redeemLinkedGoldenTicket,
  type ClaimDeps,
  type ClaimTagOutcome,
  type EnteredClaim,
  type SignupStage,
} from "./tagClaim"

/**
 * The session a sign-in or a claim runs in: the engine's session with the parts its front composes,
 * which are the sign-in auth service, the device's store, the tab's signup, the registration's
 * recovery and payloads and the tag a reservation confirms, over a page that holds its prepared
 * ticket.
 */
export type SignInSession = Session & {
  auth: SignInAuth & KeyedSession["auth"]
  device: ReadonlyStore<TicketDeviceKeys & { passkeyMap: string | null }>
  sessionLock<T>(run: () => Promise<T>): Promise<T>
  signup: Pick<SignupStash, "grantToken">
  registrationRecovery: ClaimDeps["recovery"]
  registrationPayloads: RegistrationPayloads
  confirmTag(record: PendingRegistrationRecord): Promise<void>
  page: SignInPage
}

/** The page a sign-in and a claim run on: its registration reads, clock, platform and prepared ticket. */
export type SignInPage = RegistrationPage &
  Pick<
    Page,
    | "platform"
    | "now"
    | "oxideGenerations"
    | "query"
    | "readAuthKeys"
    | "readInstalledPasskeyKey"
    | "recoveryLogs"
    | "registrationTurn"
  > & {
    config: Pick<PageIdentityConfig, "rpId">
    chain: Pick<PageChainCore, "resolveTag"> & Parameters<typeof activeWithdrawalFee>[0]
    preparedTicket: PreparedTicket
  }

/** The session a passkey sign-in starts in: its auth is the front's sign-in auth service. */
export type PasskeySignInScope = SignInScope & Pick<SignInSession, "auth" | "device" | "page">

/** What a passkey sign-in takes: `SignInDeps` over the page's session holder. */
export type PasskeySignIn = SignInDeps<SignInSession, PasskeySignInScope>

export type EnterResult =
  | {
      entered: true
      handle: string
      address: string
      account: ObsidionAccount
      /** Whether the session the account was saved under is still this page's: a sign-out or a
       *  newer commit since ends it, and nothing after installs the account. */
      held: () => boolean
    }
  /** The passkey's predicted account has no Registry record: a nameless account, or onboarding
   *  died before the claim. The caller decides — nameless re-entry needs the recovered account
   *  and the bootstrap key for the admission check. */
  | {
      entered: false
      reason: "unclaimed"
      account: ObsidionAccount
      held: () => boolean
      /** The session the sign-in's commit made current. */
      session: SignInSession
      bootstrap: PrivateKeyAccount
      /** The wire domain a claimed tag hashes under, to name a reservation the caller finds. */
      ensDomain: string
      /** The tag this credential claimed on this browser; tried before `userHandle`. */
      usertag?: string
      /** The name the passkey carries, to name that reservation without asking. */
      userHandle?: string
      /** The tag the account record sealed under the master key names: its registration's. */
      recordTag?: string
      /** The open registration that record names, restored on this browser: the sign-in enters the
       *  wallet as its signup did, on its deposit unless a link pays it, and nothing claims the tag
       *  again. */
      restored?: PendingRegistrationRecord
    }
  /** Claim found; the plaintext tag is needed to name it (hash-only on-chain). */
  | {
      entered: false
      reason: "confirm"
      claim: EnteredClaim
      account: ObsidionAccount
      held: () => boolean
    }
  /** A `cacheOnly` entry that no ceremony-free source answered: nothing was asked or written. */
  | { entered: false; reason: "ceremony-required" }
  /** No anchor named either candidate key. Nothing was committed or written. Under a credential
   *  hint the result also says which credential answered and what each candidate derived, or that
   *  this browser's own record for the credential no longer reproduces from the passkey, so the
   *  caller can name the failure. */
  | {
      entered: false
      reason: "unknown"
      credentialId?: string
      /** The settled signing key, so a tag diagnosis can match this attempt against the account. */
      pubkey?: string
      addresses?: string[]
      /** Which device answered and its class, for the screen's diagnosis. */
      observed?: Observation
      storedAddressMismatch?: boolean
      /** Present only when a record was mismatched: a certain wrong key here, or the weaker miss. */
      verdict?: MismatchVerdict
      /** The retired-rollup list failed to load, so no account was ruled out. */
      catalogIncomplete?: boolean
    }

/**
 * The passkey's account holds more keys than the sign-in could read, so its address cannot be
 * derived; the tag-first sign-in reads the set in full.
 */
const setUnread = () =>
  new WalletError(
    "passkey.setUnread",
    "This passkey's account has more passkeys than this sign-in could read. Sign in with your @tag.",
  )

/** How long a sign-in waits for the L1 accounts to name the passkey's key before asking the passkey again. */
const INSTALLED_KEY_BUDGET_MS = 5_000

/** How long a sign-in waits for the account its passkey's user handle names before asking again. */
const BACKUP_LOOKUP_BUDGET_MS = 5_000

type BudgetOutcome<T> =
  | { kind: "value"; value: T }
  | { kind: "timeout" }
  | { kind: "read-failed"; error: unknown }
  | { kind: "cancelled" }

/**
 * `read` bounded by `ms` and by every signal in `cancels`. Whatever ends the wait also aborts the
 * signal `read` was given, so it starts no further step, and releases its listeners.
 */
async function withinBudget<T>(
  read: (stop: AbortSignal) => Promise<T>,
  ms: number,
  cancels: readonly AbortSignal[],
): Promise<BudgetOutcome<T>> {
  if (cancels.some((signal) => signal.aborted)) return { kind: "cancelled" }
  const stop = new AbortController()
  const onAbort = () => stop.abort()
  for (const signal of cancels) signal.addEventListener("abort", onAbort, { once: true })
  const answered = read(stop.signal).then(
    (value): BudgetOutcome<T> => ({ kind: "value", value }),
    (error): BudgetOutcome<T> => ({ kind: "read-failed", error }),
  )
  try {
    return await within(answered, "installed key", { ms, signal: stop.signal })
  } catch (error) {
    // `within` ends the wait itself only on the budget or a cancel.
    return error instanceof WalletError && error.code === "timeout"
      ? { kind: "timeout" }
      : { kind: "cancelled" }
  } finally {
    for (const signal of cancels) signal.removeEventListener("abort", onAbort)
    stop.abort()
  }
}

/**
 * The backup key of the account the passkey's user handle names, settled and its envelope opened
 * from the one assertion. Undefined when the name reads no account that installed this credential
 * as a backup, the read fails, times out or is cancelled, or that account refuses the assertion (its
 * envelope does not open, or its key is not the signature's): the sign-in goes on as a root's. A
 * cancel is reported by the caller's own check, and any other error ends the attempt.
 */
async function backupNamedByHandle(
  recovered: UnsettledRecovery,
  userHandle: string,
  lookup: (tag: string) => Promise<PasskeyByTagLookup>,
  cancels: readonly AbortSignal[],
): Promise<RecoverResult | undefined> {
  const outcome = await withinBudget(() => lookup(userHandle), BACKUP_LOOKUP_BUDGET_MS, cancels)
  if (outcome.kind === "timeout" || outcome.kind === "read-failed") {
    console.warn(
      `[oxideOnboarding] backup by user handle: ${outcome.kind}; asking the passkey again`,
    )
  }
  if (outcome.kind !== "value") return undefined
  const found = outcome.value
  if (found.kind !== "resolved") return undefined
  if (answeringKey(found.keys, recovered.credentialId)?.by !== "hash") return undefined
  const { account, l2Address, keys } = found
  return adoptedUnlessRefused(recovered, { account, l2Address, keys }, "backup by user handle")
}

/**
 * `recovered` settled on `account`, or undefined when the account refuses the assertion: its
 * envelope does not open, or its key is not the signature's. Any other error ends the attempt.
 */
async function adoptedUnlessRefused(
  recovered: UnsettledRecovery,
  account: AccountPasskeys,
  source: string,
): Promise<RecoverResult | undefined> {
  try {
    return await recovered.adopt(account)
  } catch (err) {
    const refusal =
      err instanceof WalletError && err.code === "passkey.envelopeUnopened"
        ? "envelope"
        : err instanceof WalletError && err.code === "passkey.hintedKeyMismatch"
        ? "key-mismatch"
        : undefined
    if (!refusal) throw err
    console.warn(`[oxideOnboarding] ${source}: ${refusal} refused; asking the passkey again`)
    return undefined
  }
}

/** How long a sign-in waits for the recovery entries before asking the passkey again. */
const RECOVERY_READ_BUDGET_MS = 5_000

const candidateKeys = (recovered: Pick<UnsettledRecovery, "candidates">): Fr[] =>
  [recovered.candidates.first, recovered.candidates.second].filter(
    (msk): msk is Fr => msk !== undefined,
  )

const normalKey = (hex: string) => hex.replace(/^0x/i, "").toLowerCase()

const installedKeys = (record: AccountRecord): InstalledPasskey[] =>
  record.keys.map(installedPasskeyOf).filter((key): key is InstalledPasskey => key !== undefined)

/**
 * The key and key set that the account record sealed under one of `recovered`'s master keys names,
 * for a passkey L1 does not hold yet: the registration broadcast writes the record before the
 * sweep installs the keys. Undefined when no record names exactly one of the signature's keys.
 */
async function recordedKeyFor(
  recovered: UnsettledRecovery,
  logs: RecoveryLogs,
  signal?: AbortSignal,
): Promise<InstalledKey | undefined> {
  const wanted = new Set(recovered.pubkeyCandidates.map(normalKey))
  for (const msk of candidateKeys(recovered)) {
    const record = await recordUnder(logs, msk, signal)
    if (!record) continue
    const passkeys = [...new Set(installedKeys(record).map((key) => key.pubkeyHex))]
    const matched = passkeys.filter((hex) => wanted.has(hex))
    if (matched.length === 1) return { pubkeyHex: matched[0]!, passkeys }
  }
  return undefined
}

/**
 * A backup passkey L1 does not hold yet, settled through the pointer its broadcast wrote under the
 * passkey's own candidate: the pointer names the account, the envelope and the backup's key, the
 * envelope opens the master key, and the account record that key sealed names the whole set.
 * Undefined when no pointer names one of the signature's keys, no record completes the set, or the
 * account refuses the assertion.
 */
async function backupFromPointer(
  recovered: UnsettledRecovery,
  logs: RecoveryLogs,
  signal?: AbortSignal,
): Promise<RecoverResult | undefined> {
  const wanted = new Set(recovered.pubkeyCandidates.map(normalKey))
  for (const candidate of candidateKeys(recovered)) {
    const pointer = await pointerUnder(logs, candidate, signal)
    if (!pointer) continue
    const backup = installedPasskeyOf(
      backupKeyEntry({
        pubkey: pointer.key,
        credentialId: credentialIdToMetadata(recovered.credentialId),
        envelope: pointer.envelope,
      }),
    )
    if (!backup || !wanted.has(backup.pubkeyHex)) continue
    const source = "backup by recovery pointer"
    const opened = await adoptedUnlessRefused(
      recovered,
      { account: pointer.account, keys: [backup] },
      source,
    )
    const msk = opened && candidateKeys(opened)[0]
    const record = msk && (await recordUnder(logs, msk, signal))
    if (!record) return undefined
    return adoptedUnlessRefused(
      recovered,
      { account: pointer.account, keys: installedKeys(record) },
      source,
    )
  }
  return undefined
}

/**
 * `read` within the recovery budget, given the signal that budget and `cancels` end; undefined,
 * with the reason logged, when it does not answer.
 */
async function recoveryWithinBudget<T>(
  read: (stop: AbortSignal) => Promise<T | undefined>,
  source: string,
  cancels: readonly AbortSignal[],
): Promise<T | undefined> {
  const outcome = await withinBudget(read, RECOVERY_READ_BUDGET_MS, cancels)
  if (outcome.kind === "value") return outcome.value
  if (outcome.kind === "timeout" || outcome.kind === "read-failed") {
    console.warn(`[oxideOnboarding] ${source}: ${outcome.kind}; asking the passkey again`)
  }
  return undefined
}

/**
 * The account record sealed under `msk`, read within the recovery budget and ended by any of
 * `cancels`. A read that does not answer rejects, so an anchor that cannot answer never reads as
 * absent.
 */
async function recordWithinBudget(
  logs: RecoveryLogs,
  msk: Fr,
  cancels: readonly AbortSignal[],
): Promise<AccountRecord | undefined> {
  const outcome = await withinBudget(
    (stop) => recordUnder(logs, msk, stop),
    RECOVERY_READ_BUDGET_MS,
    cancels,
  )
  if (outcome.kind === "value") return outcome.value
  if (outcome.kind === "read-failed") throw outcome.error
  if (outcome.kind === "cancelled") throw gateCancelled()
  throw new WalletError("timeout", `account record timed out after ${RECOVERY_READ_BUDGET_MS}ms`)
}

/** Where `record` says the passkey holding `pubkeyHex` lives, when its writer recorded it. */
const factsIn = (record: AccountRecord, pubkeyHex: string) =>
  record.keys.find((entry) => installedPasskeyOf(entry)?.pubkeyHex === normalKey(pubkeyHex))?.facts

/**
 * This browser's records of the other passkeys `record` installs in the account's `set`, with where
 * the record says each lives. Each backup is kept as the browser that made it keeps it: a
 * registration resumed from here installs each beside the root, as the address `set` derives was.
 * The root is kept with no PRF slot, which its first unlock here finds. The answering credential
 * keeps the record its sign-in writes.
 */
function recordedPasskeys(
  record: AccountRecord,
  set: readonly string[],
  answering: string,
  owner: Address,
  l2Address: string,
): RecoveryRecord[] {
  const keys = new Set(set.map(normalKey))
  return installedCredentials(installedKeys(record)).flatMap(
    ({ credentialId, backup, key }): RecoveryRecord[] => {
      if (credentialId === answering || !keys.has(key.pubkeyHex)) return []
      const kept = {
        credentialId,
        l2Address,
        pubkey: key.pubkeyHex,
        passkeySet: set,
        ...recordedFacts(factsIn(record, key.pubkeyHex)),
      }
      if (!backup) return [{ ...kept, isMskRoot: true }]
      if (key.parsed.kind !== "envelope-prefixed") return []
      return [
        {
          ...kept,
          prfSlot: envelopeSlot(key.parsed.envelope),
          isMskRoot: false,
          backup: { account: owner, envelope: bytesToHex(key.parsed.envelope) },
        },
      ]
    },
  )
}

/**
 * The key the L1 accounts of `recovered`'s master keys installed, when they name exactly one of its
 * two possible keys within the budget, with that account's whole key set; `"none"` when none does,
 * and `"unread"` when the read times out or fails, and the passkey is asked again. Several holding
 * accounts end the attempt as ambiguous, and a holding account whose set could not be read in full
 * ends it as unread, both before any second prompt. A cancel is reported by the caller's own check.
 */
async function installedKeyFor(
  recovered: UnsettledRecovery,
  page: Pick<Page, "readInstalledPasskeyKey">,
  registry: Hex,
  accountFactories: readonly Hex[],
  cancels: readonly AbortSignal[],
): Promise<InstalledKey | "none" | "unread"> {
  const masterKeys = [recovered.candidates.first, recovered.candidates.second].filter(
    (msk): msk is Fr => msk !== undefined,
  )
  const outcome = await withinBudget(
    (stop) =>
      page.readInstalledPasskeyKey(masterKeys, recovered.pubkeyCandidates, {
        registry,
        accountFactories,
        stop,
      }),
    INSTALLED_KEY_BUDGET_MS,
    cancels,
  )
  if (outcome.kind === "value") {
    const read = outcome.value
    if (read.kind === "found") return { pubkeyHex: read.pubkeyHex, passkeys: read.passkeys }
    if (read.kind === "ambiguous") throw new WalletError("passkey.ambiguous")
    if (read.kind === "incomplete") throw setUnread()
    return "none"
  }
  // The error's text can carry the RPC URL, so only its class is logged.
  if (outcome.kind === "timeout") {
    console.warn("[oxideOnboarding] installed passkey key: timeout; asking the passkey again")
  } else if (outcome.kind === "read-failed") {
    const name = outcome.error instanceof Error ? outcome.error.name : "unknown"
    console.warn(
      `[oxideOnboarding] installed passkey key: read-failed (${name}); asking the passkey again`,
    )
  }
  return "unread"
}

/**
 * What a sign-in is pinned to: a tag's account and its keys, a credential this browser remembers,
 * or the credentials a tag's credential list names before any account holds the tag.
 * `chosen`: the user picked this credential among its account's keys.
 */
export type SignInHints =
  | AccountPasskeys
  | { credentialId: string; chosen?: boolean }
  | { credentialIds: readonly string[] }

const isAccountHints = (hints: SignInHints): hints is AccountPasskeys => "keys" in hints

/**
 * The request a sign-in makes: pinned to the hinted account or credential on any posture, else
 * discoverable on a laptop (its own account chooser lists whatever holds the passkey — this
 * computer, a phone, a key) or for the chooser, else the phone's own pin straight to the biometric.
 */
function signInRequest(
  passkey: Pick<WalletPlatform["passkey"], "onLaptop">,
  options: { chooser?: boolean; hints?: SignInHints; phone?: boolean },
): CeremonyRequest | undefined {
  const phone = options.phone ? { phone: true } : {}
  if (options.hints) {
    if (isAccountHints(options.hints)) return { account: options.hints, ...phone }
    if ("credentialIds" in options.hints) {
      return { credentialIds: options.hints.credentialIds, ...phone }
    }
    const { credentialId, chosen } = options.hints
    return { credentialId, ...(chosen ? { chosen } : {}), ...phone }
  }
  if (options.chooser || passkey.onLaptop()) {
    return { discover: true, ...(options.chooser ? { chooser: true } : {}), ...phone }
  }
  return undefined
}

/**
 * A sign-in's key material, or undefined for a `cacheOnly` call that no ceremony-free source
 * answered. The key source is resolved once, and `cacheOnly` is judged on that one resolution,
 * where a ceremony would otherwise start — so a source that changes under the call can never reach
 * the gate. A hinted key the signature does not carry is the mismatch refusal; every other failure
 * keeps its class.
 */
async function enterKeyMaterial(
  platform: Pick<WalletPlatform, "passkey" | "errors">,
  options: {
    auth: SignInAuth
    gate: AttemptGate
    chooser?: boolean
    phone?: boolean
    hints?: SignInHints
    signal?: AbortSignal
    cacheOnly?: boolean
    restoreCache?: boolean
    own?: unknown
  },
): Promise<{ recovered: BeginRecoveryResult; attempt?: AbortSignal } | undefined> {
  const request = signInRequest(platform.passkey, options)
  try {
    const source = await resolveKeySource(options.auth, request, { restore: options.restoreCache })
    if (source.kind !== "ceremony-required") {
      return { recovered: source.result, attempt: options.signal }
    }
    if (options.cacheOnly) return undefined
    return await ceremonyPath(
      options.auth,
      source.request,
      options.gate,
      options.signal,
      options.own,
    )
  } catch (err) {
    if (err instanceof WalletError && err.code === "passkey.hintedKeyMismatch") {
      throw platform.errors.passkeyMismatch()
    }
    throw err
  }
}

/** The session a claim registers in. */
export type ClaimSession = Pick<
  SignInSession,
  | "registrations"
  | "sipaDeposits"
  | "nameClaims"
  | "registrationRecovery"
  | "registrationPayloads"
  | "accountRecord"
  | "signup"
  | "database"
  | "device"
  | "page"
  | "contractService"
>

/** `claimWith` over this browser's account service, chain reads and ticket, under the build's asks. */
export function claimTag(
  rules: AskRules,
  session: ClaimSession,
  handle: string,
  keys: OnboardingKeys,
  config: Pick<RegistrationConfig, "accountServiceUrl" | "accountServiceTestMode">,
  wallet: ObsidionWallet,
  onStage?: (stage: SignupStage) => void,
  requireEarnedQuote = false,
  refundedRecord?: PendingRegistrationRecord,
  replacedRecord?: PendingRegistrationRecord,
  ticket: TicketSignupStash | null = null,
  linkDeposit?: LinkDeposit,
  route?: RegistrationRoute,
): Promise<ClaimTagOutcome> {
  const deps: ClaimDeps = {
    rules,
    registrations: session.registrations,
    nameClaims: session.nameClaims,
    recovery: session.registrationRecovery,
    payloads: session.registrationPayloads,
    sessionDeps: async (stage) => {
      // Settled before anything registers: account-service refuses an invitee who already is.
      await attributeInboundInvite(
        session.page.platform.storage.deviceStash,
        accountServiceFor(config, keys, session.page.now),
        session.page.now(),
      )
      return registrationSessionDeps(handle, keys, session.page, wallet.networkId, session, stage)
    },
    redeemTicket: async (onProving) => {
      const golden = await redeemLinkedGoldenTicket(
        session,
        keys,
        config,
        wallet,
        ticket,
        onProving,
      )
      if (golden !== "none") return golden
      return redeemStashedLinkTicket(
        session.page.platform.storage.tabStash,
        accountServiceFor(config, keys, session.page.now),
        keys,
      )
    },
    withdrawalFee: () => activeWithdrawalFee(session.page.chain),
  }
  const request = { handle, keys, onStage, requireEarnedQuote, refundedRecord, replacedRecord }
  return claimWith(deps, { ...request, ticket, linkDeposit, route })
}

/** A claim on a chosen name over the registration still owed its deposit, under the build's asks. */
export const claimChosenName =
  (rules: AskRules) =>
  (session: ClaimSession, wallet: ObsidionWallet, earned: boolean, route: RegistrationRoute) =>
  (tag: string, keys: OnboardingKeys, replaced: PendingRegistrationRecord) =>
    claimTag(
      rules,
      session,
      tag,
      keys,
      session.page.config,
      wallet,
      undefined,
      earned,
      undefined,
      replaced,
      null,
      undefined,
      route,
    )

/** What a passkey sign-in reads of the page. */
type EnterPage = RegistrationPage &
  Pick<
    SignInPage,
    "config" | "oxideGenerations" | "readAuthKeys" | "readInstalledPasskeyKey" | "recoveryLogs"
  > & {
    platform: Pick<WalletPlatform, "passkey" | "errors" | "identityMap" | "telemetry">
  } & Pick<TagPage, "chain"> &
  Pick<Page, "now">

/**
 * Returning user, passkey-first: assert the passkey, settle its signing key (the key the L1 account
 * installed at registration, when it names one; otherwise a second assertion), derive both
 * candidate master keys, and let the anchors say which one is the account — this browser's record
 * if it has one, else the outside records in `enterTiers`. A resolved claim
 * re-registers the account and rebuilds the local records a browser-data wipe destroyed. Only the
 * tag's HASH lives on-chain, so the plaintext still needs a source: a `handle` from the claim
 * link enters directly when its hash matches; otherwise the caller confirms. No anchor →
 * `unknown`, with nothing committed or written.
 *
 * `hints` names either a remembered credential, which pins the ceremony to it on any posture, or
 * the tag's L1 account with its keys: the sheet is then held to the credential ids the keys name
 * (a root's raw id, a backup's id behind its envelope). Either way the answering key is checked
 * against the signature, never trusted, and the anchors decide as always. `strictTag` (implied by
 * `hints`) lets only `handle` name the claim.
 * `cacheOnly` enters from a ceremony-free source or reports `ceremony-required` before any gate or
 * prompt; `restoreCache: false` keeps a tap-driven entry from starting the cache proof on its way to
 * the prompt. `signal` is the caller's cancel: with the gate's attempt it is checked before the
 * prompt, after the anchors, after the name read, and before every write, so nothing is committed
 * after a cancel.
 */
export async function enterWithPasskey(
  wallet: ObsidionWallet,
  page: EnterPage,
  handle: string | undefined,
  options: {
    signIn: PasskeySignIn
    contractService: ContractService
    tiers?: AnchorTier[]
    grantToken?: string
    gate: AttemptGate
    chooser?: boolean
    /** Steer a laptop's prompt to the phone, the wrong-key card's way on. */
    phone?: boolean
    hints?: SignInHints
    strictTag?: boolean
    /** The name an earlier document's sign-in carried through its reload; tried after the passkey's. */
    named?: string
    signal?: AbortSignal
    cacheOnly?: boolean
    restoreCache?: boolean
    /** The attempt this sign-in runs as, so its requests are reported as that attempt's. */
    own?: unknown
    /** Reads a tag's installed keys; a backup's user handle names its account through it. */
    lookup?: (tag: string) => Promise<PasskeyByTagLookup>
  },
): Promise<EnterResult> {
  // Set once a backup passkey's envelope opened: every end after that is this backup sign-in's.
  const backup: { facts?: BackupSignInFacts } = {}
  const { telemetry } = page.platform
  try {
    const result = await enterOnce(wallet, page, handle, options, backup)
    if (backup.facts && !result.entered && result.reason === "unknown") {
      telemetry.backupSignIn("failed", backup.facts)
    }
    return result
  } catch (err) {
    if (backup.facts) {
      const outcome = isGateCancelled(err)
        ? "cancelled"
        : page.platform.passkey.backupPasskeyOutcomeFor(err)
      telemetry.backupSignIn(outcome, backup.facts)
    }
    throw err
  }
}

async function enterOnce(
  wallet: ObsidionWallet,
  page: EnterPage,
  handle: string | undefined,
  options: Parameters<typeof enterWithPasskey>[3],
  backup: { facts?: BackupSignInFacts },
): Promise<EnterResult> {
  const { config, platform } = page
  const tuple = await page.chain.oxideTuple.read()
  const ensDomain = requireTupleField(tuple, "ensDomain")
  const strict = options.strictTag || options.hints !== undefined
  // Started before the prompt, so the assertion still opens inside the click's activation window,
  // and awaited before the first account prediction.
  const generationsRead = page.oxideGenerations(wallet, options.contractService)
  void bestEffort("unknown", generationsRead)

  const { auth } = options.signIn.session
  const material = await enterKeyMaterial(platform, { ...options, auth })
  if (!material) return { entered: false, reason: "ceremony-required" }
  const { recovered: begun, attempt } = material
  // A settled key's backup envelope is already open.
  if (!isUnsettled(begun)) backup.facts = begun.backupFacts
  const active = () => !options.signal?.aborted && !attempt?.aborted
  const throwIfEnded = () => {
    if (!active()) throw gateCancelled()
  }

  // A hinted sign-in arrives with its key settled; otherwise the key is settled before any
  // candidate is derived, because the address depends on it.
  const generations = await generationsRead
  const logs = page.recoveryLogs
  let installedKey: InstalledKey | undefined
  let backupKey: RecoverResult | undefined
  const cancels = [options.signal, attempt].filter((s): s is AbortSignal => s !== undefined)
  if (isUnsettled(begun)) {
    throwIfEnded()
    const installed = await installedKeyFor(
      begun,
      page,
      generations.registry,
      generationFactories(generations),
      cancels,
    )
    throwIfEnded()
    if (typeof installed === "object") installedKey = installed
    // A passkey the sweep has yet to install: the account record its registration broadcast wrote
    // names its key and the whole set.
    if (installed === "none") {
      installedKey = await recoveryWithinBudget(
        (stop) => recordedKeyFor(begun, logs, stop),
        "recorded key",
        cancels,
      )
      throwIfEnded()
    }
    // A backup's PRF derives no account; the account its handle names may hold it as a backup.
    // A read that stalled or failed says nothing either way, so the passkey is asked again at once.
    const { userHandle } = begun
    if (installed === "none" && !installedKey && userHandle) {
      const lookup = options.lookup ?? ((tag: string) => lookupPasskeyByTag(tag, { page }))
      backupKey = await backupNamedByHandle(begun, userHandle, lookup, cancels)
      throwIfEnded()
    }
    // A backup the sweep has yet to install, which a non-discoverable passkey also reaches with no
    // user handle.
    if (installed === "none" && !installedKey && !backupKey) {
      backupKey = await recoveryWithinBudget(
        (stop) => backupFromPointer(begun, logs, stop),
        "recovery pointer",
        cancels,
      )
      throwIfEnded()
    }
  }
  const recovered =
    backupKey ?? (await settleRecovery(begun, options.gate, attemptFrom(attempt), installedKey))
  backup.facts = recovered.backupFacts
  throwIfEnded()
  const deriver = collectingDeriver(deriveAddressWith(wallet, keySetOf(recovered)))
  const addressesFor = generationAddresses(page, recovered.pubkey)
  const { observed } = recovered
  // Read before `adoptRecoveredAccount` rewrites the credential's breadcrumb.
  const remembered = strict
    ? undefined
    : platform.identityMap.usertagFor(
        auth.device.get().passkeyMap,
        config.rpId,
        recovered.credentialId,
      ) ?? recovered.usertag
  // Naming the claim: the caller-supplied handle (from the claim link), the tag this credential
  // claimed on this browser, or the name the passkey itself carries (from the cached key, which has
  // none, the name the reload carried), each verified against the on-chain nameHash — none that
  // matches confirms manually.
  const names = [handle, remembered, strict ? undefined : recovered.userHandle ?? options.named]
  const grantToken = handle ? options.grantToken : undefined
  const grant =
    grantToken && handle
      ? { nameHash: composeWireNameHash(handle, ensDomain), token: grantToken }
      : undefined
  const chain: SignInChain = {
    deriveAddress: deriver.derive,
    // A record the chain's list has moved past still picks the key, by the set it was written with;
    // the entry then derives under the chain's set and rewrites the record to it.
    ...(recovered.staleSet ? { recordAddress: deriveAddressWith(wallet, recovered.staleSet) } : {}),
    tiers:
      options.tiers ??
      enterTiers(config, page.now, generations, grant, addressesFor, (msk) =>
        recordWithinBudget(logs, msk, cancels),
      ),
    identity: generations,
    retiredAddress: addressesFor,
    ensDomain,
  }
  let step: SignInStep
  let storedAddressMismatch = false
  let verdict: MismatchVerdict | undefined
  try {
    step = await signIn(chain, { ...recovered, names }, active)
  } catch (err) {
    // This browser's own record for the credential no longer reproduces from the passkey.
    if (!(err instanceof WalletError && err.code === "passkey.storedAddressMismatch")) throw err
    verdict = auth.mismatchVerdict(recovered)
    // The plain path shows the card from the thrown error; the hinted path from the result.
    if (!options.hints) throw judgedMismatch(err, verdict, observed)
    step = { kind: "unknown" }
    storedAddressMismatch = true
  }
  if (step.kind === "stopped") throw gateCancelled()
  throwIfEnded()
  const evidence = () => ({
    credentialId: recovered.credentialId,
    pubkey: recovered.pubkey,
    addresses: deriver.addresses,
    observed,
    ...(generations.catalogIncomplete ? { catalogIncomplete: true } : {}),
  })
  if (step.kind === "unknown") {
    if (!options.hints) return { entered: false, reason: "unknown", ...evidence() }
    return { entered: false, reason: "unknown", ...evidence(), storedAddressMismatch, verdict }
  }
  if (step.kind === "ambiguous") throw new WalletError("passkey.ambiguous")
  const { msk, slot } = step.key
  const cancel = attemptFrom(attempt)

  let derived = step.key.address
  // A record the chain's list has moved past (a backup added on another browser): the entry derives
  // under the chain's set and rewrites the record to it. Any miss or failure leaves the refusal.
  const movedPast = async (accounts: readonly Address[]) => {
    if (recovered.expectedAddress === undefined || recovered.staleSet) return undefined
    return bestEffort(
      "identity.unavailable",
      (async () =>
        movedAccount({
          generations,
          bootstrap: deriveBootstrapKey(msk).address,
          accounts,
          record: { pubkey: recovered.pubkey, passkeySet: recovered.passkeys },
          msk,
          readAuthKeys: (account) => page.readAuthKeys(account),
          derive: (msk, passkeys) => deriveAddressWith(wallet, passkeys)(msk),
        }))(),
    )
  }
  let identity = step.kind === "claimed" ? step.identity : undefined
  let matched = step.kind === "claimed" ? step.tag : undefined
  let moved: MovedAccount | undefined
  if (step.kind === "unverified") {
    // The key was settled by the passkey, not by the account's key set: an account with more keys
    // derives an address the key alone cannot, so the tag-first sign-in is the way in.
    if (isUnsettled(begun) && installedKey === undefined) throw setUnread()
    moved = await movedPast(step.accounts)
    if (!moved) {
      throw new WalletError(
        "identity.unverified",
        "this passkey holds a registered account this device cannot confirm: " +
          step.accounts.join(", "),
      )
    }
    identity = moved.identity
    derived = moved.address
    matched = claimedTag(names, ensDomain, identity.nameHash)
  }
  throwIfEnded()
  // A tag named the account: the key must open that account and no other. Nothing is written for
  // an account the registry does not name, or for any account but the one the tag resolved to; the
  // name the registry holds for it now is the claim's, confirmed below when it is not the tag.
  const pinned = options.hints && isAccountHints(options.hints) ? options.hints.account : undefined
  if (pinned && (!identity || identity.account.toLowerCase() !== pinned.toLowerCase())) {
    // Refused, like a key the tag does not list.
    if (recovered.backupFacts) platform.telemetry.backupSignIn("refused", recovered.backupFacts)
    return { entered: false, reason: "unknown", ...evidence(), storedAddressMismatch, verdict }
  }
  // A moved record signs over the chain's set; its own set picked the key and is rewritten.
  const entry: RecoverResult = moved
    ? {
        ...recovered,
        passkeys: moved.passkeys,
        staleSet: keySetOf(recovered),
        authProvider: auth.providerFor({
          credentialId: recovered.credentialId,
          pubkeyHex: recovered.pubkey,
          passkeys: moved.passkeys,
        }),
      }
    : recovered
  const adopt = async (beforeCommit?: () => Promise<void>, key: AdoptedKey = entry) => {
    const adopted = await adoptRecoveredAccount(
      wallet,
      options.signIn,
      key,
      msk,
      slot,
      derived,
      cancel,
      beforeCommit,
      active,
    )
    if (moved) markMovedAccount(options.signIn.session.page.platform.storage, derived)
    // The commit stands, but a scope that ended while the account was persisted hands nothing back:
    // no result reaches a screen the user left.
    throwIfEnded()
    return adopted
  }
  if (!identity) {
    // The tag the account record names, when the registration it was written for never landed.
    const recorded = await bestEffort(
      "recovery.recordUnread",
      recordWithinBudget(logs, msk, cancels),
    )
    // The other passkeys it installs: the backups a registration resumed from this browser installs
    // again, and the root when a backup answers.
    const others = recorded
      ? recordedPasskeys(
          recorded,
          keySetOf(entry),
          entry.credentialId,
          predictAccountAddressLocally(recorded.factory, deriveBootstrapKey(msk).address),
          derived,
        )
      : []
    // The answering passkey takes where the record says it lives, under what its assertion proves.
    const facts = recorded && factsIn(recorded, entry.pubkey)
    const adopted = await adopt(
      async () => {
        for (const other of others) await auth.recordRecoveryMetadata(other, active)
      },
      facts ? { ...entry, facts } : entry,
    )
    // The registration the record's broadcast published, at the address that broadcast named, for
    // either passkey: a fresh claim would derive under a fresh fee, and a backup cannot open one.
    // The account is committed by now, so an L1 that does not answer, or an address no broadcast of
    // the record published, restores nothing, and the sign-in goes on as one whose record names no
    // registration. A page that must reload still
    // holds the stores it loaded for another account: it restores nothing under them, and the
    // reloaded page's sign-in restores under the committed account's.
    const restored =
      recorded && !pageReloads(adopted.session)
        ? await bestEffort(
            "recovery.restoreUnread",
            restoreRecordedRegistration(
              {
                page,
                wallet,
                // What the session's deposit scan reads its `SIPA` events with.
                eventSources: async (tuple) => {
                  await adopted.session.sipaDiscovery().ready()
                  await registerOxideToken(
                    wallet,
                    options.contractService,
                    requireTupleField(tuple, "l2Token"),
                  )
                },
                networkId: wallet.networkId,
                masterSecret: msk,
                l2Address: adopted.account.getAddress().toString() as Hex,
                registrations: adopted.session.registrations,
                sipaDeposits: adopted.session.sipaDeposits,
              },
              recorded,
            ),
          )
        : undefined
    throwIfEnded()
    return {
      entered: false,
      reason: "unclaimed",
      ...adopted,
      ...(recorded ? { recordTag: recorded.tag } : {}),
      ...(restored ? { restored } : {}),
      bootstrap: deriveBootstrapKey(msk),
      ensDomain,
      ...(remembered ? { usertag: remembered } : {}),
      ...(recovered.userHandle ? { userHandle: recovered.userHandle } : {}),
    }
  }

  const { account, held } = await adopt()
  const claim: EnteredClaim = {
    nameHash: identity.nameHash.toLowerCase(),
    address: account.getAddress().toString(),
    ensDomain,
  }
  if (matched) {
    return { entered: true, handle: matched, address: claim.address, account, held }
  }
  return { entered: false, reason: "confirm", claim, account, held }
}
