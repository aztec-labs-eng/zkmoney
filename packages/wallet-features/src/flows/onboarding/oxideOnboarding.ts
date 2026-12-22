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
import type { LinkDeposit } from "../../paylink/linkDeposit"
import {
  claimWith,
  redeemLinkedGoldenTicket,
  type ClaimDeps,
  type ClaimTagOutcome,
  type EnteredClaim,
  type SignupStage,
} from "./tagClaim"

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

export type PasskeySignInScope = SignInScope & Pick<SignInSession, "auth" | "device" | "page">

export type PasskeySignIn = SignInDeps<SignInSession, PasskeySignInScope>

export type EnterResult =
  | {
      entered: true
      handle: string
      address: string
      account: ObsidionAccount
      held: () => boolean
    }
  | {
      entered: false
      reason: "unclaimed"
      account: ObsidionAccount
      held: () => boolean
      session: SignInSession
      bootstrap: PrivateKeyAccount
      ensDomain: string
      usertag?: string
      userHandle?: string
      recordTag?: string
      restored?: PendingRegistrationRecord
    }
  | {
      entered: false
      reason: "confirm"
      claim: EnteredClaim
      account: ObsidionAccount
      held: () => boolean
    }
  | { entered: false; reason: "ceremony-required" }
  | {
      entered: false
      reason: "unknown"
      credentialId?: string
      pubkey?: string
      addresses?: string[]
      observed?: Observation
      storedAddressMismatch?: boolean
      verdict?: MismatchVerdict
      catalogIncomplete?: boolean
    }

const setUnread = () =>
  new WalletError(
    "passkey.setUnread",
    "This passkey's account has more passkeys than this sign-in could read. Sign in with your @tag.",
  )

const INSTALLED_KEY_BUDGET_MS = 5_000

const BACKUP_LOOKUP_BUDGET_MS = 5_000

type BudgetOutcome<T> =
  | { kind: "value"; value: T }
  | { kind: "timeout" }
  | { kind: "read-failed"; error: unknown }
  | { kind: "cancelled" }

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
    return error instanceof WalletError && error.code === "timeout"
      ? { kind: "timeout" }
      : { kind: "cancelled" }
  } finally {
    for (const signal of cancels) signal.removeEventListener("abort", onAbort)
    stop.abort()
  }
}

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

const RECOVERY_READ_BUDGET_MS = 5_000

const candidateKeys = (recovered: Pick<UnsettledRecovery, "candidates">): Fr[] =>
  [recovered.candidates.first, recovered.candidates.second].filter(
    (msk): msk is Fr => msk !== undefined,
  )

const normalKey = (hex: string) => hex.replace(/^0x/i, "").toLowerCase()

const installedKeys = (record: AccountRecord): InstalledPasskey[] =>
  record.keys.map(installedPasskeyOf).filter((key): key is InstalledPasskey => key !== undefined)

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

const factsIn = (record: AccountRecord, pubkeyHex: string) =>
  record.keys.find((entry) => installedPasskeyOf(entry)?.pubkeyHex === normalKey(pubkeyHex))?.facts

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

export type SignInHints =
  | AccountPasskeys
  | { credentialId: string; chosen?: boolean }
  | { credentialIds: readonly string[] }

const isAccountHints = (hints: SignInHints): hints is AccountPasskeys => "keys" in hints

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
      await attributeInboundInvite(
        session.page.platform.storage.deviceStash,
        accountServiceFor(config, keys, session.page.now),
        session.page.now(),
      )
      return registrationSessionDeps(handle, keys, session.page, wallet.networkId, session, stage)
    },
    redeemTicket: (onProving) =>
      redeemLinkedGoldenTicket(session, keys, config, wallet, ticket, onProving),
    withdrawalFee: () => activeWithdrawalFee(session.page.chain),
  }
  const request = { handle, keys, onStage, requireEarnedQuote, refundedRecord, replacedRecord }
  return claimWith(deps, { ...request, ticket, linkDeposit, route })
}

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

type EnterPage = RegistrationPage &
  Pick<
    SignInPage,
    "config" | "oxideGenerations" | "readAuthKeys" | "readInstalledPasskeyKey" | "recoveryLogs"
  > & {
    platform: Pick<WalletPlatform, "passkey" | "errors" | "identityMap" | "telemetry">
  } & Pick<TagPage, "chain"> &
  Pick<Page, "now">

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
    phone?: boolean
    hints?: SignInHints
    strictTag?: boolean
    named?: string
    signal?: AbortSignal
    cacheOnly?: boolean
    restoreCache?: boolean
    own?: unknown
    lookup?: (tag: string) => Promise<PasskeyByTagLookup>
  },
): Promise<EnterResult> {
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
  const generationsRead = page.oxideGenerations(wallet, options.contractService)
  void bestEffort("unknown", generationsRead)

  const { auth } = options.signIn.session
  const material = await enterKeyMaterial(platform, { ...options, auth })
  if (!material) return { entered: false, reason: "ceremony-required" }
  const { recovered: begun, attempt } = material
  if (!isUnsettled(begun)) backup.facts = begun.backupFacts
  const active = () => !options.signal?.aborted && !attempt?.aborted
  const throwIfEnded = () => {
    if (!active()) throw gateCancelled()
  }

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
    if (installed === "none") {
      installedKey = await recoveryWithinBudget(
        (stop) => recordedKeyFor(begun, logs, stop),
        "recorded key",
        cancels,
      )
      throwIfEnded()
    }
    const { userHandle } = begun
    if (installed === "none" && !installedKey && userHandle) {
      const lookup = options.lookup ?? ((tag: string) => lookupPasskeyByTag(tag, { page }))
      backupKey = await backupNamedByHandle(begun, userHandle, lookup, cancels)
      throwIfEnded()
    }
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
  const remembered = strict
    ? undefined
    : platform.identityMap.usertagFor(
        auth.device.get().passkeyMap,
        config.rpId,
        recovered.credentialId,
      ) ?? recovered.usertag
  const names = [handle, remembered, strict ? undefined : recovered.userHandle ?? options.named]
  const grantToken = handle ? options.grantToken : undefined
  const grant =
    grantToken && handle
      ? { nameHash: composeWireNameHash(handle, ensDomain), token: grantToken }
      : undefined
  const chain: SignInChain = {
    deriveAddress: deriver.derive,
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
    if (!(err instanceof WalletError && err.code === "passkey.storedAddressMismatch")) throw err
    verdict = auth.mismatchVerdict(recovered)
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
  const pinned = options.hints && isAccountHints(options.hints) ? options.hints.account : undefined
  if (pinned && (!identity || identity.account.toLowerCase() !== pinned.toLowerCase())) {
    if (recovered.backupFacts) platform.telemetry.backupSignIn("refused", recovered.backupFacts)
    return { entered: false, reason: "unknown", ...evidence(), storedAddressMismatch, verdict }
  }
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
    throwIfEnded()
    return adopted
  }
  if (!identity) {
    const recorded = await bestEffort(
      "recovery.recordUnread",
      recordWithinBudget(logs, msk, cancels),
    )
    const others = recorded
      ? recordedPasskeys(
          recorded,
          keySetOf(entry),
          entry.credentialId,
          predictAccountAddressLocally(recorded.factory, deriveBootstrapKey(msk).address),
          derived,
        )
      : []
    const facts = recorded && factsIn(recorded, entry.pubkey)
    const adopted = await adopt(
      async () => {
        for (const other of others) await auth.recordRecoveryMetadata(other, active)
      },
      facts ? { ...entry, facts } : entry,
    )
    const restored =
      recorded && !pageReloads(adopted.session)
        ? await bestEffort(
            "recovery.restoreUnread",
            restoreRecordedRegistration(
              {
                page,
                wallet,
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
