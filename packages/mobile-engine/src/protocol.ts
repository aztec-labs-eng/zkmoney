/**
 * The bridge between the wallet page and the app that hosts it. Types only, with no package
 * imports: the app sits outside the workspace and reads these files through a path in its
 * tsconfig. Each area types its state and requests in `protocol/<area>.ts`, and this file joins
 * them (internal-docs/mobile/README.md, "A flow on the bridge"). The one value is the signing policy in
 * `protocol/signing.ts`, a literal the build also writes for the app's native module.
 */
import type {
  AccountRequests,
  EngineBalance,
  EngineSignIn,
  SignedInAccount,
} from "./protocol/account"
import type { ActivityRequests } from "./protocol/activity"
import type { ContactRequests } from "./protocol/contacts"
import type { DepositRequests } from "./protocol/deposits"
import type { InvestRequests } from "./protocol/invest"
import type { EngineBusy } from "./protocol/lifecycle"
import type { LinkRequests } from "./protocol/links"
import type { NotificationRequests } from "./protocol/notifications"
import type { PasskeyCreationRequests } from "./protocol/passkeyCreation"
import type { PaymentRequests, QueuedPayment } from "./protocol/payments"
import type { EnginePrefs, PrefsRequests } from "./protocol/prefs"
import type { ProtectionRequests } from "./protocol/protection"
import type { KeyAddRequests } from "./protocol/keyAdd"
import type { ReportRequests } from "./protocol/reports"
import type { SavingsMoveRequests } from "./protocol/savingsMove"
import type { ScanRequests } from "./protocol/scan"
import type { EngineSignUp, SignUpRequests } from "./protocol/signUp"
import type { signedRequests } from "./protocol/signing"
import type { SplitRequests } from "./protocol/splits"
import type { WithdrawRequests } from "./protocol/withdraw"
import type { BridgedActions, StoreRequests } from "./protocol/stores"

export type * from "./protocol/account"
export type * from "./protocol/activity"
export type * from "./protocol/contacts"
export type * from "./protocol/deposits"
export type * from "./protocol/lifecycle"
export type * from "./protocol/links"
export type * from "./protocol/notifications"
export type * from "./protocol/passkeyCreation"
export type * from "./protocol/payments"
export type * from "./protocol/phoneKey"
export type * from "./protocol/prefs"
export type * from "./protocol/protection"
export type * from "./protocol/keyAdd"
export type * from "./protocol/reports"
export type * from "./protocol/savings"
export type * from "./protocol/invest"
export type * from "./protocol/savingsMove"
export type * from "./protocol/scan"
export type * from "./protocol/signUp"
export type * from "./protocol/splits"
export type * from "./protocol/stores"
export type * from "./protocol/withdraw"

/**
 * The bridge's version. The page posts it in every state and the app refuses a page that speaks
 * another. Raise it for a change an app built before it would misread, or for a field an app built
 * after it waits on, as version 2's `payment`. Version 3's sign-in waits at `needsTag` for a tag
 * that an app built before it never sends. Version 4 drops the account's `payment`, which the app
 * now reads from the `paymentRun` and `operations` Stores, and a payment replies once in a block.
 * Version 5 drops the account's `activity` and `contacts`, which the app now reads from the
 * Stores of the same names. Version 6's activity items carry the web wallet's words for each row in
 * place of the figures and names the app worded itself. Version 7 adds the deposit requests and
 * the `deposits` Store. Version 8 adds the link requests, the `linkClaim` Store and the
 * `claimPaylink` action, and a scanned paylink comes back as the page's id for it, not its fragment.
 * Version 9 adds the sign-up, which an app built before it never asks for, and the account's
 * `registering` and `unregistered`. Version 10's `linkClaim` offers a claim only once the page read
 * the window itself, and a link whose note the reads missed waits for `readLinkAgain`. Version 11
 * adds the withdrawal: `withdraw` and `quoteWithdrawal`. Version 12 adds the account's Ethereum
 * wallets, `contacts.l1Wallets`, and `renameL1Wallet`. Version 13 adds `signUpOffered`, which the
 * app asks as its sign-up sheet opens. Version 14 adds a made paylink's cancel: the activity item's
 * `cancellable`, the `cancelPaylink` action and the failure's `linkCancel`. Version 15's app
 * answers a passkey sheet it did not open, on a phone with no screen lock, with `PasskeyRefused`,
 * and the page fails it as `passkey.noScreenLock`. Version 16 adds the bell: the `notifications`
 * Store and `notificationsAction`.
 * Version 17 lists the requests the account sent its contacts beside its request links, told apart
 * by `link`, and takes `requestFromContact`. Its `chats` Store holds each person's chat as the
 * web's contact page builds it, requests both ways included, which `declineRequest`,
 * `cancelRequest`, `remindRequest` and a `send` with its `requestId` answer. The `paymentRun` and
 * a queued payment keep the `requestId` their send pays.
 * Version 18 names a deposit that registered the account's @tag by that `tag`, and lists what the
 * tag cost apart from it as a `tagPurchase`, as the web's activity does.
 * Version 19 gives a request link its short form, as the web's Receive does: Copy and Share call
 * `shareRequestLink`, whose first hand-out publishes it, and the `requestLink` Store says what the
 * code holds and how the publish stands.
 * Version 20 opens a request link in the page: `openLink` and `readScan` hold it and answer its id,
 * which a `pay` reading no longer carries as a fragment, and the `linkRequest` Store holds what the
 * web's checks of it found. `send` and the `paymentRun` carry the link's `requesterPin`.
 * Version 21 adds `chats.nonContact`, the open requests from people outside the contact book.
 * Version 22 adds a deposit's `recovery`: the address a deposit no sweep can move sits at, and the
 * web wallet that recovers it, or `pending` while the page lacks the deposit's recovery details.
 * Version 23 adds `notifications.requests`, the open requests the account's contacts sent it,
 * which `notificationsAction` marks read with `openRequest` and clears with `dismissRequest`.
 * Version 24 adds a request notice's `requestId`, and a contact's reminder as its own notice.
 * Version 25 adds a request's `counterparty` to Activity, the contact it was sent to.
 * Version 26 adds a failure's `notUpgraded`: the passkey's account is still on the previous
 * version of zk.money, and the web wallet upgrades it.
 * Version 27 adds `reportPageLoss`, which reports a page the phone ended while the kept account opened.
 * Version 28 adds the `savings` Store, the account's Savings as the web's Savings view reads it, and
 * the `savingsMove` Activity item, a move between the wallet and Savings.
 * Version 32 drops the `tagPurchase` Activity item: a deposit that registered the account's @tag
 * is one row with what reached the balance, as the web's activity is since main's #5093. A
 * failure's `refusal` is named by its `passkey.*` code, since main's #4984 made passkey refusals
 * error codes. Versions 29 to 31 were held by open PRs when it landed.
 * Version 33 names a deposit's `from` as the web does: a bridge's depositor, never the relayer that
 * filled it, and no wallet while its funding is unread. Activity adds `ensNames`, the ENS names of
 * the wallets its items name.
 * Version 36 adds the money on its way into Savings, `savings.arriving`, and to a `savingsMove` item
 * its `vault`, its time left (`eta`), its `fee`, when it landed (`endedAt`), and the web wallet that
 * recovers a move an old version left unfinished (`recovery`). Next to each Savings rate, the
 * combined `rate`, the `offered` rate and each line's `rate`, it adds the rate as the web shows it
 * (`rateText`, `offeredText`). Versions 34 and 35 were held by open PRs when it landed.
 * Version 37 lets a withdrawal arrive as USDC or USDT: `quoteWithdrawal` names the `coins` an
 * address takes, `quoteWithdrawalArrival` prices a swapped one, and `withdraw` takes its `coin`.
 * Version 34 was held by an open PR when it landed.
 * Version 38 adds a move between the wallet and Savings: `quoteSavingsMove`, the `moveSavings`
 * payment, and a payment's `move`.
 * Version 39 names the Activity row a notification opens, `opens`, in place of its `txHash`: a
 * deposit's, a withdrawal's or a request link's row as well as a transaction's. A Savings move's
 * row carries its burn's withdrawal id, `burn`.
 * Version 40 adds the `read` notifications action, which marks a tapped entry read, and `open`
 * marks a live entry read as its row opens.
 * Version 41 adds a move quote's `choices`: the vaults the move can go through, which the app's
 * `holding` picks from, and a move's `vault` on its payment.
 * Version 42 gives each Savings line what the web's Vault details shows: its asset's `symbol`,
 * `isNew`, `held`, and the profile's `yieldFrom`, `moveBack` and `risk`. Savings adds
 * `moveEta`, how long a move confirmed now takes.
 * Version 43 adds `withdrawOpened`, which the app asks as its Withdraw page opens.
 * Version 44 adds the app's `unverified` passkey refusal, when iOS has not verified the passkey
 * domain for the app, and `reportPasskeyUnverified`, which counts a sign-in it refused.
 * Version 45 adds a new passkey's `transports`, which tell a sign-up's passkey on a security key.
 * Version 46 adds a withdrawal on another chain: `withdrawNetworks` with each chain's coins, and
 * `chainId` on `quoteWithdrawal` and `withdraw`, whose `coin` then picks what lands. A withdrawal in
 * Activity names its `network` and the `coin` it arrives as.
 * Version 47 lets a sign-up add a phone key beside its passkey: `signUp`'s `secondKey` waits at the
 * `choosing` step for `signUpAction`, which the sign-up's `passkey` rates, and the `adding` step
 * makes the key.
 * Version 48 says which key a payment asks: its `phoneKey` is set while the phone key, not the
 * passkey, is asked to sign.
 * Version 49 adds `accountProtection`, the open account's keys for Settings, and a kept account's
 * `passkey`, which rates the passkey that signed in.
 * Version 50 lets a sign-up add a backup passkey: `signUp`'s `secondKey` names the keys the app
 * offers, the sign-up says whether it offers a `phoneKey`, `signUpAction` takes `backupPasskey`
 * and answers its rating, and the app may answer a creation `excluded`.
 * Version 51 adds a later key's add: the `keyAdd` Store, `keyAdd` for its taps, `keyAddCreate`,
 * which makes a phone key or a backup passkey, and `keyAddSign` for its signed steps. An account
 * says when its balance is `moving` to the key set's account, and a payment waits until it isn't.
 * The page names the account a key's add runs on (`addRunsOn`), and refuses another account's way
 * in or Remove meanwhile. It hands the app the key set's account for its one reload
 * (`handOffAccount`), and the page that loads takes it back (`takeHandedAccount`) and opens it
 * without asking.
 * Version 52 adds fast exits for withdrawals: the `fasterOffer` Store, plus `proverTip` on
 * `quoteWithdrawal`, `quoteWithdrawalArrival` and `withdraw`.
 * Version 53 adds the account's `passkeys` to a sign-in's and a reopen's reply, so the phone
 * remembers each passkey of the account, not only the one that logged in.
 * Version 54 adds `phoneKeySignIn`, which opens a remembered account with its phone key, and a
 * sign-in's `phoneKeySlot`, which the app remembers with the account.
 * Version 55 says why a failed send's, made paylink's or withdrawal's money never left, `unsent`:
 * zk.money `closed` before it went out, or it `failed`. A paylink, a withdrawal and a move name
 * the Operation that made them, `operationId`.
 * Version 56 adds ETH for gas to a withdrawal to Ethereum: `gas` on `quoteWithdrawal`'s reply, on
 * `quoteWithdrawalArrival`, on `withdraw`, on `queueAction` and `dropped`, and on `paymentRun`.
 * `quoteWithdrawal`'s reply also says when an Ethereum address is `unused`.
 * Version 57 adds `retryBoot`, which boots the wallet again at once after a failed boot, and
 * `reportCrash`, which reports a screen of the app that crashed.
 * Version 58 adds Invest: the `invest` Store, with each investing asset's units, worth and price,
 * and `readInvest`, which reads the assets again once their read failed, `investChart` and
 * `investMarket`, which read an asset's chart and market figures, `investDeposit` with the
 * `investDeposit` Store, which hand out an asset's deposit address and watch it, and
 * `quoteInvestWithdrawal` with the `investWithdraw` payment, which withdraw an asset as ETH. A
 * withdrawal's `invest` names the asset it takes from Investments.
 * Version 59 says when the phone key logged in, `byPhoneKey`, on `accountProtection`'s reply and
 * on a kept account.
 * Version 60 opens a split link in the page: `openLink` and `readScan` answer `split` with its id,
 * and the `linkSplit` Store holds the split.
 * Version 61 splits a bill as its requester: the `splitForm`, `splitPage` and `payWays` Stores,
 * which the app waits on, their requests in `protocol/splits.ts`, and the activity's `split` rows.
 * Version 62 gives each activity item its `row`, and a Savings move its `savingsRow`: the words,
 * color and marks the web's Activity draws it with.
 * Version 63 names the page each unsettled item is listed on, `listedOn`, gives an unpaid request
 * link its `url`, and adds the activity's `received`: the open requests the contacts sent.
 * Version 64 gives each activity item what Activity's filters read of it, `filed`, and the activity
 * `investing`, while the investing assets are unread.
 * Version 65 adds `exportActivity`, the activity as a CSV file.
 */
export type ProtocolVersion = 65

/** Why something failed: a `WalletError` code, and debug text only a development build shows. */
export interface EngineFailure {
  code: string
  detail?: string
  /** A passkey refusal: its `passkey.*` code, and the wallet's own words for it, shown as they are. */
  refusal?: { name: string; message: string }
  /** iOS saved a passkey before the request failed, which the person deletes in the Passwords app. */
  passkeyWritten?: true
  /** A request to the network got no answer: the phone is offline, or the network too slow. */
  unreachable?: true
  /**
   * A paylink's cancel that moved nothing, and is no fault to report: `spent` when someone claimed
   * the link or it was cancelled already, `windowClosed` when the chain's time left its cancel
   * window first.
   */
  linkCancel?: "spent" | "windowClosed"
  /**
   * A sign-in whose passkey's account is still on the previous version of zk.money. `webWallet`
   * upgrades it, and the app opens it once it has. No fault to report.
   */
  notUpgraded?: { webWallet: string }
  /**
   * The id `sendReport` sends this failure under, while the page still holds it. Absent from a
   * failure that is no fault to report: a closed sheet, a refusal, a phone with no screen lock, an
   * account not upgraded, or a network out of reach.
   */
  report?: string
}

export interface EngineAccount extends SignedInAccount {
  /** When the account opened, in ms since the epoch, by the phone's clock. */
  openedAt?: number
  /** Absent until the first read. */
  balance?: EngineBalance
  /**
   * Network fees are above what the ClaimFPC pays, so the node would refuse a payment, and the page
   * refuses one before its passkey. Absent while they are not, and until the page has read them.
   */
  feesTooHigh?: true
  /**
   * The account's @tag is still registering, which its first deposit does. Until it registers, the
   * passkey can't log back in to the account on a phone without its data. Absent once it has.
   */
  registering?: true
  /**
   * The account's @tag never registered, and nothing holds Log out any more: its registration
   * stopped after its retries or 48 hours, or failed. Logging out loses the account. Absent while
   * `registering` is set, and once the tag has registered.
   */
  unregistered?: true
  /**
   * A key's add moves the balance to the key set's account, so a payment waits: the page refuses
   * one with `backupPasskey.balanceMoving`. Absent once the move is done.
   */
  moving?: true
  /**
   * A payment the person queued behind the last one, which a restart of the page or the app dropped
   * before it went. Absent once the app asks for a payment.
   */
  dropped?: QueuedPayment
}

/** What the page reports about itself. It posts the whole value on every change. */
export interface EngineState {
  protocol: ProtocolVersion
  /** When the page was built, so a stale page bundled into the app shows. */
  build: string
  network: string
  wallet: "loading" | "ready" | "failed"
  /** Why the wallet did not start. The page keeps retrying. */
  failure?: EngineFailure
  /** Where the PXE keeps its data. "memory" is lost when the page closes. */
  store?: "opfs" | "memory"
  /** The page has shared memory, which bb.js needs to prove on several threads. */
  threads: boolean
  /** What makes a transaction's proof: the app's native prover, or bb.js in the page. */
  prover: "native" | "wasm"
  /** The rollup the wallet syncs. */
  rollupAddress?: string
  /** What named that rollup: L1, or the node alone when L1 gave no identity. */
  identity?: "l1" | "node"
  /** The sign-in that runs, until its account opens. */
  signIn?: EngineSignIn
  /** The sign-up that runs, until its account opens. */
  signUp?: EngineSignUp
  /** The signed-in account, which the page holds in memory alone. */
  account?: EngineAccount
  /** Absent while nothing runs that iOS would pause with the app. */
  busy?: EngineBusy
  /**
   * The @tag of the account a key's add runs on, on this phone, with that account open or not.
   * Until the add ends, Remove and another account's sign-in or sign-up stop with
   * `backupPasskey.attemptPending`: they would delete the records the add goes on from.
   */
  addRunsOn?: string
  /** The phone's settings. Absent from a page older than them. */
  prefs?: EnginePrefs
}

/** Each request the app makes of the page, by method. Params and replies cross as JSON text. */
export interface EngineRequests
  extends AccountRequests,
    ActivityRequests,
    PaymentRequests,
    ContactRequests,
    DepositRequests,
    InvestRequests,
    LinkRequests,
    NotificationRequests,
    PasskeyCreationRequests,
    PrefsRequests,
    ProtectionRequests,
    KeyAddRequests,
    ReportRequests,
    SavingsMoveRequests,
    ScanRequests,
    SignUpRequests,
    SplitRequests,
    StoreRequests,
    WithdrawRequests,
    BridgedActions {}

export type EngineMethod = keyof EngineRequests

/** The requests the bridge answers from the signed-in Session's actions. */
export type BridgedMethod = keyof BridgedActions

/** The requests that ask the app for a passkey's signature (`signedRequests`). */
export type SignedRequests = typeof signedRequests

export type SignedMethod = keyof SignedRequests

/** A signed request's params: an action request's are those of an action that signs. */
export type SignedParams<M extends SignedMethod> = SignedRequests[M] extends string
  ? Extract<EngineRequests[M]["params"], { action: SignedRequests[M] }>
  : EngineRequests[M]["params"]

/** The requests that ask the app to create a passkey. */
export type CreatingMethod = "createPasskey" | "signUp"

/** The requests that ask the app to make a phone key. */
export type PhoneKeyMethod = "signUpAction" | "keyAddCreate"

/** The requests that ask the app for a backup passkey, beside the passkey that signs. */
export type BackupPasskeyMethod = "signUpAction" | "keyAddCreate"

export type EngineReply<M extends EngineMethod> =
  | { ok: true; value: EngineRequests[M]["result"] }
  | { ok: false; failure: EngineFailure }
