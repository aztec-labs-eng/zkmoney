import type {
  ActivityItem,
  DepositToken,
  EngineInvestLine,
  EngineProtection,
  PasskeyAssertion,
} from "@obsidion/mobile-engine/protocol"
import { useCallback, useEffect, useReducer, useRef, useState, useSyncExternalStore } from "react"
import { AppState, BackHandler, Linking } from "react-native"
import { Sheet, usePageSlide } from "@obsidion/mobile-ds"
import { useTick } from "../../hooks/useTick"
import type { Appearance } from "../../logic/appearance/appearance"
import { asksConsent } from "../../logic/consent/consent"
import type { Links } from "../../logic/links/links"
import type { Sends } from "../../logic/payment/sends"
import type { OpenedLinks } from "../../logic/links/opened"
import { contactOf, counterpartyOf, requestParty, type Person } from "../../logic/contacts/contacts"
import { entryTap, unseenRequest } from "../../logic/notifications/notifications"
import { l1WalletNamed, l1WalletTitle } from "../../logic/withdraw/withdraw"
import { offersDemo } from "../../logic/demo/demoEntry"
import {
  blockedFor,
  FIRST_LAUNCH,
  missedAt,
  START_LIMIT_MS,
  tookAt,
  troubleAfter,
  WEBVIEW_PLAY,
  type BootTrouble,
  type Launch,
} from "../../logic/blocked/blocked"
import {
  nativeName,
  type EngineClient,
  type WalletAccount,
} from "../../logic/engineClient/engineClient"
import { droppedOutcome, shownOutcome, type Retry } from "../../logic/outcome/outcome"
import {
  droppedVoiceKey,
  failedKey,
  listedItem,
  paymentRow,
  retryOf,
  spendable,
  toldOnSheet,
  type EnginePayment,
} from "../../logic/payment/payment"
import { covers } from "../../logic/pay/sharePay"
import { withRemembered } from "../../logic/protection/protection"
import { followProtection } from "../../logic/protection/protectionReads"
import type { ShowingWork } from "../../logic/payment/showingWork"
import type { ActivityFilter } from "../../logic/activity/activity"
import { funded, noMoneyYet, signedUpAccount, testNetworkName } from "../../logic/receive/receive"
import { investGone } from "../../logic/invest/invest"
import type { MoveDirection } from "../../logic/savings/savingsMove"
import { screenFor } from "../../logic/screen/screen"
import { NO_PAGE_SHEET, sheetAfter } from "../../logic/sheet/sheet"
import { stoppedByLogOut } from "../../logic/signOut/signOut"
import { resumedAdd, type AddedKey } from "../../logic/keyAdd/keyAdd"
import { investAccount, savingsAccount } from "../../logic/accounts/accounts"
import {
  back,
  backAction,
  BAR_TABS,
  isBarTab,
  stackOf,
  tabOpen,
  type BarTab,
  type Opener,
  type Tab,
  type InvestFrom,
  type Where,
} from "../../logic/stack/stack"
import { choicesFor } from "../../logic/passkeyChoice/passkeyChoice"
import { AccountsScreen, accountsHead } from "../AccountsScreen/AccountsScreen"
import { ActivityScreen, ROWS_PER_PAGE } from "../ActivityScreen/ActivityScreen"
import { BlockedScreen } from "../BlockedScreen/BlockedScreen"
import { ClaimSheet } from "../ClaimSheet/ClaimSheet"
import { ConsentSheet } from "../ConsentSheet/ConsentSheet"
import { ContactScreen } from "../ContactScreen/ContactScreen"
import { ContactsScreen } from "../ContactsScreen/ContactsScreen"
import { NonContactRequestsScreen } from "../NonContactRequests/NonContactRequests"
import { DemoNotice } from "../DemoNotice/DemoNotice"
import { FeesNotice } from "../FeesNotice/FeesNotice"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { HomeScreen, walletHead } from "../HomeScreen/HomeScreen"
import { LinkSheet } from "../LinkSheet/LinkSheet"
import { PasskeyChoiceSheet } from "../PasskeyChoiceSheet/PasskeyChoiceSheet"
import { PaymentNotice, PaymentVoice } from "../PaymentNotice/PaymentNotice"
import { AskScreen } from "../AskScreen/AskScreen"
import { AskSheet } from "../AskSheet/AskSheet"
import type { BalancePage, BalancePager } from "../BalanceHead/BalanceHead"
import { RenameSheet, type Renamed } from "../RenameSheet/RenameSheet"
import {
  PaySheet,
  draftSend,
  openingForm,
  type PaidRequest,
  type PayTo,
} from "../PaySheet/PaySheet"
import { OutcomeSheet } from "../PaymentOutcome/PaymentOutcome"
import { AddFundsScreen } from "../AddFundsScreen/AddFundsScreen"
import { DepositScreen } from "../DepositScreen/DepositScreen"
import { InvestDepositScreen } from "../InvestDepositScreen/InvestDepositScreen"
import { ReceiveSheet } from "../ReceiveSheet/ReceiveSheet"
import { RequestLinkSheet } from "../RequestLinkSheet/RequestLinkSheet"
import { SplitLinkSheet } from "../SplitLinkSheet/SplitLinkSheet"
import { SplitFormScreen } from "../SplitFormScreen/SplitFormScreen"
import { SplitPageSheet, SplitScreen } from "../SplitScreen/SplitScreen"
import { PayWaySheet } from "../PayWaySheet/PayWaySheet"
import { RequestScreen } from "../RequestScreen/RequestScreen"
import { ScanScreen } from "../ScanScreen/ScanScreen"
import { SendScreen } from "../SendScreen/SendScreen"
import { SendSheet } from "../SendSheet/SendSheet"
import { L1WalletScreen } from "../L1WalletScreen/L1WalletScreen"
import { WithdrawScreen } from "../WithdrawScreen/WithdrawScreen"
import { NotificationsScreen } from "../NotificationsScreen/NotificationsScreen"
import { SettingsScreen, type CheckPace } from "../SettingsScreen/SettingsScreen"
import { AccountProtectionScreen } from "../AccountProtectionScreen/AccountProtectionScreen"
import { KeyAddSheet } from "../KeyAddSheet/KeyAddSheet"
import { SetupCard, TagReadyCard } from "../SetupCard/SetupCard"
import { SavingsMoveSheet } from "../SavingsMoveSheet/SavingsMoveSheet"
import { InvestWithdrawSheet, type InvestOpening } from "../InvestWithdrawSheet/InvestWithdrawSheet"
import { InvestAssetScreen } from "../InvestAssetScreen/InvestAssetScreen"
import { InvestScreen, investHead } from "../InvestScreen/InvestScreen"
import { SavingsScreen, savingsHead } from "../SavingsScreen/SavingsScreen"
import { Shell } from "../Shell/Shell"
import { copy as shellCopy } from "../Shell/Shell.copy"
import { RequestSheet, type OpenedRequest } from "../RequestSheet/RequestSheet"
import { TxDetailSheet } from "../TxDetailSheet/TxDetailSheet"
import { VaultDetailsSheet } from "../VaultDetailsSheet/VaultDetailsSheet"
import { WayInNotice } from "../WayInNotice/WayInNotice"
import { SecondKeySheet } from "../SecondKeySheet/SecondKeySheet"
import { WayInSheet } from "../WayInSheet/WayInSheet"
import { WelcomeScreen } from "../WelcomeScreen/WelcomeScreen"
import { useAuth } from "./useAuth"

interface Props {
  engine: EngineClient
  /** The paylink or the request link whose sheet shows, over whatever shows. */
  links: Links
  /** Where the link the phone opened the app with takes it, when not to the claim sheet. */
  openedLinks: OpenedLinks
  /** The pay sheet's send, which Wallet carries (src/logic/payment/sends.ts). */
  sends: Sends
  /** The look Settings picked. */
  appearance: Appearance
  /** The app's version and build number, which Settings shows. */
  app: { version: string; build: string }
  /** The build shows the multi-passkey flow, as `app.config.ts` sets it for its variant. */
  multiPasskey: boolean
  /** A development build's recorded answer of a test passkey, for a build iOS cannot ask for. */
  testPasskey?: PasskeyAssertion
  /** Opens the demo from the way in, and leaves it from the menu while `engine` is the demo's. */
  demo: { open(): void; leave(): void }
  /** Whether the phone shows a payment while the person is away, for Settings' switch. */
  showingWork?: ShowingWork
  /** How often the phone checks for payments while the app is away, for Settings. */
  checkPace?: CheckPace
  /** How far a proving payment has likely come, for the payment notice. None, a spinner. */
  paymentProgress?(payment: EnginePayment, now: number): number | undefined
  /**
   * The launch may ask the remembered account's passkey by itself. Not back from the demo: the way in
   * then waits for a tap.
   */
  askEarly: boolean
  /** The build shows the search dock in place of the tab bar (`Features`). */
  searchDock: boolean
  /** Opens the build's page in its store, for a build that can't run its wallet page. */
  onUpdate?(): void
  /** The build splits bills: Receive and Request link offer Split a bill (`Features`). */
  splitBill: boolean
}

/** How long the chat with someone who just got a request says so. */
const ASKED_SHOWN_MS = 4_000

/**
 * How long Settings waits to read the account's keys again after a read failed, doubled for each
 * try, and how many times it tries again.
 */
const PROTECTION_RETRY_MS = 3_000
const PROTECTION_RETRIES = 4

const NO_KEYS: ReadonlySet<string> = new Set()
/** No store, for a read that only one page makes. */
const NO_STORE = { get: () => undefined, subscribe: () => () => {} }

/** The page over a tab's page: a contact's, or a saved wallet's by its address. */
type Over = { kind: "person"; person: Person } | { kind: "l1Wallet"; address: string }

/**
 * A sheet a press on a page opened: Send's and Receive's first asks, an activity item's detail, the
 * outcome of the failed payment Wallet carries or of the queued one a restart dropped, a request to
 * a contact, a contact's or saved wallet's rename, an open request's from its bubble, the pay sheet
 * with the account it opened on, since it outlives a page that loses the account, a move to or from
 * Savings with the figure it opens with, or a Savings vault's details.
 */
type PageSheet =
  | { kind: "send" }
  | { kind: "receive" }
  | { kind: "detail"; item: ActivityItem }
  | { kind: "outcome" }
  | { kind: "dropped" }
  | { kind: "ask"; tag: string; amount?: string }
  | { kind: "rename"; renamed: Renamed }
  | { kind: "request"; request: OpenedRequest }
  | { kind: "pay"; to: PayTo; account: WalletAccount }
  | { kind: "move"; direction: MoveDirection; amount?: string; holding?: string }
  | { kind: "vault"; id: string }
  /** The line as it was opened, which stays once a delisted asset is withdrawn in full. */
  | {
      kind: "investWithdraw"
      line: EngineInvestLine
      opening?: InvestOpening
    }
  | { kind: "keyAdd"; key?: AddedKey }
  | { kind: "payWay"; id?: number }

/**
 * Starts the wallet page and shows the screen its state calls for. A phone nobody is signed in on
 * opens on the welcome, which holds until the passkey or Face ID answers: a launch that remembers an
 * account asks for its passkey at once, while the wallet boots. Accounts then draws, and its notice
 * fills in as the account opens.
 */
export function Root({
  engine,
  links,
  openedLinks,
  sends,
  appearance,
  app,
  multiPasskey,
  testPasskey,
  demo,
  askEarly,
  showingWork,
  checkPace,
  paymentProgress,
  searchDock,
  onUpdate,
  splitBill,
}: Props) {
  const state = useSyncExternalStore(engine.subscribe, engine.getState)
  const claiming = useSyncExternalStore(links.subscribe, links.get)
  const sent = useSyncExternalStore(sends.subscribe, sends.get)
  const payment = useSyncExternalStore(engine.payment.subscribe, engine.payment.get)
  const look = useSyncExternalStore(appearance.subscribe, appearance.get)
  const link = useSyncExternalStore(openedLinks.subscribe, openedLinks.get)
  /** The app's starts of the page, and the last one that started none. */
  const [launch, setLaunch] = useState<Launch>(FIRST_LAUNCH)
  /** Why the boot is in trouble, which blocks the app until a boot succeeds. */
  const [trouble, setTrouble] = useState<BootTrouble>()
  /** The tab the bar shows. The app opens on Accounts, and the way in draws there. */
  const [bar, setBar] = useState<BarTab>("accounts")
  const [tab, setTab] = useState<Tab>(bar)
  /** The contact or saved wallet page open over the tab, if any. */
  const [over, setOver] = useState<Over>()
  const person = over?.kind === "person" ? over.person : undefined
  /** Where Contacts' back goes: the page it was opened from. */
  const [contactsFrom, setContactsFrom] = useState<Opener>("send")
  /** How many rows Activity shows: a page more each time it nears its end. */
  const [shown, setShown] = useState(ROWS_PER_PAGE)
  /**
   * The sheet a press on a page opened, one at a time: opening one replaces the one open. It shows
   * under the count of sheets opened, so a sheet reopened like the one sliding off is its own.
   */
  const [{ sheet: pageSheet, opens }, changeSheet] = useReducer(
    sheetAfter<PageSheet>,
    NO_PAGE_SHEET,
  )
  const openSheet = (next: PageSheet) => changeSheet({ open: next })
  /** Closes `sheet`, unless a sheet opened since has replaced it. */
  const closeSheet = (sheet?: PageSheet) => sheet && changeSheet({ close: sheet })
  /** An item's detail sheet, or a split's page, which its row opens as the web's does. */
  const openDetail = (item: ActivityItem) =>
    item.kind === "split"
      ? splitBill && !engine.demo
        ? openSplit(item.index)
        : undefined
      : openSheet({ kind: "detail", item })
  /**
   * The failed payments whose outcome the person left, by `failedKey`: their red tile goes, Paper's
   * M1.4. A restart rebuilds no payment that ended before it.
   */
  const [seen, see] = useReducer(
    (keys: ReadonlySet<string>, key: string | undefined) =>
      !key || keys.has(key) ? keys : new Set(keys).add(key),
    NO_KEYS,
  )
  /** The dropped payment whose outcome the person left, by `droppedVoiceKey`, until it goes. */
  const [leftDrop, setLeftDrop] = useState<string>()
  const paying = pageSheet?.kind === "pay" ? pageSheet : undefined
  const moving = pageSheet?.kind === "move" ? pageSheet : undefined
  const vaultSheet = pageSheet?.kind === "vault" ? pageSheet : undefined
  const investWithdrawing = pageSheet?.kind === "investWithdraw" ? pageSheet : undefined
  const detail = pageSheet?.kind === "detail" ? pageSheet : undefined
  const askedSheet = pageSheet?.kind === "request" ? pageSheet : undefined
  const asked = askedSheet?.request
  /** The account whose add's sheet opened by itself, or was open already, so it opens once. */
  const resumed = useRef<string>(undefined)
  useEffect(() => {
    const address = multiPasskey ? resumedAdd(state?.account, resumed.current) : undefined
    if (!address || (pageSheet && pageSheet.kind !== "keyAdd")) return
    resumed.current = address
    if (!pageSheet) openSheet({ kind: "keyAdd" })
  })
  /** The scanner is open. */
  const [scanning, setScanning] = useState(false)
  /** A request's pay sheet that Add money replaced while the balance was short of its amount. */
  const [topUp, setTopUp] = useState<PayTo>()
  /**
   * The @tag of the account last seen with no money: once its first money arrives, Accounts says
   * the @tag is theirs, until dismissed.
   */
  const [setupFor, setSetupFor] = useState<string>()
  /** The address of the account a sign-up opened, while it shows no money (`signedUpAccount`). */
  const [newAccount, setNewAccount] = useState<string>()
  /** The token the deposit address page takes. */
  const [depositToken, setDepositToken] = useState<DepositToken>()
  /** The investing asset the Invest deposit page buys, and the page it opened from. */
  const [investing, setInvesting] = useState<EngineInvestLine>()
  const [investFrom, setInvestFrom] = useState<InvestFrom>()
  /** The id of the investing asset whose page is open. */
  const [investAsset, setInvestAsset] = useState<string>()
  /** What Send's search holds as it opens: a tag the scanner read, else nothing. */
  const [sendQuery, setSendQuery] = useState("")
  const [requestAmount, setRequestAmount] = useState("")
  /** The bill the split form opens on: Request link's amount and note, or none. */
  const [bill, setBill] = useState<{ total: string; note: string }>()
  /** The split whose page shows, and whether the form just created it. */
  const [split, setSplit] = useState<{ index: number; created?: true }>({ index: 0 })
  /** The request that just reached someone, which their chat confirms for a few seconds. */
  const [lastAsk, setLastAsk] = useState<{ tag: string; amount: string }>()
  useEffect(() => {
    if (!lastAsk) return
    const timer = setTimeout(() => setLastAsk(undefined), ASKED_SHOWN_MS)
    return () => clearTimeout(timer)
  }, [lastAsk])
  /** The filter Activity opens on. */
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>("All")
  /** The person answered the analytics ask, which waits no more for the page to post the answer. */
  const [consentAnswered, setConsentAnswered] = useState(false)
  const screen = screenFor(state)
  const {
    route,
    note,
    way,
    page,
    method,
    backupPlaces,
    remembered,
    last,
    choosing,
    signingUp,
    secondKey,
    signOut,
    unremoved,
    onSignIn,
    onLogIn,
    onLogInLast,
    onChoose,
    onStopChoosing,
    onReopen,
    onOpenAccount,
    onRemoveAccount,
    onCancelTag,
    onSignUp,
    onSecondKey,
    onSecondKeyDone,
    onElsewhere,
    onBack,
    onSignOut,
    dropLogOutFailure,
  } = useAuth({
    engine,
    state,
    askEarly,
    testPasskey,
    pages: {
      showAccounts: () => {
        setBar("accounts")
        setTab("accounts")
        setOver(undefined)
      },
      backToTab: () => open(bar),
      closeSheet: () => {
        if (pageSheet?.kind !== "pay") closeSheet(pageSheet)
      },
      closeScanner: () => setScanning(false),
    },
  })
  const signedUp = signedUpAccount(newAccount, state?.account, signingUp)
  if (signedUp !== newAccount) setNewAccount(signedUp)
  const noMoney = noMoneyYet(state?.account, signedUp !== undefined)
  if (state?.account && noMoney && setupFor !== state.account.tag) setSetupFor(state.account.tag)
  const tagReady = !!setupFor && state?.account?.tag === setupFor && funded(state.account)
  const hidden = !!state?.prefs?.hideBalances
  useTick(
    (!!state?.signIn && state.signIn.step !== "needsTag") ||
      (!!state?.account && !state.account.balance),
  )
  const troubled = troubleAfter(trouble, way)
  if (troubled !== trouble) setTrouble(troubled)
  if (state && launch.missed) setLaunch({ tries: launch.tries })
  const blocked = blockedFor(state, launch, troubled, way)
  const onDemo = offersDemo(state, page) ? demo.open : undefined
  /**
   * Receive: who the money comes from. An account with no money yet adds its own, since its @tag
   * takes payments only once the first deposit registers it.
   */
  const onReceive = () => (noMoney ? open("addFunds") : openSheet({ kind: "receive" }))

  // Each try starts the page. It misses when the native module refuses it, or when the page posts
  // no state within START_LIMIT_MS, as when its web view never loads it.
  const tries = launch.tries
  useEffect(() => {
    engine.start().then(
      () => setLaunch((now) => tookAt(now, tries)),
      (e: unknown) =>
        setLaunch((now) => missedAt(now, tries, { name: nativeName(e), detail: String(e) })),
    )
  }, [engine, tries])
  const live = !!state
  useEffect(() => {
    if (live) return
    const timer = setTimeout(() => setLaunch((now) => missedAt(now, tries)), START_LIMIT_MS)
    return () => clearTimeout(timer)
  }, [live, tries])

  const awaitingDeposit = !!state?.account?.tag && noMoney
  useEffect(() => {
    // Until the first money, the page watches Ethereum for the account's deposits, whichever tab is
    // open, as the setup card on Accounts does while it shows.
    if (!awaitingDeposit) return
    return engine.store("deposits").subscribe(() => {})
  }, [engine, awaitingDeposit])

  const onNotificationsShown = useCallback(
    (shown: boolean) =>
      void engine.request("notificationsAction", { action: shown ? "show" : "hide" }),
    [engine],
  )
  const onHide = (hide: boolean) => void engine.request("savePrefs", { hideBalances: hide })
  const onShare = (share: boolean) => void engine.request("savePrefs", { analyticsConsent: share })
  const onConsent = (share: boolean) => {
    setConsentAnswered(true)
    onShare(share)
  }
  const onUnlock = (on: boolean) => void engine.request("savePrefs", { biometricUnlock: on })
  const payOpen = !!paying
  useEffect(() => {
    if (!payOpen) return
    // A pay sheet that closed, or that a sheet opened in its place, leaves no send to prepare.
    return () => void engine.request("prepareSend", {})
  }, [engine, payOpen])
  const holding = paying ?? moving ?? investWithdrawing
  useEffect(() => {
    if (!holding) return
    // A link that came while this pay, move or Invest withdraw sheet held a payment waits for it to
    // close, however it closes.
    return () => links.hold(false)
  }, [holding, links])
  const closePay = useCallback(() => {
    if (paying) changeSheet({ close: paying })
  }, [paying])
  const closeMove = useCallback(() => {
    if (moving) changeSheet({ close: moving })
  }, [moving])
  const closeInvestWithdraw = useCallback(() => {
    if (investWithdrawing) changeSheet({ close: investWithdrawing })
  }, [investWithdrawing])
  /** Opens a tab's own page, or a page over the open tab's. Activity opens on `filter`. */
  const open = (next: Tab, filter: ActivityFilter = "All") => {
    if (isBarTab(next)) setBar(next)
    setTab(next)
    setOver(undefined)
    setShown(ROWS_PER_PAGE)
    setActivityFilter(filter)
    // A log out that didn't finish says so on the tab it left from until open() shows another.
    dropLogOutFailure()
  }
  // Wallet carries a claim or a send once its passkey answered (src/logic/links/claims.ts,
  // src/logic/payment/sends.ts), and a send's sheet closes on it. A move's sheet stays, and says
  // the move is on its way.
  useWhenTrue(!!claiming?.carried, () => open("wallet"))
  // A payment that stopped while its sheet was away, on a sign-out, leaves nothing to show.
  useWhenTrue(sent?.step !== "asked" && !!sent?.stopped, () => {
    closePay()
    closeMove()
    closeInvestWithdraw()
  })
  useWhenTrue(
    sent?.step === "asked" && !!sent.carried && sent.request.method !== "moveSavings",
    () => {
      closePay()
      open("wallet")
    },
  )
  const openSend = (query = "") => {
    setSendQuery(query)
    open("send")
  }
  const openRequest = (amount = "") => {
    setRequestAmount(amount)
    open("request")
  }
  const openSplit = (index: number, created?: true) => {
    setSplit({ index, ...(created && { created }) })
    open("splitPage")
  }
  // The split page's sheet, which the page holds: rendered only while it is open, so
  // `Sheet.Presence` sees it go.
  const splitPages = tab === "splitPage" ? engine.store("splitPage") : NO_STORE
  const splitPage = useSyncExternalStore(splitPages.subscribe, splitPages.get)
  const splitSheet = splitPage?.index === split.index ? splitPage.sheet : undefined
  /** Split a bill, which the build offers outside the demo, whose account isn't on a chain. */
  const splits = splitBill && !engine.demo
  const goActivity = () => open("activity")
  /** Receive's QR code and link, or Add money while the @tag takes no payments yet. */
  const openYourCode = () => (noMoney ? open("addFunds") : openRequest())
  const openContacts = () => {
    if (tab !== "contacts" && tab !== "requests") setContactsFrom(tab)
    open("contacts")
  }
  // A sheet keeps the shell: a paylink's link is on the sheet alone, and must outlive a page that
  // iOS ended.
  const account = screen.name === "home" ? screen.account : paying?.account
  // With the multi-passkey flow, Settings and Account protection read the account's keys each time
  // one opens and each time the app comes back from the background, so a phone key that stopped
  // shows. A failed read runs again a few times, as while the page reopens the account iOS ended.
  // Each answer is one opening's, since the next log-in may be with another key.
  const [protection, setProtection] = useState<{
    address: string
    openedAt?: number
    keys: EngineProtection
  }>()
  const { address, openedAt } = account ?? {}
  const readsKeys = multiPasskey && (tab === "settings" || tab === "protection")
  useEffect(() => {
    if (!readsKeys || !address) return
    return followProtection(
      () => engine.request("accountProtection", null),
      AppState,
      (keys) => setProtection({ address, openedAt, keys }),
      { retryMs: PROTECTION_RETRY_MS, retries: PROTECTION_RETRIES },
    )
  }, [engine, readsKeys, address, openedAt, tab])
  const keys =
    protection && protection.address === address && protection.openedAt === openedAt
      ? withRemembered(
          protection.keys,
          remembered.find((one) => one.tag === account?.tag),
          engine.securityKeyPasskeys(),
        )
      : undefined
  // Above the tabs, so a slide of the page dots that switches the tab carries on in the new one.
  const slide = usePageSlide(BAR_TABS.indexOf(bar))
  /** Opens a request's sheet. Opening one that Notifications lists counts as seeing it there. */
  const openAsked = (request: OpenedRequest) => {
    const { id } = request
    if (unseenRequest(account?.notifications, id))
      void engine.request("notificationsAction", { action: "openRequest", id })
    openSheet({ kind: "request", request })
  }
  // The request's sheet follows its bubble, and goes once the request is no longer open.
  const askedLine =
    asked &&
    account?.chats?.byTag[asked.tag.toLowerCase()]?.find((line) => line.request?.id === asked.id)
  // A vault's details follow its line, and go while Savings doesn't list it, as the web's do.
  const vaultLine = vaultSheet && account?.savings?.lines.find((line) => line.id === vaultSheet.id)
  /** The investing asset whose page is open, as Invest lists it now. */
  const investShown = account?.invest?.lines.find((line) => line.id === investAsset)
  // An asset that leaves Invest takes its page with it, as on the web.
  useWhenTrue(tab === "investAsset" && investGone(account?.invest, investAsset), () =>
    setTab("invest"),
  )
  /**
   * Opens an investing asset's deposit page over the page it was picked on. An account claiming
   * its @tag or owing its registration uses Add money.
   */
  const investDeposit = (line: EngineInvestLine, from?: InvestFrom) => {
    if (line.deposit === "page") return open("addFunds")
    setInvesting(line)
    setInvestFrom(from)
    open("investDeposit")
  }
  /** Opens an investing asset's withdraw sheet, with the address and amount Try again gives. */
  const investWithdraw = (line: EngineInvestLine, opening?: InvestOpening) => {
    sends.clear()
    openSheet({ kind: "investWithdraw", line, opening })
  }
  const investWithdrawn =
    investWithdrawing &&
    (account?.invest?.lines.find((line) => line.id === investWithdrawing.line.id) ??
      investWithdrawing.line)
  /** Claims the paylink again, for a claim that failed while the page still holds its link. */
  const claimAgain = claiming?.carried
    ? () => links.show({ ...claiming, carried: undefined })
    : undefined
  const l1Wallets = account?.contacts?.l1Wallets
  const outcomeOf = (opened: ActivityItem | "payment") => {
    const shown = shownOutcome(
      opened,
      payment,
      account?.activity,
      account?.savings?.lines,
      Date.now(),
      l1Wallets,
    )
    // A claim claims again only while the page still holds its paylink.
    return shown?.retry?.kind !== "claim" || claimAgain
      ? shown
      : { outcome: shown.outcome, ...(shown.failure && { failure: shown.failure }) }
  }
  // The failed payment's outcome follows the payment, and goes once another payment replaces it.
  const lastOutcome = outcomeOf("payment")
  const openOutcome = lastOutcome && (() => openSheet({ kind: "outcome" }))
  const sendOutcome = pageSheet?.kind === "outcome" ? lastOutcome : undefined
  const dropped = account?.dropped
  // A later drop of the same payment gets its tile again.
  if (!dropped && leftDrop) setLeftDrop(undefined)
  const lostOutcome = dropped && droppedOutcome(dropped, l1Wallets)
  // The dropped payment's outcome goes once the app asks for the next payment.
  const droppedSheet = pageSheet?.kind === "dropped" ? lostOutcome : undefined
  const listedRow = payment && listedItem(payment, account?.activity)
  /**
   * The failed payment a held one waited on: its row's sheet once Activity lists it, else its
   * outcome, else Wallet.
   */
  const viewLastPayment = () => {
    if (listedRow) return openDetail(listedRow)
    if (openOutcome) return openOutcome()
    closePay()
    open("wallet")
  }
  const where: Where = { bar, tab, contactsFrom, investFrom, person: !!over }
  const openPerson = (next: Person) => setOver({ kind: "person", person: next })
  /**
   * Requests money from someone: their chat opens over the open page, unless it is open already,
   * with the request sheet over it, and the chat says so once the request reaches them. Someone
   * with no account to show, neither in the book nor found by the search, gets the sheet over the
   * open page.
   */
  const openAsk = (
    { tag, address = contactOf(account?.contacts, tag)?.address }: Person,
    amount?: string,
  ) => {
    if (address && person?.tag !== tag) openPerson({ tag, address })
    openSheet({ kind: "ask", tag, amount })
  }
  /** Leaves the open page for the one under it. */
  const goBack = (to: Where) => (to.tab === tab ? setOver(undefined) : open(to.tab))
  /** Android's back, and the swipe from the left edge on iOS where it leaves a page. */
  const action =
    screen.name === "home"
      ? backAction(where, {
          sheet: !!(
            (pageSheet?.kind === "request"
              ? askedLine?.request
              : pageSheet?.kind === "vault"
              ? vaultLine
              : pageSheet?.kind === "outcome"
              ? sendOutcome
              : pageSheet?.kind === "dropped"
              ? droppedSheet
              : pageSheet) ||
            scanning ||
            splitSheet
          ),
          signingOut: !!signOut.leaving,
        })
      : undefined
  // On the split form's second step, back goes to its first, as the head's back does, and waits
  // while creation runs. iOS's swipe would take the whole page, so it waits for the first step.
  const formStore = tab === "split" ? engine.store("splitForm") : NO_STORE
  const formStep = useSyncExternalStore(formStore.subscribe, () => {
    const form = formStore.get()
    return form?.step === "ways" ? (form.creating ? "creating" : "ways") : undefined
  })
  const formBack =
    formStep === "ways"
      ? () => void engine.request("splitFormAction", { action: "back" })
      : formStep === "creating"
      ? () => {}
      : undefined
  useEffect(() => {
    if (!action) return
    const handler = BackHandler.addEventListener("hardwareBackPress", () => {
      if (formBack) formBack()
      else goBack(action.to)
      return true
    })
    return () => handler.remove()
  })

  // A link the phone opened the app with, or its claim sheet, comes to the front, over the scanner.
  useEffect(() => {
    if (!link && !claiming) return
    setScanning(false)
  }, [link, claiming])

  // A pay link opens Send on its @tag, as a scanned one does, once an account is signed in.
  useEffect(() => {
    if (link?.kind !== "send" || screen.name !== "home") return
    openSend(link.tag)
    openedLinks.done()
  })

  const tag = account?.tag
  /**
   * Opens Add to Savings or Move to Wallet, with the figure Try again or a typed move gives, and the
   * vault Try again moves through.
   */
  const openMove = (direction: MoveDirection, amount?: string, vault?: string) => {
    if (!account) return
    sends.clear()
    openSheet({
      kind: "move",
      direction,
      ...(amount && { amount }),
      ...(vault && { holding: vault }),
    })
  }
  const pay = (to: PayTo) => {
    if (!account) return
    setTopUp(undefined)
    sends.clear()
    openSheet({ kind: "pay", to, account })
    // A sheet that opens with its amount can be confirmed at once, so its send prepares now.
    draftSend(engine, to, openingForm(to), account.balance)
  }
  /**
   * Try again on a failed payment's outcome: its pay sheet, its move sheet or its investing asset's
   * withdraw sheet, filled in again, or its claim sheet. Investments opens in place of an asset it
   * can't withdraw now.
   */
  const retry = (again: Retry) => {
    if (again.kind === "claim") {
      closeSheet(pageSheet)
      claimAgain?.()
    } else if (again.kind === "move") openMove(again.direction, again.amount, again.vault)
    else if (again.kind === "investWithdraw") {
      const line = account?.invest?.lines.find((l) => l.withdraw && l.symbol === again.symbol)
      if (line) return investWithdraw(line, again)
      closeSheet(pageSheet)
      open("invest")
    } else pay(again)
  }
  const sendRetry = sendOutcome?.retry
  const droppedRetry = dropped && retryOf(dropped)
  /** iOS or Android ended the app's background time while the payment ran. */
  const paused = !!state?.busy?.interrupted
  // The sheet follows its item as the page updates it.
  const opened =
    detail && (account?.activity?.items.find(({ id }) => id === detail.item.id) ?? detail.item)
  const openedOutcome = opened && outcomeOf(opened)
  // The outcome on screen of the failed payment's own failure, or of the dropped one.
  const shownFailure = sendOutcome || openedOutcome?.failure ? failedKey(payment) : undefined
  const shownDrop = droppedSheet ? droppedVoiceKey(dropped) : undefined
  /** Leaves an outcome by Close or Try again: Wallet's red tile on what it showed goes. */
  const leavingOutcome =
    <A extends unknown[]>(act: (...args: A) => void) =>
    (...args: A) => {
      see(shownFailure)
      if (shownDrop) setLeftDrop(shownDrop)
      act(...args)
    }
  // Its mark opens whoever the funds moved with or a request went to, or the wallet they left for or
  // came from, unless its page is already open.
  const them = opened && counterpartyOf(opened)
  const l1Wallet =
    // A saved wallet is one on Ethereum: a withdrawal to another chain opens none.
    opened?.kind === "withdrawal"
      ? !opened.network
        ? opened.address
        : undefined
      : opened?.kind === "deposit"
      ? opened.from
      : undefined
  const theirPage = (name: string, next: Over) => ({
    name,
    open: () => {
      closeSheet(pageSheet)
      setOver(next)
    },
  })
  const contact =
    them && them.tag !== person?.tag
      ? theirPage(`@${them.tag}`, { kind: "person", person: them })
      : l1Wallet &&
        !(over?.kind === "l1Wallet" && over.address.toLowerCase() === l1Wallet.toLowerCase())
      ? theirPage(l1WalletTitle(l1WalletNamed(l1Wallets, account?.activity?.ensNames, l1Wallet)), {
          kind: "l1Wallet",
          address: l1Wallet,
        })
      : undefined
  // A request's mark opens its contact's chat, unless that chat is already open. A stranger's page
  // has no account to show, so their request's mark opens nothing.
  const askedContact = asked && contactOf(account?.contacts, asked.tag)
  const askedChat =
    askedContact && askedContact.tag !== person?.tag
      ? theirPage(`@${askedContact.tag}`, {
          kind: "person",
          person: { tag: askedContact.tag, address: askedContact.address },
        })
      : undefined
  // A sign-in that asks for a tag needs the way in's sheet, which a link's sheet waits under.
  const linkSheet = claiming &&
    !claiming.carried &&
    state?.signIn?.step !== "needsTag" && {
      engine,
      link: claiming,
      remembered: last?.tag,
      signingIn: !!state?.signIn,
      choices: choicesFor(choosing, last?.tag),
      onLogIn: () => onLogIn(last),
      onChoose,
      onClose: () => {
        onStopChoosing()
        links.close(claiming.id)
      },
    }
  const payLinked = (id: string) => (payee: string, request: PaidRequest) => {
    if (!account) return false
    // The pay sheet carries the request from here, so the page no longer holds the link.
    links.close(id)
    pay({ kind: "tag", tag: payee, request })
    return true
  }
  const sheet =
    linkSheet && linkSheet.link.kind === "paylink" ? (
      <ClaimSheet {...linkSheet} />
    ) : linkSheet && linkSheet.link.kind === "split" ? (
      <SplitLinkSheet
        key={linkSheet.link.id}
        {...linkSheet}
        contacts={account?.contacts}
        onPay={payLinked(linkSheet.link.id)}
      />
    ) : linkSheet ? (
      <RequestLinkSheet {...linkSheet} onSend={payLinked(linkSheet.link.id)} />
    ) : !account && choosing ? (
      <PasskeyChoiceSheet
        tag={choosing.tag}
        choices={choosing.choices}
        onChoose={onChoose}
        onClose={onStopChoosing}
      />
    ) : paying ? (
      <PaySheet
        key={opens}
        engine={engine}
        to={paying.to}
        account={state?.account ?? paying.account}
        signedOut={!state?.account}
        hidden={hidden}
        paused={paused}
        onClose={closePay}
        sends={sends}
        onConfirmed={() => links.hold(true)}
        onViewLast={viewLastPayment}
        onLeftOutcome={(left) => see(failedKey(left))}
        onAddMoney={() => {
          closePay()
          setTopUp(paying.to)
          open("addFunds")
        }}
      />
    ) : moving ? (
      <SavingsMoveSheet
        key={opens}
        engine={engine}
        direction={moving.direction}
        amount={moving.amount}
        holding={moving.holding}
        lines={account?.savings?.lines}
        balance={account?.balance}
        signedOut={!state?.account}
        hidden={hidden}
        paused={paused}
        sends={sends}
        onClose={closeMove}
        onConfirmed={() => links.hold(true)}
      />
    ) : investWithdrawn ? (
      <InvestWithdrawSheet
        key={opens}
        engine={engine}
        line={investWithdrawn}
        opening={investWithdrawing?.opening}
        signedOut={!state?.account}
        hidden={hidden}
        paused={paused}
        sends={sends}
        onClose={closeInvestWithdraw}
        onConfirmed={() => links.hold(true)}
        onLeftFailure={(left) => see(failedKey(left))}
      />
    ) : link?.kind === "missing" ? (
      <LinkSheet
        feature={link.feature}
        onOpenInBrowser={openedLinks.openInBrowser}
        onClose={openedLinks.done}
      />
    ) : vaultLine ? (
      <VaultDetailsSheet
        key={opens}
        line={vaultLine}
        moveEta={account?.savings?.moveEta}
        hidden={hidden}
        incomplete={!account?.savings?.complete}
        moves={{
          onAdd: () => openMove("in", undefined, vaultLine.id),
          onMoveOut: () => openMove("out", undefined, vaultLine.id),
        }}
        onClose={() => closeSheet(vaultSheet)}
      />
    ) : sendOutcome ? (
      <OutcomeSheet
        key={opens}
        outcome={sendOutcome.outcome}
        failure={sendOutcome.failure}
        reports={engine.reports}
        onRetry={sendRetry && leavingOutcome(() => retry(sendRetry))}
        onClose={leavingOutcome(() => closeSheet(pageSheet))}
      />
    ) : droppedSheet ? (
      <OutcomeSheet
        key={opens}
        outcome={droppedSheet}
        reports={engine.reports}
        onRetry={droppedRetry && leavingOutcome(() => pay(droppedRetry))}
        onClose={leavingOutcome(() => closeSheet(pageSheet))}
      />
    ) : opened ? (
      <TxDetailSheet
        key={opens}
        engine={engine}
        item={opened}
        outcome={openedOutcome}
        onRetry={leavingOutcome(retry)}
        onClose={leavingOutcome(() => closeSheet(detail))}
        contact={contact}
        vaults={account?.savings?.lines}
      />
    ) : asked && askedLine?.request ? (
      <RequestSheet
        key={opens}
        engine={engine}
        line={askedLine}
        request={askedLine.request}
        who={asked.who}
        canPay={asked.canPay}
        contact={askedChat}
        onPay={(request) => pay({ kind: "tag", tag: asked.tag, request })}
        onClose={() => closeSheet(askedSheet)}
      />
    ) : account && pageSheet?.kind === "ask" ? (
      <AskSheet
        key={opens}
        engine={engine}
        tag={pageSheet.tag}
        initialAmount={pageSheet.amount}
        onAsked={(amount) => {
          closeSheet(pageSheet)
          setLastAsk({ tag: pageSheet.tag, amount })
        }}
        onClose={() => closeSheet(pageSheet)}
      />
    ) : account && pageSheet?.kind === "keyAdd" ? (
      <KeyAddSheet
        engine={engine}
        picked={pageSheet.key}
        method={method?.kind ?? "biometrics"}
        passkey={keys?.passkey}
        places={backupPlaces}
        onClose={() => closeSheet(pageSheet)}
      />
    ) : account && pageSheet?.kind === "rename" ? (
      <RenameSheet
        engine={engine}
        renamed={pageSheet.renamed}
        onClose={() => closeSheet(pageSheet)}
      />
    ) : account && pageSheet?.kind === "payWay" ? (
      <PayWaySheet
        key={opens}
        engine={engine}
        id={pageSheet.id}
        onClose={() => closeSheet(pageSheet)}
      />
    ) : account && pageSheet?.kind === "receive" ? (
      <ReceiveSheet
        key={opens}
        onAsk={() => {
          closeSheet(pageSheet)
          open("ask")
        }}
        onRequestLink={() => {
          closeSheet(pageSheet)
          openRequest()
        }}
        onSplit={
          splits
            ? () => {
                closeSheet(pageSheet)
                setBill(undefined)
                open("split")
              }
            : undefined
        }
        onAddMoney={() => {
          closeSheet(pageSheet)
          open("addFunds")
        }}
        onClose={() => closeSheet(pageSheet)}
      />
    ) : account && pageSheet?.kind === "send" ? (
      <SendSheet
        key={opens}
        onUser={() => {
          closeSheet(pageSheet)
          openSend()
        }}
        onPaylink={() => pay({ kind: "link" })}
        onAddress={() => {
          closeSheet(pageSheet)
          open("withdraw")
        }}
        onClose={() => closeSheet(pageSheet)}
      />
    ) : account && splitPage && splitSheet ? (
      <SplitPageSheet
        key={splitSheet.kind === "confirm" ? `confirm-${splitSheet.share}` : "cancel"}
        engine={engine}
        page={splitPage}
        sheet={splitSheet}
      />
    ) : !account && page.sheet ? (
      <WayInSheet
        sheet={page.sheet}
        reports={engine.reports}
        route={route?.kind}
        routeNote={note}
        onLogIn={onLogInLast}
        onAnotherPasskey={() => void onSignIn()}
        onCreate={() => void onSignUp()}
        onConfirmTag={(tag) => engine.request("signInAction", { action: "confirmTag", tag })}
        onCancelTag={onCancelTag}
        onDemo={onDemo}
      />
    ) : (
      !consentAnswered &&
      asksConsent(state, payment, !!engine.demo) && <ConsentSheet onAnswer={onConsent} />
    )
  // The sign-up waits for the second key's answer, so its sheet comes before any other.
  const topSheet = secondKey ? (
    <SecondKeySheet
      view={secondKey}
      method={method?.kind ?? "biometrics"}
      reports={engine.reports}
      onPhoneKey={() => void onSecondKey()}
      onBackupPasskey={(where) => void onSecondKey(where)}
      onSkip={() => void engine.request("signUpAction", { action: "skip" })}
      onDone={onSecondKeyDone}
    />
  ) : (
    sheet
  )
  // As on the web, the request's sheet that Add money replaced opens again once Add money is left
  // and the balance covers it. Another sheet, or a sign-out, drops it.
  useEffect(() => {
    if (!topUp) return
    if (topSheet || !account) return setTopUp(undefined)
    const asked = topUp.kind === "tag" ? topUp.request : undefined
    if (tab === "addFunds" || tab === "deposit" || !asked) return
    if (covers(asked.amount, spendable(account.balance, payment))) pay(topUp)
  })
  if (blocked) {
    // Try again boots the wallet again at once, or starts the page again when none runs.
    const onPress =
      blocked.kind === "webView"
        ? () =>
            void Linking.openURL(WEBVIEW_PLAY.app).catch(() =>
              Linking.openURL(WEBVIEW_PLAY.web).catch(() => {}),
            )
        : blocked.kind === "build"
        ? onUpdate
        : state
        ? () => void engine.request("retryBoot", null)
        : () => setLaunch((now) => ({ ...now, tries: now.tries + 1 }))
    const failure = blocked.kind === "notStarted" ? blocked.failure : undefined
    // The empty Presence keeps the sheets' place, so iOS slides away a sheet that was up.
    return (
      <>
        <BlockedScreen
          kind={blocked.kind}
          onPress={onPress}
          busy={"trying" in blocked && blocked.trying}
          report={failure && { failure, reports: engine.reports }}
          detail={blocked.kind === "build" ? blocked.detail : undefined}
          onDemo={onDemo}
        />
        <Sheet.Presence />
      </>
    )
  }
  /** A sheet or the scanner is over the page. */
  const covered = !!topSheet || scanning
  const walletOpen = tabOpen("wallet", where, covered)
  const withdrawAskedAt = investWithdrawing && sent?.step === "asked" ? sent.at : undefined
  const toldPayment = toldOnSheet(payment, withdrawAskedAt, seen) ? undefined : payment
  /**
   * The payment's notice under `on`'s balance, so it shows on whichever tab the person opens.
   * `PaymentVoice`, beside the tabs, says its result once.
   */
  const paymentNoticeOn = (on: BarTab) => (
    <PaymentNotice
      payment={toldPayment}
      // The dropped payment whose outcome the person left shows no tile.
      dropped={droppedVoiceKey(dropped) === leftDrop ? undefined : dropped}
      activity={account?.activity}
      l1Wallets={l1Wallets}
      paused={paused}
      reports={engine.reports}
      open={tabOpen(on, where, covered)}
      onRetry={pay}
      paymentProgress={paymentProgress}
      onMoveAgain={openMove}
      onOpen={openOutcome}
      onOpenRow={listedRow && (() => openDetail(listedRow))}
      onOpenActivity={() => open("activity")}
      onOpenDropped={lostOutcome && (() => openSheet({ kind: "dropped" }))}
      seen={seen}
    />
  )
  const logOutStops = stoppedByLogOut(payment)
  /**
   * A log out that didn't finish, first under the balance of the tab it left from while the page
   * still holds the account, with Try again unless a payment now runs, which Log out waits for.
   */
  const logOutNoticeOn = (on: BarTab) =>
    on === bar && state?.account && signOut.failure && !signOut.removing ? (
      <FailureMessage
        failure={signOut.failure}
        reports={engine.reports}
        words={shellCopy.logOutFailed}
        onRetry={logOutStops ? undefined : () => void onSignOut()}
      />
    ) : null
  const heads: Record<BarTab, BalancePage> = {
    accounts: accountsHead(account, savingsAccount(account), investAccount(account)),
    wallet: walletHead(account),
    savings: savingsHead(account?.savings, hidden),
    invest: investHead(account?.invest),
  }
  const pager: BalancePager = {
    pages: BAR_TABS.map((name) => shellCopy.nav[name]),
    at: BAR_TABS.indexOf(bar),
    onPage: (index: number) => open(BAR_TABS[index]!),
    slide,
    heads: BAR_TABS.map((name) => heads[name]),
  }
  // The sheet outlives the switch from the welcome to the shell, which iOS needs to dismiss it.
  const sheets = <Sheet.Presence>{topSheet}</Sheet.Presence>
  // A pay or move sheet keeps the shell under it, after a lost page too.
  if (page.welcome && !holding) {
    return (
      <>
        <WelcomeScreen
          welcome={page.welcome}
          reports={engine.reports}
          route={route?.kind}
          routeNote={note}
          dataStayed={signOut.dataStayed}
          multiPasskey={multiPasskey}
          addRunsOn={state?.addRunsOn}
          unremoved={unremoved}
          onCreate={() => void onSignUp()}
          onLogIn={onLogInLast}
          onUnlock={() => void onReopen()}
          onAnotherPasskey={() => void onSignIn()}
          onElsewhere={onElsewhere}
          onBack={onBack}
          onOpen={onOpenAccount}
          onRemove={onRemoveAccount}
          onDemo={onDemo}
        />
        {sheets}
      </>
    )
  }
  return (
    <>
      <Shell
        engine={engine}
        dock={searchDock}
        account={account}
        pages={stackOf(account ? where : { ...where, person: false })}
        onTab={open}
        onEnd={
          tab === "activity" && !over ? () => setShown((rows) => rows + ROWS_PER_PAGE) : undefined
        }
        onOpen={openPerson}
        onL1Wallet={(address) => setOver({ kind: "l1Wallet", address })}
        onSend={openSend}
        onPaylink={(id) => links.show({ kind: "paylink", id })}
        onSplit={(id) => links.show({ kind: "split", id })}
        onPay={pay}
        onRequest={openRequest}
        onAsk={(tag, amount, address) => openAsk({ tag, address }, amount)}
        onDeposit={(token) => {
          setDepositToken(token)
          open("deposit")
        }}
        onInvestDeposit={(line) => investDeposit(line, "addFunds")}
        onMove={(to, amount) => openMove(to === "savings" ? "in" : "out", amount)}
        onDetail={openDetail}
        onAction={(action) => {
          if (action === "send") openSheet({ kind: "send" })
          else if (action === "receive") onReceive()
          else if (action === "scan") setScanning(true)
          else if (action === "contacts") openContacts()
          else if (action === "addMoney") open("addFunds")
          else if (action === "yourCode") openYourCode()
          else if (action === "addToSavings") openMove("in")
          else if (action === "moveToWallet") openMove("out")
          else if (action === "paylinks") open("activity", "Pending")
          else open(action)
        }}
        onScan={() => setScanning(true)}
        onNotifications={() => open("notifications")}
        hidden={hidden}
        onHide={onHide}
        onDark={(dark) => appearance.set({ theme: dark ? "dark" : "light" })}
        swipeBack={action?.kind === "page" && !formBack}
        onSwipedBack={() => {
          const to = back(where)
          if (to) goBack(to)
        }}
        signingOut={!!signOut.leaving}
        onSignOut={() => void onSignOut()}
        logOutStops={logOutStops}
        remembered={last?.tag}
        onLeaveDemo={engine.demo ? demo.leave : undefined}
      >
        {(holds) =>
          holds === "person" ? (
            over?.kind === "l1Wallet" && account ? (
              <L1WalletScreen
                key={over.address}
                engine={engine}
                account={account}
                address={over.address}
                onBack={() => setOver(undefined)}
                onSend={(address) => pay({ kind: "address", address })}
                onRename={(renamed) => openSheet({ kind: "rename", renamed })}
                onOpen={openDetail}
              />
            ) : (
              person &&
              account && (
                <ContactScreen
                  key={person.tag}
                  engine={engine}
                  account={account}
                  person={person}
                  onBack={() => setOver(undefined)}
                  onRemoved={openContacts}
                  onSend={(tag, request) => pay({ kind: "tag", tag, ...(request && { request }) })}
                  onAsk={(tag) => openAsk({ tag })}
                  onRename={(renamed) => openSheet({ kind: "rename", renamed })}
                  onOpen={openDetail}
                  onOpenRequest={openAsked}
                  asked={lastAsk?.tag === person.tag ? lastAsk.amount : undefined}
                />
              )
            )
          ) : (
            <>
              {holds === "accounts" && (
                <AccountsScreen
                  account={account}
                  hidden={hidden}
                  onHide={onHide}
                  notice={
                    <>
                      {logOutNoticeOn("accounts")}
                      {page.notice ? (
                        <WayInNotice notice={page.notice} />
                      ) : (
                        <>
                          {tag && noMoney ? (
                            <SetupCard
                              engine={engine}
                              tag={tag}
                              onAddMoney={() => open("addFunds")}
                              testNetwork={testNetworkName(state?.network)}
                              spoken={multiPasskey}
                            />
                          ) : null}
                          {tag && tagReady ? (
                            <TagReadyCard tag={tag} onDismiss={() => setSetupFor(undefined)} />
                          ) : null}
                          {paymentNoticeOn("accounts")}
                        </>
                      )}
                    </>
                  }
                  receive={page.receive}
                  send={page.send}
                  onReceive={onReceive}
                  onSend={() => openSheet({ kind: "send" })}
                  pager={pager}
                  onWallet={() => open("wallet")}
                  savings={savingsAccount(account)}
                  onSavings={() => open("savings")}
                  invest={investAccount(account)}
                  onInvest={() => open("invest")}
                />
              )}
              {holds === "wallet" && (
                <HomeScreen
                  account={account}
                  hidden={hidden}
                  onHide={onHide}
                  notice={
                    <>
                      {logOutNoticeOn("wallet")}
                      {page.notice ? (
                        <WayInNotice notice={page.notice} />
                      ) : (
                        <>
                          {engine.demo && <DemoNotice />}
                          {account?.feesTooHigh && <FeesNotice />}
                          {paymentNoticeOn("wallet")}
                        </>
                      )}
                    </>
                  }
                  receive={page.receive}
                  send={page.send}
                  payment={paymentRow(payment, account?.activity, Date.now())}
                  open={walletOpen}
                  onReceive={onReceive}
                  onSend={() => openSheet({ kind: "send" })}
                  onOpen={openDetail}
                  onOpenPayment={openOutcome}
                  onViewAll={() => open("activity")}
                  pager={pager}
                />
              )}
              {holds === "savings" && (
                <SavingsScreen
                  savings={account?.savings}
                  activity={account?.activity}
                  hidden={hidden}
                  onHide={onHide}
                  notice={
                    <>
                      {logOutNoticeOn("savings")}
                      {page.notice ? null : paymentNoticeOn("savings")}
                    </>
                  }
                  pager={pager}
                  onOpen={openDetail}
                  onVault={(id) => openSheet({ kind: "vault", id })}
                  onViewAll={() => open("activity", "Savings")}
                  moves={{ onAdd: () => openMove("in"), onMoveOut: () => openMove("out") }}
                />
              )}
              {holds === "invest" && (
                <InvestScreen
                  invest={account?.invest}
                  hidden={hidden}
                  onHide={onHide}
                  notice={
                    <>
                      {logOutNoticeOn("invest")}
                      {page.notice ? null : paymentNoticeOn("invest")}
                    </>
                  }
                  pager={pager}
                  onOpen={(line) => {
                    setInvestAsset(line.id)
                    open("investAsset")
                  }}
                  onDeposit={(line) => investDeposit(line)}
                  onWithdraw={investWithdraw}
                  open={tabOpen("invest", where, covered)}
                  onReadAgain={() => engine.request("readInvest", null)}
                />
              )}
              {holds === "investAsset" && investShown && (
                <InvestAssetScreen
                  key={investShown.id}
                  engine={engine}
                  line={investShown}
                  hidden={hidden}
                  onBack={() => open(bar)}
                  onDeposit={() => investDeposit(investShown, "investAsset")}
                  onWithdraw={() => investWithdraw(investShown)}
                />
              )}
              {holds === "activity" && (
                <ActivityScreen
                  key={activityFilter}
                  activity={account?.activity}
                  limit={shown}
                  initialFilter={activityFilter}
                  onOpen={openDetail}
                  onBack={() => open(bar)}
                />
              )}
              {holds === "send" && account && (
                <SendScreen
                  key={sendQuery}
                  engine={engine}
                  account={account}
                  onBack={() => open(bar)}
                  onPick={(tag) => pay({ kind: "tag", tag })}
                  onAll={openContacts}
                  initialQuery={sendQuery}
                />
              )}
              {holds === "ask" && account && (
                <AskScreen
                  engine={engine}
                  account={account}
                  onBack={() => open(bar)}
                  onPick={openAsk}
                  onRequestLink={() => openRequest()}
                />
              )}
              {holds === "withdraw" && account && (
                <WithdrawScreen
                  engine={engine}
                  l1Wallets={account.contacts?.l1Wallets ?? []}
                  onBack={() => open(bar)}
                  onSend={(address) => pay({ kind: "address", address })}
                  onL1Wallet={(address) => setOver({ kind: "l1Wallet", address })}
                />
              )}
              {holds === "request" && account && (
                <RequestScreen
                  key={requestAmount}
                  engine={engine}
                  account={account}
                  initialAmount={requestAmount}
                  {...(splits && {
                    onSplit: (total: string, note: string) => {
                      setBill({ total, note })
                      open("split")
                    },
                  })}
                  onBack={() => open(bar)}
                />
              )}
              {holds === "split" && account && (
                <SplitFormScreen
                  engine={engine}
                  account={account}
                  {...bill}
                  onBack={() => open(bar)}
                  onCreated={(index) => openSplit(index, true)}
                  onWay={(id) => openSheet({ kind: "payWay", id })}
                />
              )}
              {holds === "splitPage" && account && (
                <SplitScreen
                  key={split.index}
                  engine={engine}
                  index={split.index}
                  created={split.created}
                  onBack={goActivity}
                />
              )}
              {holds === "addFunds" && account && (
                <AddFundsScreen
                  engine={engine}
                  onPick={(token) => {
                    setDepositToken(token)
                    open("deposit")
                  }}
                  invest={account.invest?.lines ?? []}
                  onInvest={(line) => investDeposit(line, "addFunds")}
                  onBack={() => open(bar)}
                  testNetwork={testNetworkName(state?.network)}
                />
              )}
              {holds === "deposit" && account && depositToken && (
                <DepositScreen
                  key={depositToken.address}
                  engine={engine}
                  token={depositToken}
                  onBack={() => open("addFunds")}
                  tabName={shellCopy.nav[bar]}
                  onTab={() => open(bar)}
                  testNetwork={testNetworkName(state?.network)}
                  spoken={multiPasskey}
                />
              )}
              {holds === "investDeposit" && account && investing && (
                <InvestDepositScreen
                  key={investing.id}
                  engine={engine}
                  line={investing}
                  onBack={() => open(investFrom ?? bar)}
                  tabName={shellCopy.nav[bar]}
                  onTab={() => open(bar)}
                  testNetwork={testNetworkName(state?.network)}
                  spoken={multiPasskey}
                />
              )}
              {holds === "notifications" && account && (
                <NotificationsScreen
                  notifications={account.notifications}
                  contacts={account.contacts}
                  onShown={onNotificationsShown}
                  opener={(item) => {
                    // Opening an entry may clear it, so only an entry whose row or Account
                    // protection opens is opened.
                    const tap = entryTap(item, account.activity, multiPasskey, splits)
                    if (!tap) return undefined
                    if (tap === "read")
                      return () =>
                        void engine.request("notificationsAction", { action: "read", id: item.id })
                    return () => {
                      void engine.request("notificationsAction", { action: "open", id: item.id })
                      if (tap === "protection") open("protection")
                      else if ("split" in tap) openSplit(tap.split)
                      else openDetail(tap.open)
                    }
                  }}
                  onRequest={({ requestId, tag }) =>
                    openAsked({ id: requestId, ...requestParty(account.contacts, { tag }) })
                  }
                  onDismiss={(item) =>
                    void engine.request("notificationsAction", { action: "dismiss", id: item.id })
                  }
                  onDismissRequest={({ id }) =>
                    void engine.request("notificationsAction", { action: "dismissRequest", id })
                  }
                  onClear={() => void engine.request("notificationsAction", { action: "clear" })}
                  onBack={() => open(bar)}
                />
              )}
              {holds === "settings" && account && (
                <SettingsScreen
                  tag={account.tag}
                  look={look}
                  onLook={appearance.set}
                  hidden={hidden}
                  onHide={onHide}
                  sharing={state?.prefs?.analyticsConsent === true}
                  onShare={onShare}
                  unlock={method}
                  unlockOn={state?.prefs?.biometricUnlock !== false}
                  onUnlock={onUnlock}
                  multiPasskey={multiPasskey}
                  protection={keys}
                  onProtection={() => open("protection")}
                  showingWork={showingWork}
                  checkPace={checkPace}
                  network={state?.network}
                  app={app}
                  pageBuild={state?.build}
                  onBack={() => open(bar)}
                />
              )}
              {holds === "protection" && account && (
                <AccountProtectionScreen
                  engine={engine}
                  protection={keys}
                  method={method?.kind ?? "biometrics"}
                  places={backupPlaces}
                  onAdd={(key) => openSheet({ kind: "keyAdd", key })}
                  onBack={() => open("settings")}
                />
              )}
              {holds === "contacts" && account && (
                <ContactsScreen
                  engine={engine}
                  account={account}
                  onBack={() => open(contactsFrom)}
                  onOpen={openPerson}
                  onRequests={() => open("requests")}
                />
              )}
              {holds === "requests" && account && (
                <NonContactRequestsScreen
                  engine={engine}
                  account={account}
                  onBack={() => open("contacts")}
                  onOpenRequest={openAsked}
                />
              )}
            </>
          )
        }
      </Shell>
      {sheets}
      {!page.welcome && !page.notice && (
        <PaymentVoice
          payment={toldPayment}
          dropped={account?.dropped}
          activity={account?.activity}
          l1Wallets={account?.contacts?.l1Wallets}
          paused={paused}
        />
      )}
      {scanning && account && (
        <ScanScreen
          engine={engine}
          contacts={account.contacts?.all ?? []}
          onClose={() => setScanning(false)}
          onSend={(tag) => {
            setScanning(false)
            openSend(tag)
          }}
          onContact={({ tag, address }) => {
            setScanning(false)
            openPerson({ tag, address })
          }}
          onLink={(link) => {
            setScanning(false)
            links.show(link)
          }}
        />
      )}
    </>
  )
}

/** Runs `run` in the render in which `on` turns true, so no effect follows it. */
function useWhenTrue(on: boolean, run: () => void) {
  const [was, setWas] = useState(on)
  if (on === was) return
  setWas(on)
  if (on) run()
}
