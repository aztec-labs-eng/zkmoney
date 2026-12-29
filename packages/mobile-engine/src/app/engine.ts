import {
  bestEffort,
  bestEffortSync,
  diagnosticText,
  isPasskeyRefusal,
  toFailure,
  WalletError,
} from "@obsidion/core/errors"
import {
  clockPasses,
  debounced,
  derived,
  isPaylinkAlreadySpentRevert,
  isPaylinkWindowRevert,
  isTicketSignupCreating,
  liveStore,
  memoryStore,
  normalizeTag,
  service,
  serviceStatus,
  stashTicketSignup,
  valueOf,
  type Backoff,
  type OperationRecord,
  type QueryState,
  type ReadonlyStore,
  type NameAvailability,
  type TicketSignupStash,
  type Usage,
} from "@obsidion/front-core/headless"
import type { BackupKeyCreation } from "@obsidion/core/types"
import { BackupCredentialIdLengthError } from "@obsidion/sdk"
import {
  decodeUserHandle,
  hexToBytes,
  markPasskeyWritten,
  passkeyWritten,
  type BackupPasskeyCreation,
  type PasskeyCeremony,
  type PasskeyCreation,
} from "@obsidion/passkey-web"
import type { AccountKeeper, PhoneKeyHost } from "../platform/host"
import type { SecondKey } from "../platform/secondKey"
import { isPasskeyUnverified, recordedCeremony } from "../platform/passkeyCeremony"
import { until } from "@obsidion/wallet-features/operations/operations"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import { failureCode } from "@obsidion/wallet-features/failureCode"
import {
  isRegistrationStage,
  type SignupStage,
} from "@obsidion/wallet-features/flows/onboarding/tagClaim"
import {
  beginTicketAccount,
  ticketSignupAttempt,
  type TicketAccountCreation,
} from "@obsidion/wallet-features/flows/paylink/ticketSignup"
import type {
  AccountPasskey,
  AppEvent,
  BridgedActions,
  BridgedMethod,
  BusyWork,
  EngineBalance,
  EngineFailure,
  EngineMethod,
  EnginePrefs,
  EngineProtection,
  EngineRequests,
  EngineInvest,
  EngineSavings,
  InvestChart,
  InvestDepositOffer,
  InvestDepositView,
  InvestWithdrawQuote,
  InvestMarket,
  EngineSignIn,
  EngineSignUp,
  EngineState,
  EnteredAccount,
  BackupPlace,
  KeptAccount,
  KeyAddKey,
  PasskeyAssertion,
  PasskeyBackup,
  PhoneKeySignIn,
  ProtocolVersion,
  QueuedPayment,
  SavingsMoveAsk,
  SavingsMoveQuote,
  Sent,
  SecondKeyOffer,
  SignedInAccount,
  SignInStep,
  SignUpPasskey,
  SignUpStep,
  TagStatus,
  WithdrawArrival,
  WithdrawArrivalAsk,
  WithdrawQuoteAsk,
  WithdrawNetwork,
  WithdrawQuote,
  WithdrawSpeedOffer,
} from "../protocol"
import type { AccountActivity } from "./activity"
import type { AccountContacts } from "./contacts"
import type { AccountDeposits } from "./deposits"
import type { Lifecycle } from "./lifecycle"
import { heldPasskey } from "./passkeyCreation"
import { phoneKeyCreation, phoneKeyFree, type AccountPhone } from "./phoneKey"
import { isPhoneKeyId, passkeyFacts } from "./protection"
import type { BridgedPayment, BridgedSession } from "./bridged"
import { openLinkClaims, type ClaimAccount, type LinkClaimDeps, type LinkClaims } from "./linkClaim"
import { openLinkRequests } from "./linkRequest"
import { createLinkInbox } from "./links"
import type { PaymentStage } from "./paymentStage"
import type { Payments } from "./payments"
import { queuedOf, type QueuedPayments } from "./queued"
import { unreachable } from "./reach"
import { createdPasskey, upgradesAt } from "./signIn"
import type { PageScanReading } from "./scan"
import type { MobilePage } from "./session"
import type { AccountNotifications } from "./notifications"
import { storeBridge, type Bridged } from "./storeBridge"
import { openKeyAdd, type KeyAdd } from "./keyAdd"
import { keyAddView } from "./keyAddView"

/** A signed-in account, registered in the PXE. */
export interface OpenedAccount extends Payments {
  address: string
  tag?: string
  /** Main's balance as the Session's scan last read it, from this launch or an earlier one. */
  balance: ReadonlyStore<EngineBalance | undefined>
  /** The account's @tag is still registering: until it has, only a phone that holds the account's data finds it. */
  registering: ReadonlyStore<boolean>
  /** The @tag's registration still waits for its deposit, which Add money takes at its address. */
  registrationOwed: ReadonlyStore<boolean>
  /** The account's registration has yet to reach the rollup, so no rail pays a payment's fee. */
  railPending: ReadonlyStore<boolean>
  /**
   * The account's @tag never registered and nothing holds Log out any more: each of its
   * registrations stopped, after its retries or its 48 hours, or failed. Logging out loses it.
   */
  unregistered: ReadonlyStore<boolean>
  /**
   * Reads the balance again and wakes the link sweep; settles once the read lands, or at once while
   * the page is hidden, when the scan reads it once the page shows.
   */
  refresh(): Promise<void>
  activity: AccountActivity
  notifications: AccountNotifications
  contacts: AccountContacts
  /** Answers the open requests in a contact's chat. */
  requests: {
    [M in "declineRequest" | "cancelRequest" | "remindRequest"]: (
      params: EngineRequests[M]["params"],
    ) => Promise<EngineRequests[M]["result"]>
  }
  deposits: AccountDeposits
  /** The account's Savings, as the web's Savings view reads it. */
  savings: ReadonlyStore<EngineSavings>
  /** The account's Invest, as the web's Invest page reads it. */
  invest: ReadonlyStore<EngineInvest>
  /** Reads the investing assets again, once their read failed. */
  readInvest(): Promise<void>
  /** The chart of an investing asset over a timeframe. */
  investChart(ask: EngineRequests["investChart"]["params"]): Promise<InvestChart>
  /** An investing asset's market figures; null when they can't be read. */
  investMarket(ask: EngineRequests["investMarket"]["params"]): Promise<InvestMarket | null>
  /** Hands out the account's deposit address for an investing asset. */
  investDeposit(ask: EngineRequests["investDeposit"]["params"]): Promise<InvestDepositOffer>
  /** The Invest deposit address handed out last, and what it took in. */
  investDeposits: ReadonlyStore<InvestDepositView | undefined>
  /** What an Invest withdrawal as ETH costs and pays, and what stops it. */
  quoteInvestWithdrawal(
    ask: EngineRequests["quoteInvestWithdrawal"]["params"],
  ): Promise<InvestWithdrawQuote>
  /** The fast exit offer for withdrawals, polled while subscribed. */
  fasterOffer: ReadonlyStore<WithdrawSpeedOffer>
  /** Reads a scanned or pasted text against the account and its contacts. */
  readScan(text: string): Promise<PageScanReading>
  /** What a paylink's claim reads of the account: its Session, which the claim pays to. */
  claim: ClaimAccount
  /** The account's Operations still running, this page's or an earlier page's. */
  running: ReadonlyStore<readonly OperationRecord[]>
  /** The Page's wall time each second, which a prepared send's wait reads. */
  seconds: ReadonlyStore<number>
  /** The Session's Stores and payments that the app reaches by name. */
  bridged: BridgedSession
  /** What opens it again without its passkey, which the app keeps on the phone. */
  kept: KeptAccount
  /** The account's phone key on this phone, in the app's phone keys, at the account's slot. */
  phone?: AccountPhone
  /** The slot of the phone key the account lists on this phone, which the app remembers. */
  phoneKeySlot?: string
  /** `kept` moved to the key set a key's add switched the account to, once the switch is saved. */
  moved: ReadonlyStore<KeptAccount | null>
  /** A key's add moves the balance, which a payment's sponsored note would spend from under it. */
  moving: ReadonlyStore<boolean>
  /** A key's add has yet to switch the account, so a paylink or a Savings move made now would be left behind. */
  switching: ReadonlyStore<boolean>
  /**
   * A key's add may run on the account, as its records say or while they can't be read, so a log
   * out keeps the page's data: the add goes on from it.
   */
  adding: ReadonlyStore<boolean>
  /** Whether a key's add runs on the account, once its records and identity are read. */
  addRuns: ReadonlyStore<boolean | undefined>
  /** The account's keys, as Settings' Account protection shows them, read each time. */
  protection(): Promise<EngineProtection>
  /** Whether network fees are above what the ClaimFPC pays, read every minute while subscribed. */
  feesTooHigh: ReadonlyStore<QueryState<boolean>>
  /** What a withdrawal to an address costs, the coins it takes, and whether the account sent there before. */
  quoteWithdrawal(to: WithdrawQuoteAsk): Promise<WithdrawQuote>
  /** What a swapped withdrawal delivers now. */
  quoteWithdrawalArrival(ask: WithdrawArrivalAsk): Promise<WithdrawArrival>
  /** The chains beside Ethereum the account's withdrawals land on. */
  withdrawNetworks(): Promise<WithdrawNetwork[]>
  /** What a move between the wallet and Savings takes, lands and costs, and what stops it. */
  quoteSavingsMove(ask: SavingsMoveAsk): Promise<SavingsMoveQuote>
  /** The payment the app queues behind the last one, kept so a restart that drops it says so. */
  queued: QueuedPayments
  /**
   * Claims the account's @tag over the grant its draw gave, or with none for a tag the person picked,
   * telling `onStage` each stage it reaches.
   * A tag that needs a deposit is held for the account, whose first deposit registers it. With
   * `ticket`, the marker of the paylink that pays the tag, the Session's claim of the link pays the
   * registration: a golden ticket is proved and redeemed first, and a `paid` marker's link pays the
   * tag's own price when its note covers the signed terms.
   */
  claimTag(
    grantToken: string | undefined,
    onStage: (stage: SignupStage) => void,
    ticket?: TicketSignupStash,
  ): Promise<void>
  /** Stops the account's Session: its Tasks write no more. */
  close(): void
}

/** A drawn @tag, and the grant its claim spends. */
export interface DrawnTag {
  tag: string
  grantToken: string
}

/** The account a passkey's answer, or the key the app kept, opens, before it joins the PXE. */
export interface FoundAccount {
  /** The PXE holds another account's data, which this account must not join. */
  stale: boolean
  /** The account's tag, when the passkey carries it. */
  tag?: string
  /** The bare form of `typed` when it is the account's tag, undefined when it is not. */
  name(typed: string): string | undefined
  /** Registers the account in the PXE, named `tag`. */
  open(tag: string): Promise<OpenedAccount>
  /**
   * The passkeys the account under `tag` names by id on Ethereum, with where its record says each
   * lives once read before the account has `opened` and a moment more.
   */
  passkeys(tag: string, opened: Promise<unknown>): Promise<readonly AccountPasskey[]>
}

/** What the engine needs of the wallet once it has booted. */
export interface BootedWallet
  extends Required<Pick<EngineState, "store" | "rollupAddress" | "identity">> {
  /** front-core's page over the wallet, which reads a paylink before any account signs in. */
  page: MobilePage
  blockNumber(): Promise<number>
  find(assertion: PasskeyAssertion): Promise<FoundAccount>
  /** The remembered account a phone key opens (`phoneKeySignIn`). */
  findByPhoneKey(ask: PhoneKeySignIn): Promise<FoundAccount>
  /** The account `kept` opens. It refuses a key that derives another account (`account.unlockFailed`). */
  reopen(kept: KeptAccount): Promise<FoundAccount>
  /** A @tag account-service draws for a new account. */
  drawTag(): Promise<DrawnTag>
  /** The claim server's answer for `tag` as a new account's @tag. */
  checkTag(tag: string): Promise<NameAvailability>
  /** The new account a sign-up's passkey makes, with `second` beside it when the sign-up added one. */
  created(creation: PasskeyCreation, second?: SecondKey): Promise<Omit<FoundAccount, "passkeys">>
  /** The phone key slot of the account a sign-up's passkey makes. */
  phoneKeySlot(creation: PasskeyCreation): Promise<string>
  /** Seals the master key a sign-up's passkey derives to its second key. */
  sealSecondKey(
    creation: PasskeyCreation,
    second: BackupKeyCreation,
    signal: AbortSignal,
  ): Promise<SecondKey>
  /** The @tag of the account a key's add runs on, as the page noted it outside any account. */
  addNote(): Promise<string | undefined>
  /** Notes the @tag of the account a key's add runs on, or that none runs. */
  noteAdd(tag: string | undefined): Promise<void>
  /** Closes the PXE's store and the wallet's. A second call does nothing. */
  stop(): Promise<void>
}

export interface EngineDeps {
  build: string
  network: string
  threads: boolean
  prover: EngineState["prover"]
  boot(): Promise<BootedWallet>
  lifecycle: Lifecycle
  now: () => number
  /**
   * Deletes what the page keeps on disk, and the key it was encrypted with. It rejects while a
   * store is open.
   */
  removeData(): Promise<void>
  /** Posts a batch of Store values the app subscribed to. A plain browser has no app. */
  postStores?(values: string): void
  /** Reloads the page, once the reply to the request in flight is out. */
  reload(): void
  /** The app's passkey sheet. A plain browser has none. */
  ceremony: PasskeyCeremony | undefined
  /** A new passkey for `name` over `ceremony`, under the build's domain (`passkeyCreation.ts`). */
  createPasskey(ceremony: PasskeyCeremony, name: string): Promise<PasskeyCreation>
  /** The app's passkey sheet for a backup passkey. A plain browser has none. */
  backupCeremony(backup: PasskeyBackup): PasskeyCeremony | undefined
  /** A backup passkey for `name` over `ceremony`, under the web's backup rules (`passkeyCreation.ts`). */
  createBackupPasskey(
    ceremony: PasskeyCeremony,
    request: { name: string; signUpAaguid?: string; where: BackupPlace },
  ): Promise<BackupPasskeyCreation>
  /**
   * The build offers the multi-passkey flow. Without it a sign-up offers no second key and the page
   * refuses the flow's requests, as a page built for production's passkeys does (`config.ts`).
   */
  multiPasskey?: boolean
  /** The app's phone key, which a sign-up may add as its second key. A plain browser has none. */
  phoneKey?: PhoneKeyHost
  /** The phone's settings, kept apart from the data a sign-out deletes. */
  prefs: { read(): EnginePrefs; write(prefs: EnginePrefs): void }
  /** Where the app keeps the account's key, for a launch without its passkey. A plain browser has none. */
  keeper?: AccountKeeper
  /**
   * The account the last page handed over for its reload, as the app held it: this page opens it
   * once, with Face ID or fingerprint unlock on or off.
   */
  handed?: unknown
  /** Where the account's payment stands. The account's signer and the app's prover move it too. */
  payment: PaymentStage
  /** Where the page's usage data, its sign-up funnel and the reports the person sends go. */
  usage: Pick<Usage, "bindConsent" | "event" | "report" | "signupEvent">
  /** The page's own origin, whose scripts' frames a report keeps. */
  origin: string
  /** Opens the shown paylink's reads and claim: `openLinkClaims` unless the caller passes its own. */
  linkClaims?(deps: LinkClaimDeps): LinkClaims
}

/** The page's wallet, as the app sees it. */
export interface Engine {
  state: ReadonlyStore<EngineState>
  /**
   * Answers a request from the bridge. `params` and the reply, an `EngineReply`, are JSON text.
   * Never rejects: a failure is a reply.
   */
  request(method: string, params: string): Promise<string>
  /** Hears what the app says about itself. */
  lifecycle(event: AppEvent): void
  /** Settles once no deposit address waits for its broadcast (`Lifecycle.stay`). */
  stay(): Promise<void>
  close(): void
}

const PROTOCOL: ProtocolVersion = 60

/** The claim server's answer for a typed @tag, as the app reads it. */
const tagStatus = (status: NameAvailability): TagStatus =>
  status === "available" || status === "unknown"
    ? status
    : status === "reserved"
    ? "taken"
    : "blocked"

/** The error report's title for pages the phone ended while the account opened (`reportPageLoss`). */
export const PAGE_LOSS_TITLE = "Wallet page ended while the account opened"
/** The error report's title for a passkey iOS refused, as it has not verified the passkey domain. */
export const PASSKEY_UNVERIFIED_TITLE = "iOS has not verified the passkey domain for the app"
/** The sign-in and sign-up funnels' code for that refusal. */
const PASSKEY_UNVERIFIED_CODE = "passkey_unverified"

// A phone loses its network often, so a failed boot tries again without the app asking.
const BOOT_RETRY: Backoff = { baseMs: 2_000, maxMs: 30_000 }

type Handlers = {
  [M in Exclude<EngineMethod, BridgedMethod>]: (
    params: EngineRequests[M]["params"],
  ) => Promise<EngineRequests[M]["result"]>
}

function parse(params: string): unknown {
  try {
    return JSON.parse(params)
  } catch (cause) {
    throw new WalletError("invariant", "the request's params are not JSON", { cause })
  }
}

const text = (value: unknown) => typeof value === "string" && value.length > 0

/** `params` as an account the app kept. One this page cannot read opens nothing. */
function keptAccount(params: unknown): KeptAccount {
  const kept = params as Partial<KeptAccount> | null
  const read =
    kept?.version === 1 &&
    /^0x[0-9a-f]{64}$/i.test(String(kept.msk)) &&
    [kept.address, kept.pubkeyHex, kept.tag, kept.credentialId].every(text) &&
    Array.isArray(kept.passkeys) &&
    kept.passkeys.every(text) &&
    (kept.backup === undefined || kept.backup === true)
  if (!read)
    throw new WalletError("account.unlockFailed", "the app kept no account this page reads")
  return kept as KeptAccount
}

/** `params` as a phone key's log-in. One this page cannot read opens nothing. */
function phoneKeyAsk(params: unknown): PhoneKeySignIn {
  const ask = params as Partial<PhoneKeySignIn> | null
  const key = ask?.phoneKey
  const read =
    [ask?.tag, ask?.credentialId, key?.credentialId].every(text) &&
    /^[0-9a-f]{128}$/i.test(String(key?.pubkey)) &&
    /^[0-9a-f]{64}$/i.test(String(key?.secret))
  if (!read)
    throw new WalletError("invariant", "the app's phone key log-in is not one this page reads")
  return ask as PhoneKeySignIn
}

// The scan rewrites an equal balance each pass, which the app need not hear again.
const sameState = (a: EngineState, b: EngineState) => JSON.stringify(a) === JSON.stringify(b)

/**
 * A passkey refusal in the wallet's words. A backup refused before any passkey was saved, as when the
 * picked manager holds the sign-up passkey, leaves nothing to delete, so its words end at the fix.
 */
const refusalWords = (e: WalletError): string => {
  const unsaved = e.code === "passkey.backupRefused" && !passkeyWritten(e)
  const [title, fix] = [errorCopy(e, "title"), errorCopy(e, "fix")]
  return (unsaved && title && fix ? `${title}. ${fix}` : errorCopy(e)) ?? diagnosticText(e)
}

const failureOf = (e: unknown): EngineFailure => {
  const webWallet = upgradesAt(e)
  return {
    ...toFailure(e),
    ...(e instanceof WalletError &&
      isPasskeyRefusal(e.code) && { refusal: { name: e.code, message: refusalWords(e) } }),
    ...(passkeyWritten(e) && { passkeyWritten: true as const }),
    ...(unreachable(e) && { unreachable: true as const }),
    ...(webWallet && { notUpgraded: { webWallet } }),
  }
}

/** Why a paylink's cancel moved nothing, as wallet-features' recovery reverts say it. */
const cancelRefusal = (e: unknown): EngineFailure["linkCancel"] =>
  isPaylinkAlreadySpentRevert(e) ? "spent" : isPaylinkWindowRevert(e) ? "windowClosed" : undefined

/** How many failures the page holds for the app to report: the newest ones. */
const HELD_REPORTS = 20
/** How long a prepared send waits at its passkey for the person to confirm it. */
const PREPARED_MS = 45_000
/** How long the pay form holds still before the page prepares its send. */
const PREPARE_AFTER_MS = 500
/** How long a sign-in's reply waits, once its account opened, for the account's passkeys. */
const PASSKEYS_WAIT_MS = 2_000

const pause = (ms: number) => new Promise<undefined>((done) => setTimeout(done, ms))

export function createEngine(deps: EngineDeps): Engine {
  /** When the page first tried to boot its wallet, its tries, and whether one was reported. */
  let bootStartedAt: number | undefined
  let bootAttempts = 0
  let bootReported = false
  const wallet = service<[], BootedWallet>(
    "wallet",
    { from: [], dispose: (booted) => booted.stop(), retry: BOOT_RETRY },
    async () => {
      bootStartedAt ??= deps.now()
      bootAttempts++
      const booted = await deps.boot()
      // The web wallet's count of active wallets: one per page whose wallet boots, so a boot again
      // over another account's data counts no second time.
      if (!bootReported) {
        bootReported = true
        deps.usage.event("pxe_boot_completed", {
          duration_ms: Math.round(deps.now() - bootStartedAt),
          attempts: bootAttempts,
        })
      }
      return booted
    },
  )
  const opened = memoryStore<OpenedAccount | undefined>(undefined)
  /** When the account in `opened` opened. */
  const openedAt = memoryStore<number | undefined>(undefined)
  /** The sign-in that runs, from its request until its account opens. */
  const signingIn = memoryStore<EngineSignIn | undefined>(undefined)
  /** The sign-up that runs, from its request until its account opens. */
  const signingUp = memoryStore<EngineSignUp | undefined>(undefined)
  const prefs = memoryStore(deps.prefs.read())
  // Off until the person says yes, as the web wallet's consent is.
  deps.usage.bindConsent(() => prefs.get().analyticsConsent === true)
  /** The page reported a passkey refused for an unverified domain: one report a page is enough. */
  let reportedUnverified = false
  /**
   * Reports a passkey iOS refused because it has not verified the passkey domain, once a page and
   * once the person agreed to analytics, since nobody tapped Report. It carries no account detail.
   */
  const reportUnverified = async (context: "signIn" | "signUp") => {
    if (reportedUnverified || prefs.get().analyticsConsent !== true) return false
    reportedUnverified = true
    return deps.usage.report({
      title: PASSKEY_UNVERIFIED_TITLE,
      message: "passkey.unverified",
      context,
      origin: deps.origin,
    })
  }
  /** The failures a reply named for `sendReport`, by their id, oldest first. */
  const reportable = new Map<string, { error: Error; context: string }>()
  const reportIds = new WeakMap<Error, string>()
  /**
   * A failure as the app hears it. One that is a fault carries the id the app reports it by, which
   * the same error keeps however often the app hears it.
   */
  const failed = (e: unknown, context: string): EngineFailure => {
    const linkCancel = context === "cancelPaylink" ? cancelRefusal(e) : undefined
    const failure = { ...failureOf(e), ...(linkCancel && { linkCancel }) }
    if (
      !(e instanceof Error) ||
      isPasskeyUnverified(e) ||
      failure.code === "passkey.noScreenLock" ||
      failure.code === "aborted" ||
      failure.refusal ||
      failure.unreachable ||
      failure.linkCancel ||
      failure.notUpgraded
    )
      return failure
    let id = reportIds.get(e)
    if (!id) {
      id = crypto.randomUUID()
      reportIds.set(e, id)
      reportable.set(id, { error: e, context })
      if (reportable.size > HELD_REPORTS) reportable.delete(reportable.keys().next().value!)
    }
    return { ...failure, report: id }
  }
  /** The open account's balance. The way in reads it with the account, so it is in the state. */
  const balance = memoryStore<EngineBalance | undefined>(undefined)
  /** The open account's queued payment that a restart dropped, as `balance` follows its own. */
  const dropped = memoryStore<QueuedPayment | undefined>(undefined)
  /** The open account's fee read, which it polls while the page follows it. */
  const fees = memoryStore<QueryState<boolean> | undefined>(undefined)
  /** The open account's @tag is still registering, as `balance` follows its own. */
  const registering = memoryStore(false)
  /** The open account's registration still waits for its deposit, as `registering` follows its own. */
  const registrationOwed = memoryStore(false)
  /** The open account's registration has yet to reach the rollup, as `registering` follows its own. */
  const railPending = memoryStore(false)
  /** The open account's @tag never registered and nothing holds Log out, as `registering` follows its own. */
  const unregistered = memoryStore(false)
  /** A key's add moves the open account's balance, as `registering` follows its own. */
  const moving = memoryStore(false)
  /**
   * The @tag of the account a key's add runs on, as the page noted it: while it runs, Remove and
   * another account's way in would delete the records it goes on from.
   */
  const addRunsOn = memoryStore<string | undefined>(undefined)
  /** When this page began: an Operation begun before it is an earlier page's. */
  const pageStart = deps.now()
  /** The links the app handed the page, which hold a link's fragment for the page's life. */
  const inbox = createLinkInbox()
  const links = (deps.linkClaims ?? openLinkClaims)({
    shown: derived([inbox.shown], (held) => (held?.kind === "paylink" ? held : undefined)),
    page: derived([wallet], (booted) =>
      booted.status === "ready" ? booted.value.page : undefined,
    ),
    account: derived([opened], (held) => held?.claim),
    now: deps.now,
    failed: (e) => failed(e, "claimPaylink"),
  })
  const requests = openLinkRequests({
    shown: derived([inbox.shown], (held) => (held?.kind === "request" ? held : undefined)),
    booted: derived([wallet], (booted) => (booted.status === "ready" ? booted.value : undefined)),
    account: opened,
  })

  const state = derived(
    [
      wallet,
      opened,
      openedAt,
      signingIn,
      signingUp,
      balance,
      dropped,
      registering,
      registrationOwed,
      railPending,
      unregistered,
      moving,
      deps.lifecycle.busy,
      prefs,
      fees,
      addRunsOn,
    ],
    (
      booted,
      held,
      at,
      entering,
      joining,
      figure,
      lost,
      owes,
      due,
      rail,
      lapsed,
      shifting,
      busy,
      set,
      fee,
      addTag,
    ): EngineState => ({
      protocol: PROTOCOL,
      build: deps.build,
      network: deps.network,
      threads: deps.threads,
      prover: deps.prover,
      wallet: serviceStatus(booted),
      ...(booted.status === "failed" && { failure: failed(booted.error, "boot") }),
      ...(booted.status === "ready" && {
        store: booted.value.store,
        rollupAddress: booted.value.rollupAddress,
        identity: booted.value.identity,
      }),
      ...(entering && { signIn: entering }),
      ...(joining && { signUp: joining }),
      ...(held && {
        account: {
          address: held.address,
          ...(held.tag && { tag: held.tag }),
          ...(at !== undefined && { openedAt: at }),
          ...(figure && { balance: figure }),
          ...(fee?.status === "ready" && fee.value && { feesTooHigh: true as const }),
          ...(lost && { dropped: lost }),
          ...(owes && { registering: true as const }),
          ...(owes && due && { registrationOwed: true as const }),
          ...(rail && { railPending: true as const }),
          ...(lapsed && { unregistered: true as const }),
          ...(shifting && { moving: true as const }),
        },
      }),
      ...(busy && { busy }),
      ...(addTag !== undefined && { addRunsOn: addTag }),
      prefs: set,
    }),
    sameState,
  )
  /** Deletes the page's data, behind a stopped wallet: an open store holds its files. */
  const wipe = async () => {
    resumed?.close()
    resumed = undefined
    await valueOf(wallet)?.stop()
    await deps.removeData()
  }
  /** A page opens one account: a second would share its PXE, and sign-out reloads the page. */
  let entered = false
  /** An interrupted sign-up's account whose claim failed again: the next log-in goes on with it. */
  let resumed: OpenedAccount | undefined
  /** The sign-in at `needsTag`: how its account names a typed tag, and the way on from there. */
  let naming:
    | {
        name: FoundAccount["name"]
        named(tag: string): void
        cancelled(e: WalletError): void
      }
    | undefined
  /** Fails at once when no account is signed in. */
  const signedIn = (): OpenedAccount => {
    const held = opened.get()
    if (!held) throw new WalletError("invariant", "no account is signed in")
    return held
  }
  /** The passkey a sign-up created, until the account that follows opens with it. */
  const created = heldPasskey()
  const createPasskey = async (ceremony: PasskeyCeremony | undefined, name: string) => {
    // The app signs with the passkey it creates, so it must not replace a signed-in account's.
    if (entered) throw new WalletError("invariant", "an account has signed in on this page")
    if (!ceremony) throw new WalletError("invariant", "no app to ask for a passkey")
    created.hold(await deps.createPasskey(ceremony, name))
    return null
  }
  /** A payment runs, from its request until its flow ends. */
  let paying = false
  /** Ends the request to a contact on its way, once the page that asked it closes. */
  let asking: AbortController | undefined
  /** A send the pay sheet prepared, held at its passkey until a `send` with the same params. */
  let prepared:
    | { key: string; at: number; made: Promise<Sent>; open(): void; cancel(): void }
    | undefined
  /**
   * When each dropped prepared send began, until its flow ends. A drop reaches the flow only at its
   * gate, so a dropped send's Operation runs on through its sync and simulation.
   */
  const draining = new Set<number>()
  /** Drops the prepared send, and waits until its Operation is gone. */
  const dropPrepared = async () => {
    const dropped = prepared
    prepared = undefined
    if (!dropped) return
    dropped.cancel()
    draining.add(dropped.at)
    await Promise.allSettled([dropped.made])
    draining.delete(dropped.at)
  }
  /** The account's running Operations, less the sends of dropped prepares. */
  const othersRunning = (held: OpenedAccount) =>
    held.running
      .get()
      .some((r) => !(r.flow === "send" && [...draining].some((at) => r.startedAt >= at)))
  /** The send the pay form makes now, as JSON, or none: the page prepares it once it holds still. */
  const draft = memoryStore<string | undefined>(undefined)
  /**
   * Runs the send `key` makes up to its gate, before the passkey: the entry sync, the simulation and
   * the TEE's attestation. Only while no other payment runs.
   */
  const prepareSend = (held: OpenedAccount, key: string) => {
    if (paying || othersRunning(held)) return
    const send = JSON.parse(key) as BridgedActions["send"]["params"]
    let open = () => {}
    let stop: (e: Error) => void = () => {}
    const gate = new Promise<void>((resolve, reject) => {
      open = resolve
      stop = reject
    })
    // A drop rejects the gate, which the send may not have reached.
    void Promise.allSettled([gate])
    const at = deps.now()
    const made = held.bridged
      .prepare()
      .then(() => held.bridged.payments.send.run(send, () => {}, gate))
    // ponytail: the prepared send holds the prover's user flow and the anchor it synced to, so it
    // lasts PREPARED_MS by the Page's clock; a later tap pays from scratch. Re-prepare if people linger.
    const waiting = new AbortController()
    void clockPasses(held.seconds, at + PREPARED_MS, waiting.signal).then((passed) => {
      if (passed && prepared?.made === made) void dropPrepared()
    })
    prepared = {
      key,
      at,
      made,
      open: () => {
        waiting.abort()
        open()
      },
      cancel: () => {
        waiting.abort()
        // `flowCancelled` drops the Operation of a flow cancelled this way.
        stop(new Error("Cancelled"))
      },
    }
    // A prepare that failed leaves the confirm to pay from scratch.
    void bestEffort("unknown", made).then((sent) => {
      if (sent || prepared?.made !== made) return
      waiting.abort()
      prepared = undefined
    })
  }
  /** Once the pay form holds still, swaps the prepared send for the one the form makes, if any. */
  const followDraft = (held: OpenedAccount) => {
    const settled = debounced(draft, PREPARE_AFTER_MS)
    return settled.subscribe(() => {
      const { key } = settled.get()
      if (prepared?.key === key) return
      void dropPrepared()
      if (key) prepareSend(held, key)
    })
  }
  /**
   * The prepared send, when `params` are its own. Any other drops it and pays at once: the passkey
   * must not wait for the dropped send to reach its gate.
   */
  const takePrepared = (kind: BusyWork, params: unknown) => {
    const ready = prepared
    if (kind === "send" && ready?.key === JSON.stringify(params)) {
      prepared = undefined
      return ready
    }
    void dropPrepared()
    return undefined
  }
  /**
   * Runs one of the Session's payments. One at a time: the sdk holds a send until the one before it
   * is in a block, and the app allows a signature for two minutes from its request
   * (internal-docs/mobile/README.md, "Signing a payment"). The Operations hold an earlier page's payment too.
   * The app holds background time until the payment's Operation holds the hash: from there the chain
   * decides.
   */
  const payment =
    <K extends BusyWork>(held: OpenedAccount, kind: K, { flow, run, about }: BridgedPayment<K>) =>
    async (params: BridgedActions[K]["params"]): Promise<BridgedActions[K]["result"]> => {
      // The app asks for the payment it queued, so the page no longer keeps it, whatever comes of it.
      void bestEffort("unknown", held.queued.asked())
      // A key's add spends the sponsored note while it moves the balance, as the web's action gate
      // says. A page without the multi-passkey flow runs no add.
      if (deps.multiPasskey) {
        if (held.moving.get()) throw new WalletError("backupPasskey.balanceMoving")
        if (held.switching.get() && (kind === "createPaylink" || kind === "moveSavings"))
          throw new WalletError(
            kind === "moveSavings" ? "backupPasskey.savingsWaits" : "backupPasskey.linkWaits",
          )
      }
      const ready = takePrepared(kind, params)
      if (paying)
        throw new WalletError(
          "operation.running",
          `a payment runs: ${deps.payment.run.get()?.kind}`,
        )
      if (!ready && othersRunning(held)) {
        const flows = held.running.get().map((r) => r.flow)
        throw new WalletError("operation.running", `running: ${flows.join(", ")}`)
      }
      type Paid = {
        amount: string
        tag?: unknown
        address?: unknown
        chainId?: unknown
        gas?: unknown
        move?: "in" | "out"
        vault?: unknown
      }
      const {
        amount,
        tag: typed,
        address,
        chainId,
        gas,
        move,
        vault,
      }: Paid = about?.(params) ?? (params as Paid)
      const { requestId, requesterPin } = params as { requestId?: unknown; requesterPin?: unknown }
      const tag = typeof typed === "string" ? normalizeTag(typed) : null
      deps.payment.hear({
        kind: "begin",
        work: kind,
        flow,
        amount,
        ...(tag && { tag }),
        ...(typeof requestId === "string" && requestId && { requestId }),
        ...(typeof requesterPin === "string" && requesterPin && { requesterPin }),
        ...(typeof address === "string" && { address }),
        ...(typeof chainId === "number" && { chainId }),
        ...(typeof gas === "string" && gas && { gas }),
        ...(move && { move }),
        ...(typeof vault === "string" && vault && { vault }),
        ...(ready && { startedAt: ready.at }),
      })
      const startedAt = deps.payment.run.get()?.startedAt ?? deps.now()
      const handed = new AbortController()
      // Set just before the `try`, whose `finally` alone clears it: a throw in between would leave it set.
      paying = true
      deps.payment.sending.set(true)
      try {
        ready?.open()
        const made = ready
          ? (ready.made as Promise<BridgedActions[K]["result"]>)
          : held.bridged
              .prepare()
              .then(() => run(params, (url) => deps.payment.hear({ kind: "link", url })))
        const hashed = until(
          held.bridged.stores.operations,
          ({ records }) =>
            records.some(
              (r) => r.flow === flow && r.startedAt >= startedAt && r.state !== "local",
            ) || undefined,
          handed.signal,
        )
        const sent = () => deps.payment.sending.set(false)
        void hashed.then(sent, sent)
        await deps.lifecycle.backgroundWork(kind, () => Promise.race([made, hashed]))
        return await made
      } catch (e) {
        const failure = failed(e, kind)
        deps.payment.hear({ kind: failure.code === "aborted" ? "aborted" : "failed", failure })
        throw e
      } finally {
        handed.abort()
        paying = false
        deps.payment.sending.set(false)
      }
    }
  const bridge = storeBridge(
    (): Bridged | undefined => {
      const held = opened.get()
      return (
        held && {
          stores: {
            ...held.bridged.stores,
            paymentRun: deps.payment.run,
            activity: held.activity.list,
            notifications: held.notifications.list,
            contacts: held.contacts.list,
            chats: held.activity.chats,
            deposits: held.deposits.list,
            savings: held.savings,
            invest: held.invest,
            investDeposit: held.investDeposits,
            fasterOffer: held.fasterOffer,
            requestLink: held.requestLink,
            keyAdd: derived(
              [keyAddOf(held).screen, phoneKeyMayOf(held), keyAddOf(held).adding],
              (screen, phoneKey, id) =>
                keyAddView(
                  screen,
                  phoneKey,
                  id === undefined ? undefined : isPhoneKeyId(id) ? "phoneKey" : "backupPasskey",
                  (e) => failed(e, "keyAdd").report,
                ),
            ),
          },
          actions: {
            send: payment(held, "send", held.bridged.payments.send),
            createPaylink: payment(held, "createPaylink", held.bridged.payments.createPaylink),
            claimPaylink: payment(held, "claimPaylink", {
              flow: "paylink-claim",
              run: async ({ id }) => {
                const sent = await links.claim(id)
                // Wallet's notice says what the account got, which a claim that paid for the @tag
                // leaves short of the paylink.
                const amount = links.received(id)
                if (amount) deps.payment.hear({ kind: "received", amount })
                return sent
              },
              about: links.about,
            }),
            cancelPaylink: payment(held, "cancelPaylink", held.bridged.payments.cancelPaylink),
            withdraw: payment(held, "withdraw", held.bridged.payments.withdraw),
            investWithdraw: payment(held, "investWithdraw", held.bridged.payments.investWithdraw),
            moveSavings: payment(held, "moveSavings", held.bridged.payments.moveSavings),
          },
        }
      )
    },
    (values) => deps.postStores?.(values),
    { linkClaim: links.view, linkRequest: requests.view },
  )
  /** When an Operation ends, the figure and the activity move. */
  const followEndings = (held: OpenedAccount) => {
    let running = new Set(held.running.get().map((r) => r.operationId))
    return held.running.subscribe(() => {
      const next = new Set(held.running.get().map((r) => r.operationId))
      if ([...running].some((id) => !next.has(id)))
        void bestEffort("balance.unread", held.refresh())
      running = next
    })
  }
  /**
   * Reloads the page onto `kept`, which the app holds in memory for the next page alone to open,
   * so the person stays signed in. Nothing is stored. A page the app took nothing from stays.
   */
  const reloadOnto = async (kept: KeptAccount) => {
    await deps.keeper?.handOff(kept)
    deps.reload()
  }
  /**
   * A key's add moves the account to its key set. Once the switch is saved, the app keeps the
   * set's account as Face ID or fingerprint unlock says, and the page opens again on it, where the
   * add's Task goes on, with unlock on or off. A sign-out meanwhile hands nothing over. A page
   * without the multi-passkey flow runs no add, so it follows none.
   */
  const followMove = (held: OpenedAccount) => {
    if (!deps.multiPasskey) return () => {}
    let reloading = false
    let stopped = false
    const moved = () => {
      const next = held.moved.get()
      if (!next || reloading) return
      reloading = true
      void keepFor({ ...held, kept: next }).then(async () => {
        if (!stopped) await bestEffort("unknown", reloadOnto(next))
      })
    }
    moved()
    const stop = held.moved.subscribe(moved)
    return () => {
      stopped = true
      stop()
    }
  }
  let stopEndings = () => {}
  let stopDraft = () => {}
  let stopMove = () => {}
  let stopBalance = () => {}
  let stopDropped = () => {}
  let stopFees = () => {}
  let stopRegistering = () => {}
  let stopOwed = () => {}
  let stopRail = () => {}
  let stopUnregistered = () => {}
  let stopMoving = () => {}
  let stopAddRuns = () => {}
  /** The booted wallet's note of a running add, read once; a failed read is read again. */
  let note: { booted: BootedWallet; tag: Promise<string | undefined> } | undefined
  const noteOf = (booted: BootedWallet) => {
    if (note?.booted !== booted) {
      const read = { booted, tag: booted.addNote() }
      note = read
      read.tag.catch(() => {
        if (note === read) note = undefined
      })
    }
    return note.tag
  }
  /** The open account the page last noted for, so each one writes its first answer. */
  let notedFor: OpenedAccount | undefined
  /** Notes outside the account whether a key's add runs on the open account, once it can tell. */
  const noteAdd = (held: OpenedAccount) => {
    const runs = held.addRuns.get()
    const booted = valueOf(wallet)
    if (runs === undefined || !booted) return
    const tag = runs ? held.tag ?? held.address : undefined
    if (notedFor === held && addRunsOn.get() === tag) return
    notedFor = held
    addRunsOn.set(tag)
    note = { booted, tag: Promise.resolve(tag) }
    void bestEffort("unknown", booted.noteAdd(tag))
  }
  /** Shows the welcome the note each booted wallet read, while no account is open. */
  let shown: BootedWallet | undefined
  const showAddNote = () => {
    const booted = valueOf(wallet)
    if (!booted || booted === shown) return
    shown = booted
    void bestEffort("unknown", noteOf(booted)).then((tag) => {
      if (valueOf(wallet) === booted && !opened.get()) addRunsOn.set(tag)
    })
  }
  const stopAddNote = deps.multiPasskey ? wallet.subscribe(showAddNote) : () => {}
  /**
   * Refuses a step that would delete the records of a key's add that runs on this phone. It waits
   * for the note, and refuses when the note can't be read. A page without the multi-passkey flow
   * runs no add, so it holds nothing.
   */
  const holdForAdd = async (booted: BootedWallet) => {
    if (!deps.multiPasskey) return
    if (addRunsOn.get() === undefined && (await noteOf(booted)) === undefined) return
    throw new WalletError("backupPasskey.attemptPending", "a key's add runs on this phone")
  }
  /**
   * The app keeps the signed-in account's key for Face ID or a fingerprint unless the person
   * turned that off. A phone with neither set up keeps none, and the account stays open either way.
   */
  const keepFor = async (held: OpenedAccount | undefined) => {
    const { keeper } = deps
    if (!keeper) return
    if (!prefs.get().biometricUnlock) await bestEffort("unknown", keeper.forget())
    else if (held) await bestEffort("unknown", keeper.keep(held.kept))
  }
  /** Shows the app the account a sign-in or a sign-up opened. */
  const publish = async (held: OpenedAccount): Promise<SignedInAccount> => {
    // The app's payment Stores show the payment an earlier page left, as this page's own.
    const left = await bestEffort("unknown", held.bridged.lastPayment(pageStart))
    if (left) deps.payment.hear({ kind: "restored", run: left })
    openedAt.set(deps.now())
    balance.set(held.balance.get())
    stopBalance = held.balance.subscribe(() => balance.set(held.balance.get()))
    dropped.set(held.queued.dropped.get())
    stopDropped = held.queued.dropped.subscribe(() => dropped.set(held.queued.dropped.get()))
    registering.set(held.registering.get())
    stopRegistering = held.registering.subscribe(() => registering.set(held.registering.get()))
    registrationOwed.set(held.registrationOwed.get())
    stopOwed = held.registrationOwed.subscribe(() =>
      registrationOwed.set(held.registrationOwed.get()),
    )
    railPending.set(held.railPending.get())
    stopRail = held.railPending.subscribe(() => railPending.set(held.railPending.get()))
    unregistered.set(held.unregistered.get())
    stopUnregistered = held.unregistered.subscribe(() => unregistered.set(held.unregistered.get()))
    if (deps.multiPasskey) {
      moving.set(held.moving.get())
      stopMoving = held.moving.subscribe(() => moving.set(held.moving.get()))
      noteAdd(held)
      stopAddRuns = held.addRuns.subscribe(() => noteAdd(held))
    }
    fees.set(held.feesTooHigh.get())
    stopFees = held.feesTooHigh.subscribe(() => fees.set(held.feesTooHigh.get()))
    opened.set(held)
    stopEndings = followEndings(held)
    stopDraft = followDraft(held)
    await keepFor(held)
    stopMove = followMove(held)
    const slot = deps.multiPasskey ? held.phoneKeySlot : undefined
    return {
      address: held.address,
      ...(held.tag && { tag: held.tag }),
      ...(slot !== undefined && { phoneKeySlot: slot }),
    }
  }
  /**
   * Opens the account `find` gives: a passkey's, `finding` it on L1 first, or the one the app
   * `kept`, which goes straight to `opening`. A page opens one account. With `ticket`, the marker of
   * the paylink the account's interrupted sign-up bound, it claims the account's tag first.
   */
  const enter = async (
    find: (booted: BootedWallet) => Promise<FoundAccount>,
    kept = false,
    ticket?: TicketSignupStash,
  ): Promise<EnteredAccount> => {
    if (entered) throw new WalletError("invariant", "an account has signed in on this page")
    entered = true
    const first: SignInStep = kept ? "opening" : "finding"
    /** The app draws each step, timed from when it began. */
    const step = (next: SignInStep) => {
      if (signingIn.get()?.step !== next)
        signingIn.set({ step: next, since: deps.now(), ...(kept && { kept: true as const }) })
    }
    try {
      // The app may ask while the wallet boots, and its answer waits here.
      step(valueOf(wallet) ? first : "waiting")
      let booted = await wallet.ready()
      step(first)
      let found = await find(booted)
      const { name } = found
      // Only the tag's hash is on chain, so a passkey that carries none of it waits for the
      // person, before anything deletes another account's data.
      const tag =
        found.tag ??
        (await new Promise<string>((named, cancelled) => {
          naming = { name, named, cancelled }
          step("needsTag")
        }))
      if (found.stale) {
        await holdForAdd(booted)
        step("clearing")
        try {
          await wipe()
        } finally {
          // Also after a failed wipe, whose wallet has stopped.
          wallet.retry()
        }
        booted = await wallet.ready()
        found = await find(booted)
        if (found.stale)
          throw new WalletError("invariant", "the emptied PXE still holds another account")
      }
      step("opening")
      // Read while the account opens, which takes longer, and waited for only a moment after, so
      // the reply still follows the account's state at once.
      if (ticket) stashTicketSignup(booted.page.platform.storage.tabStash, ticket)
      const opening = resumed ? Promise.resolve(resumed) : found.open(tag)
      const listed = bestEffort("unknown", found.passkeys(tag, opening))
      const opened = await opening
      if (ticket) {
        resumed = opened
        await opened.claimTag(undefined, () => {}, ticket)
      }
      resumed = undefined
      const passkeys = await Promise.race([listed, pause(PASSKEYS_WAIT_MS)])
      const signedIn = await publish(opened)
      return { ...signedIn, ...(passkeys && passkeys.length > 0 && { passkeys }) }
    } catch (e) {
      entered = false
      throw e
    } finally {
      naming = undefined
      signingIn.set(undefined)
    }
  }
  /**
   * The sign-up that failed, kept from its last step: its drawn tag, its passkey, and its account
   * once open, which waits for its tag before the app sees it.
   */
  let joined: {
    drawn?: DrawnTag
    /** The @tag the person picked over the drawn one, folded. */
    picked?: string
    /** The shown paylink's sign-up offer was read: the first try's read decides the route. */
    routed?: true
    /** How the shown paylink offered to pay for the @tag, as that read found it. */
    offered?: TicketSignupStash
    creation?: PasskeyCreation
    /** The second key the person added, or null when they went on without one. */
    second?: SecondKey | null
    held?: OpenedAccount
    /** A paylink's sign-up: its marker, and the binding of the link to the account in `page`. */
    ticket?: {
      marker: TicketSignupStash
      binding?: TicketAccountCreation
      page?: BootedWallet["page"]
      bound?: true
    }
  } = {}
  /** The sign-up's draw in flight, which a tag step's ask and the sign-up share. */
  let drawing: Promise<DrawnTag> | undefined
  const draw = (booted: BootedWallet): Promise<DrawnTag> =>
    joined.drawn
      ? Promise.resolve(joined.drawn)
      : (drawing ??= booted.drawTag().then(
          (drawn) => {
            drawing = undefined
            joined.drawn = drawn
            deps.usage.signupEvent("onboarding_tag_drawn")
            return drawn
          },
          (e: unknown) => {
            drawing = undefined
            throw e
          },
        ))
  /** The sign-up that waits at `choosing` for the person's second key. */
  let choosing:
    | {
        tag: string
        creation: PasskeyCreation
        /** The second keys the page offers. */
        phoneKey: boolean
        /** The new account's phone key slot, when the app offers a phone key. */
        slot?: string
        backupPasskey: boolean
        /** Seals the account's key to the second key. */
        seal(second: BackupKeyCreation): Promise<SecondKey>
        chose(second: SecondKey | null): void
        step(next: "choosing" | "adding"): void
        adding: boolean
      }
    | undefined
  /** Refuses a request of the multi-passkey flow in a page built without it. */
  const multiPasskeyOnly = () => {
    if (!deps.multiPasskey) throw new WalletError("invariant", "the page has no multi-passkey flow")
  }
  /** When the app first offered this page's sign-up, which the sign-up funnel times it from. */
  let offeredAt: number | undefined
  /** The sign-up's tries on this page. */
  let tries = 0
  /**
   * Creates an account and opens it: draws its tag, has the app create its passkey, opens the
   * account and claims the tag. A failed step keeps what the steps before it made, so trying
   * again goes on from there. A page opens one account. From the shown paylink `link`, the link pays
   * the tag when its sign-up offers that, its golden ticket or the tag's own price: the link is
   * bound to the account around its passkey, as on the web, and the Session's claim of the link pays
   * the registration. The first try decides, so a retry keeps its route.
   */
  const signUp = async (
    ceremony: PasskeyCeremony | undefined,
    offer: SecondKeyOffer | undefined,
    link: string | undefined,
    picked: string | undefined,
  ): Promise<EnteredAccount> => {
    if (!ceremony) throw new WalletError("invariant", "no app to ask for a passkey")
    if (signingUp.get()) throw new WalletError("operation.running", "a sign-up is running")
    // An account the sign-up opened is this page's one.
    if (entered && !joined.held)
      throw new WalletError("invariant", "an account has signed in on this page")
    if (link && !joined.routed) {
      const marker = links.ticket(link)
      if (marker) joined.offered = marker
      joined.routed = true
    }
    if (picked !== undefined && !joined.creation) {
      const tag = normalizeTag(picked)
      if (tag === null) throw new WalletError("name.invalid", picked)
      if (tag === joined.drawn?.tag) delete joined.picked
      else joined.picked = tag
    }
    if (!joined.creation) {
      // As on the web, the link pays for the @tag the person keeps or picks: a golden ticket for any
      // free tag, else the note pays the tag's own price, a picked tag's at a chosen name's price.
      const { offered } = joined
      if (!offered) delete joined.ticket
      else joined.ticket ??= { marker: offered }
    }
    const ticket = joined.ticket
    // The claim server binds no ticket to a drawn tag, so one would be spent for nothing.
    if (ticket && !ticket.marker.paid && !joined.picked)
      throw new WalletError("invariant", "a golden ticket pays for a typed @tag")
    const route = ticket ? "ticket" : "random"
    entered = true
    const startedAt = (offeredAt ??= deps.now())
    deps.usage.signupEvent("onboarding_create_attempted", {
      attempt: ++tries === 1 ? "1" : "2+",
      ...(ticket && { entry: "ticket" }),
    })
    const step = (next: SignUpStep, shown: Omit<EngineSignUp, "step" | "since"> = {}) =>
      signingUp.set({
        step: next,
        since: deps.now(),
        ...shown,
      })
    try {
      step(valueOf(wallet) ? "drawing" : "waiting")
      let booted = await wallet.ready()
      // A new account would delete a running add's records, so no passkey is made for it.
      if (!joined.held) await holdForAdd(booted)
      if (!joined.picked && !joined.drawn) {
        step("drawing")
        await draw(booted)
      }
      const named = joined.picked ? { tag: joined.picked } : joined.drawn
      if (!named) throw new WalletError("invariant", "the sign-up has no @tag")
      const { tag } = named
      const grantToken = joined.picked ? undefined : joined.drawn?.grantToken
      let accountFrom = deps.now()
      /**
       * Binds the link to the account in `at`'s page and stashes it for that page's Session. A wipe
       * deletes the binding with its page's data, so the page that opens the account binds it again.
       */
      const bind = async (at: BootedWallet, link: NonNullable<typeof ticket>) => {
        const { page } = at
        stashTicketSignup(page.platform.storage.tabStash, link.marker)
        const own = { database: page.database, device: page.ticketKeys }
        const { rpId } = page.config
        const { fragment } = link.marker
        // A try whose sheet closed, or whose page ended, left one that bound no account.
        const left = ticketSignupAttempt(own, rpId, fragment)
        const binding = await beginTicketAccount(
          own,
          rpId,
          fragment,
          tag,
          isTicketSignupCreating(left) ? { restarting: left.attemptId } : {},
        )
        link.binding = binding
        link.page = page
        return binding
      }
      if (!joined.creation) {
        // Saved before the passkey sheet opens.
        if (ticket) await bind(booted, ticket)
        step("creating", { tag })
        joined.creation = await deps.createPasskey(ceremony, tag)
      }
      const choose = joined.second === undefined
      const creation = joined.creation
      const slot =
        choose && offer?.phoneKey === true ? await booted.phoneKeySlot(creation) : undefined
      const phoneKey = !!slot && (await phoneKeyFree(deps.phoneKey, slot, []))
      const backupPasskey = offer?.backupPasskey === true
      if (choose && (phoneKey || backupPasskey)) {
        const shown = { tag, passkey: passkeyFacts(creation), ...(phoneKey && { phoneKey }) }
        const choiceFrom = deps.now()
        step("choosing", shown)
        joined.second = await new Promise<SecondKey | null>((chose) => {
          choosing = {
            tag,
            creation,
            phoneKey,
            ...(slot && { slot }),
            backupPasskey,
            seal: (second) => booted.sealSecondKey(creation, second, new AbortController().signal),
            chose,
            step: (next) => step(next, shown),
            adding: false,
          }
        })
        // As on the web, the account's time leaves out the backup choice, and the total keeps it.
        accountFrom += deps.now() - choiceFrom
      }
      const second = joined.second ?? undefined
      if (!joined.held) {
        step("opening", { tag })
        let found = await booted.created(joined.creation, second)
        if (found.stale) {
          await holdForAdd(booted)
          try {
            await wipe()
          } finally {
            // Also after a failed wipe, whose wallet has stopped.
            wallet.retry()
          }
          booted = await wallet.ready()
          found = await booted.created(joined.creation, second)
          if (found.stale)
            throw new WalletError("invariant", "the emptied PXE still holds another account")
        }
        joined.held = await found.open(tag)
        deps.usage.signupEvent("onboarding_account_created", {
          mode: "create",
          route,
          duration_ms: deps.now() - accountFrom,
        })
      }
      if (ticket && !ticket.bound) {
        const binding =
          ticket.binding && ticket.page === booted.page
            ? ticket.binding
            : await bind(booted, ticket)
        // The ticket is spent on this account only once the binding names it.
        await binding.complete({
          credentialId: joined.creation.created.credentialId,
          l2Address: joined.held.address,
        })
        ticket.bound = true
      }
      step("claiming", { tag })
      let lap = deps.now()
      const onStage = (stage: SignupStage) => {
        if (stage === "ticket_prove") return step("proving", { tag })
        if (signingUp.get()?.step === "proving") step("claiming", { tag })
        if (!isRegistrationStage(stage)) return
        const at = deps.now()
        deps.usage.signupEvent("onboarding_oxide_stage", { stage, prev_stage_ms: at - lap })
        lap = at
      }
      await joined.held.claimTag(grantToken, onStage, ticket?.marker)
      const signedUp = await publish(joined.held)
      const made = joined.creation && createdPasskey(joined.creation.created)
      joined = {}
      drawing = undefined
      deps.usage.signupEvent("onboarding_completed", {
        total_duration_ms: deps.now() - startedAt,
        named: true,
        resumed: false,
      })
      deps.usage.signupEvent("wallet_entered", { entry: "direct" })
      return { ...signedUp, ...(made && { passkeys: [made] }) }
    } catch (e) {
      // As on the web, a closed passkey sheet is no failure, and a passkey's is its own step's. iOS's
      // refusal for an unverified domain is the app's, so it counts here under its own code.
      const at = !joined.drawn && !joined.picked ? "draw" : !joined.held ? "account" : "claim"
      const code = failureCode(e)
      if (isPasskeyUnverified(e)) {
        deps.usage.signupEvent("onboarding_failed", { step: at, code: PASSKEY_UNVERIFIED_CODE })
        void reportUnverified("signUp")
      } else if (
        code &&
        toFailure(e).code !== "aborted" &&
        !(at === "account" && code.startsWith("passkey_"))
      )
        deps.usage.signupEvent("onboarding_failed", { step: at, code })
      if (!joined.held) entered = false
      throw e
    } finally {
      signingUp.set(undefined)
    }
  }
  /**
   * Has the app make a phone key in `phone`'s slot and hands it to `save`. The phone deletes it
   * when `save` refuses it, since no account lists it then.
   */
  const savePhoneKey = async <T>(
    phone: AccountPhone,
    save: (creation: BackupKeyCreation) => Promise<T>,
  ): Promise<T> => {
    const made = await phone.host.make(phone.slot)
    if (!made) throw new WalletError("aborted", "the phone key prompt was closed")
    try {
      return await save(phoneKeyCreation(made))
    } catch (e) {
      await bestEffort("unknown", phone.host.forget())
      throw e
    }
  }
  /** `phoneKeyFree` for `held`'s slot, keys and running add. */
  const phoneKeyFreeFor = (held: OpenedAccount) =>
    held.phone
      ? phoneKeyFree(
          held.phone.host,
          held.phone.slot,
          held.kept.passkeys,
          keyAddOf(held).adding.get(),
        )
      : Promise.resolve(false)
  /**
   * Makes the key a later add asks for and hands it to `save`: a phone key in the account's slot
   * (`savePhoneKey`), or a backup passkey outside the passkey that signed in.
   */
  const makeKey = async <T>(
    held: OpenedAccount,
    key: KeyAddKey,
    save: (creation: BackupKeyCreation) => Promise<T>,
  ): Promise<T> => {
    const { kept, phone } = held
    if (key.key === "phoneKey") {
      if (!phone || !(await phoneKeyFreeFor(held)))
        throw new WalletError("invariant", "this phone can't make a phone key")
      return savePhoneKey(phone, save)
    }
    if (key.key !== "backupPasskey" || (key.where !== "securityKey" && key.where !== "manager"))
      throw new WalletError("invariant", "a key's add makes a phone key or a backup passkey")
    const ceremony = deps.backupCeremony({ exclude: kept.credentialId, where: key.where })
    if (!ceremony) throw new WalletError("invariant", "no app to ask for a passkey")
    return save(await deps.createBackupPasskey(ceremony, { name: kept.tag, where: key.where }))
  }
  /** Each open account's later key add, built when the app first asks for it. */
  const keyAdds = new WeakMap<OpenedAccount, KeyAdd<KeyAddKey>>()
  const keyAddOf = (held: OpenedAccount): KeyAdd<KeyAddKey> => {
    const built = keyAdds.get(held)
    if (built) return built
    const add = openKeyAdd<KeyAddKey>({
      session: held.claim.session,
      masterKey: () => hexToBytes(held.kept.msk),
      create: (key, save) => makeKey(held, key, save),
      // Its records' read again keeps the person signed in, as the switch's reload does.
      reload: () =>
        void bestEffort("unknown", deps.keeper?.handOff(held.kept) ?? Promise.resolve()).then(() =>
          deps.reload(),
        ),
      noteAs: held.tag ?? held.address,
    })
    keyAdds.set(held, add)
    return add
  }
  /**
   * Whether the account may make a phone key, read again whenever the add's saved key changes: a
   * phone key made for an attempt stays in the account's slot after a cancel, and the next make
   * takes its place.
   */
  const phoneKeyMayOf = (held: OpenedAccount) =>
    liveStore(false, {
      whileSubscribed: (set) => {
        const read = () => void phoneKeyFreeFor(held).then(set)
        read()
        return keyAddOf(held).adding.subscribe(read)
      },
    })
  /** Has the app make a phone key, and seals the account's key to it. */
  const addPhoneKey = async (waiting: NonNullable<typeof choosing>): Promise<SecondKey> => {
    const { phoneKey } = deps
    if (!phoneKey || !waiting.slot) throw new WalletError("invariant", "no app to make a phone key")
    return savePhoneKey({ host: phoneKey, slot: waiting.slot }, waiting.seal)
  }
  /**
   * Has the app create a backup passkey `where` the person picked, outside the sign-up passkey's
   * manager, and seals the account's key to it. A passkey the web's rules refuse, or whose seal
   * failed, stays where it was made: the page can't delete it.
   */
  const addBackupPasskey = async (
    waiting: NonNullable<typeof choosing>,
    where: BackupPlace,
  ): Promise<{ second: SecondKey; backup: SignUpPasskey }> => {
    const { created } = waiting.creation
    const ceremony = deps.backupCeremony({ exclude: created.credentialId, where })
    if (!ceremony) throw new WalletError("invariant", "no app to ask for a passkey")
    const backup = await deps.createBackupPasskey(ceremony, {
      name: waiting.tag,
      ...(created.aaguid && { signUpAaguid: created.aaguid }),
      where,
    })
    const second = await waiting.seal(backup).catch((e: unknown) => {
      // The backup passkey exists from here on, so a failure says so. The web refuses a backup whose
      // id no backup key carries: the person picks another place.
      throw markPasskeyWritten(
        e instanceof BackupCredentialIdLengthError
          ? new WalletError("passkey.backupRefused", diagnosticText(e), { cause: e })
          : e,
      )
    })
    return {
      second,
      backup: passkeyFacts({ ...backup, backupEligible: backup.created.backupEligible === true }),
    }
  }
  const handlers: Handlers = {
    storeSubscribe: async (params) => {
      if (params.store === "keyAdd") multiPasskeyOnly()
      return bridge.subscribe(params)
    },
    storeUnsubscribe: async (params) => bridge.unsubscribe(params),
    blockNumber: async () => (await wallet.ready()).blockNumber(),
    async retryBoot() {
      // A retry while a boot runs would abort it, and one once ready would boot again.
      if (wallet.get().status === "failed") wallet.retry()
      return null
    },
    signIn: (assertion) =>
      enter((booted) => booted.find(assertion), false, links.resuming(assertion.credentialId)),
    async phoneKeySignIn(params) {
      multiPasskeyOnly()
      // The switch that keeps no account for Face ID also opens none with a phone key.
      if (!prefs.get().biometricUnlock)
        throw new WalletError("account.unlockFailed", "unlock with Face ID is off")
      const ask = phoneKeyAsk(params)
      return enter((booted) => booted.findByPhoneKey(ask))
    },
    async reopen(params) {
      try {
        // A key the switch turned off opens nothing, even when the phone failed to delete it.
        if (!prefs.get().biometricUnlock)
          throw new WalletError("account.unlockFailed", "unlock with Face ID is off")
        const kept = keptAccount(params)
        return await enter((booted) => booted.reopen(kept), true)
      } catch (e) {
        // A key that opens no account here opens none at a later launch either.
        if (e instanceof WalletError && e.code === "account.unlockFailed")
          await bestEffort("unknown", deps.keeper?.forget() ?? Promise.resolve())
        throw e
      }
    },
    async signInAction(params) {
      const waiting = naming
      if (!waiting) throw new WalletError("invariant", "no sign-in waits for a tag")
      if (params.action === "cancel") {
        naming = undefined
        waiting.cancelled(new WalletError("aborted", "the sign-in was cancelled at its tag"))
        return null
      }
      const tag = waiting.name(params.tag)
      if (!tag) {
        const at = signingIn.get()
        if (at) signingIn.set({ ...at, wrongTag: params.tag })
        return null
      }
      naming = undefined
      waiting.named(tag)
      return null
    },
    async signOut() {
      const held = opened.get()
      // Remove on the welcome, with no account open, deletes what a running add goes on from.
      if (!held && deps.multiPasskey) await holdForAdd(await wallet.ready())
      stopMove()
      // The same account's next sign-in finds a running add's records and goes on with its move,
      // which nothing else makes once they are gone. A page without the multi-passkey flow runs no
      // add.
      const adding = !!deps.multiPasskey && held?.adding.get() === true
      held?.close()
      try {
        // The kept key goes first: it would open the account again at the next launch. The data
        // goes, unless an add runs, even if the key stayed, and the reply says so.
        const kept = await deps.keeper?.forget().then(
          () => undefined,
          (e: unknown) => ({ e }),
        )
        if (!adding) await wipe()
        if (kept) throw kept.e
      } finally {
        // Also after a failed wipe: its wallet has stopped, and the reply says the data stayed.
        deps.reload()
      }
      return null
    },
    createPasskey: ({ name }) => createPasskey(deps.ceremony, name),
    signUp: (params) =>
      signUp(
        deps.ceremony,
        deps.multiPasskey ? params?.secondKey : undefined,
        params?.link,
        params?.tag,
      ),
    async signUpTag() {
      if (entered && !joined.held)
        throw new WalletError("invariant", "an account has signed in on this page")
      const drawn = await draw(await wallet.ready())
      return { tag: drawn.tag }
    },
    async checkTag({ tag }) {
      const handle = normalizeTag(tag)
      if (handle === null) return { status: "invalid" }
      return { status: tagStatus(await (await wallet.ready()).checkTag(handle)) }
    },
    async signUpAction(choice) {
      multiPasskeyOnly()
      const waiting = choosing
      if (!waiting) throw new WalletError("invariant", "no sign-up waits for a second key")
      if (waiting.adding) throw new WalletError("operation.running", "a second key is being added")
      if (choice.action === "skip") {
        choosing = undefined
        waiting.chose(null)
        return null
      }
      if (!waiting[choice.action])
        throw new WalletError("invariant", `the sign-up offers no ${choice.action}`)
      waiting.adding = true
      waiting.step("adding")
      try {
        const added: { second: SecondKey; backup?: SignUpPasskey } =
          choice.action === "phoneKey"
            ? { second: await addPhoneKey(waiting) }
            : await addBackupPasskey(waiting, choice.where)
        choosing = undefined
        waiting.chose(added.second)
        return added.backup ?? null
      } catch (e) {
        // The sheet stays up: the person picks again, or goes on without a second key.
        waiting.step("choosing")
        throw e
      } finally {
        waiting.adding = false
      }
    },
    async signUpOffered() {
      if (offeredAt === undefined) {
        offeredAt = deps.now()
        deps.usage.signupEvent("onboarding_started", { entry: "direct" })
      }
      return null
    },
    async createPasskeyFromRecord(record) {
      const name = decodeUserHandle(hexToBytes(record.userHandle))
      if (!name) throw new WalletError("invariant", "the recorded passkey carries no name")
      return createPasskey(recordedCeremony(record), name)
    },
    findTag: async (query) => signedIn().findTag(query),
    addContact: async (contact) => signedIn().contacts.addContact(contact),
    renameContact: async (name) => signedIn().contacts.renameContact(name),
    removeContact: async (query) => signedIn().contacts.removeContact(query),
    declineRequest: async (request) => signedIn().requests.declineRequest(request),
    cancelRequest: async (request) => signedIn().requests.cancelRequest(request),
    remindRequest: async (request) => signedIn().requests.remindRequest(request),
    renameL1Wallet: async (name) => signedIn().contacts.renameL1Wallet(name),
    createRequestLink: async (request) => signedIn().createRequestLink(request),
    async shareRequestLink({ id }) {
      const held = signedIn()
      const startedAt = deps.now()
      const { url, publishing } = held.shareRequestLink(id)
      // Whoever shares a link leaves the app at once, so its publish holds background time as a
      // payment does: until its Operation holds the transaction's hash, or it ends before that.
      if (publishing) {
        const sent = derived(
          [held.bridged.stores.operations, publishing] as const,
          ({ records }, running) =>
            !running ||
            records.some(
              (r) => r.flow === "request-link" && r.startedAt >= startedAt && r.state !== "local",
            ),
        )
        void deps.lifecycle.backgroundWork("shareRequestLink", () =>
          until(sent, (done) => done || undefined),
        )
      }
      return { url }
    },
    async requestFromContact(request) {
      const asked = new AbortController()
      asking = asked
      try {
        return await signedIn().requestFromContact(request, asked.signal)
      } finally {
        if (asking === asked) asking = undefined
      }
    },
    async abandonContactRequest() {
      asking?.abort()
      return null
    },
    async withdrawOpened() {
      deps.usage.event("withdraw_opened", { method: "picker" })
      return null
    },
    quoteWithdrawal: async (to) => signedIn().quoteWithdrawal(to),
    withdrawNetworks: async () => signedIn().withdrawNetworks(),
    quoteWithdrawalArrival: async (ask) => signedIn().quoteWithdrawalArrival(ask),
    quoteSavingsMove: async (ask) => signedIn().quoteSavingsMove(ask),
    readInvest: async () => {
      await signedIn().readInvest()
      return null
    },
    investChart: async (ask) => signedIn().investChart(ask),
    investMarket: async (ask) => signedIn().investMarket(ask),
    investDeposit: async (ask) => signedIn().investDeposit(ask),
    quoteInvestWithdrawal: async (ask) => signedIn().quoteInvestWithdrawal(ask),
    notificationsAction: async (params) => signedIn().notifications.action(params),
    async prepareSend({ send }) {
      draft.set(send && JSON.stringify(send))
      return null
    },
    async queueAction(params) {
      const { queued } = signedIn()
      if (params.action === "forget") {
        await queued.forget()
        return null
      }
      const payment = queuedOf(params)
      if (!payment) throw new WalletError("invariant", "the queued payment is not one")
      await queued.hold(payment)
      return null
    },
    async savePrefs(changes) {
      const before = prefs.get()
      const next = { ...before, ...changes }
      prefs.set(next)
      bestEffortSync("storage.unavailable", () => deps.prefs.write(next), undefined)
      if (next.biometricUnlock !== before.biometricUnlock) await keepFor(opened.get())
      return null
    },
    async readScan({ text }) {
      const reading = await signedIn().readScan(text)
      // A paylink's or a request's fragment stays here, as a link the phone opened does.
      return reading.kind === "paylink" || reading.kind === "request"
        ? { kind: reading.kind, id: inbox.hold(reading) }
        : reading
    },
    openLink: async ({ url }) => (typeof url === "string" ? inbox.open(url) : { kind: "unknown" }),
    async showLink({ id }) {
      inbox.show(id)
      return null
    },
    async closeLink({ id }) {
      inbox.close(id)
      return null
    },
    async readLinkAgain({ id }) {
      if (requests.view.get()?.id === id) requests.readAgain(id)
      else links.readAgain(id)
      return null
    },
    async sendReport({ failure, title }) {
      const held = reportable.get(failure)
      if (!held)
        throw new WalletError("invariant", "the page no longer holds the failure to report")
      const { error, context } = held
      return deps.usage.report({
        title,
        message: toFailure(error).code,
        error,
        context,
        origin: deps.origin,
      })
    },
    async failureTrace({ failure }) {
      const held = reportable.get(failure)
      if (!held) throw new WalletError("invariant", "the page no longer holds the failure to trace")
      const lines = [`context: ${held.context}`]
      let error: unknown = held.error
      for (let depth = 0; error !== undefined && depth < 5; depth++) {
        lines.push(error instanceof Error && error.stack ? error.stack : diagnosticText(error))
        error = error instanceof Error ? error.cause : undefined
        if (error !== undefined) lines.push("caused by:")
      }
      return lines.join("\n")
    },
    async reportPasskeyUnverified({ method }) {
      deps.usage.signupEvent("login_failed", {
        method: method === "pinned" ? "pinned" : "chooser",
        code: PASSKEY_UNVERIFIED_CODE,
      })
      return reportUnverified("signIn")
    },
    async reportPageLoss({ losses }) {
      if (prefs.get().analyticsConsent !== true) return false
      return deps.usage.report({
        title: PAGE_LOSS_TITLE,
        message: `page.lost x${losses}`,
        context: "pageLoss",
        origin: deps.origin,
      })
    },
    reportCrash: ({ title, name, message }) =>
      deps.usage.report({
        title,
        message: `${name}: ${message}`,
        context: "crash",
        origin: deps.origin,
      }),
    accountProtection: async () => {
      multiPasskeyOnly()
      return signedIn().protection()
    },
    async keyAdd(params) {
      multiPasskeyOnly()
      const add = keyAddOf(signedIn())
      switch (params.action) {
        case "start":
          add.start()
          break
        case "leave":
          add.leave()
          break
        case "check":
          add.check()
          break
        case "cancel":
          await add.cancel()
          break
        case "finish":
          await add.finish()
          break
        case "dismiss":
          add.dismiss()
          break
        case "retryRead":
          add.retryRead(params.read)
          break
        default:
          throw new WalletError("invariant", "no such action on a key's add")
      }
      return null
    },
    async keyAddCreate(key) {
      multiPasskeyOnly()
      await keyAddOf(signedIn()).add(key)
      return null
    },
    async keyAddSign({ step }) {
      multiPasskeyOnly()
      const add = keyAddOf(signedIn())
      if (step === "approve") await add.approve()
      else if (step === "fund") await add.fund()
      else if (step === "move" || step === "retry") await add.move(step === "retry")
      else throw new WalletError("invariant", "no such signed step on a key's add")
      return null
    },
    depositTokens: async () => signedIn().deposits.tokens(),
    depositAddress: async ({ token }) => signedIn().deposits.address(token),
  }
  // The account the last page handed over opens as a kept one does, before the first state posts.
  const { handed } = deps
  if (handed)
    void bestEffort(
      "account.unlockFailed",
      enter((booted) => booted.reopen(keptAccount(handed)), true),
    )
  return {
    state,
    async request(method, params) {
      try {
        const run = Object.hasOwn(handlers, method)
          ? handlers[method as keyof Handlers]
          : bridge.action(method)
        if (!run) throw new WalletError("invariant", `no request named ${method}`)
        const value = await run(parse(params) as never)
        return JSON.stringify({ ok: true, value })
      } catch (e) {
        // A sign-out reloads the page, which then holds no failure the app could report.
        const failure = method === "signOut" ? failureOf(e) : failed(e, method)
        return JSON.stringify({ ok: false, failure })
      }
    },
    lifecycle: deps.lifecycle.hear,
    stay: deps.lifecycle.stay,
    close() {
      bridge.close()
      links.close()
      requests.close()
      stopEndings()
      stopDraft()
      stopMove()
      stopBalance()
      stopDropped()
      stopFees()
      stopRegistering()
      stopOwed()
      stopRail()
      stopUnregistered()
      stopMoving()
      stopAddRuns()
      stopAddNote()
      opened.get()?.close()
      joined.held?.close()
      resumed?.close()
      wallet.close()
    },
  }
}
