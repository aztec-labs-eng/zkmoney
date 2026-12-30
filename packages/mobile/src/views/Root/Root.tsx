import type {
  EngineInvestLine,
  EngineProtection,
  PasskeyAssertion,
} from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { AppState, BackHandler, Linking } from "react-native"
import { Sheet, usePageSlide } from "@obsidion/mobile-ds"
import { useTick } from "../../hooks/useTick"
import type { Appearance } from "../../logic/appearance/appearance"
import { asksConsent } from "../../logic/consent/consent"
import type { Links } from "../../logic/links/links"
import type { Sends } from "../../logic/payment/sends"
import type { OpenedLinks } from "../../logic/links/opened"
import { contactOf, type Person } from "../../logic/contacts/contacts"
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
import { nativeName, type EngineClient } from "../../logic/engineClient/engineClient"
import type { Retry } from "../../logic/outcome/outcome"
import { spendable, type EnginePayment } from "../../logic/payment/payment"
import { covers } from "../../logic/pay/sharePay"
import { withRemembered } from "../../logic/protection/protection"
import { followProtection } from "../../logic/protection/protectionReads"
import type { ShowingWork } from "../../logic/payment/showingWork"
import { funded, noMoneyYet, signedUpAccount } from "../../logic/receive/receive"
import { investGone } from "../../logic/invest/invest"
import type { MoveDirection } from "../../logic/savings/savingsMove"
import { screenFor } from "../../logic/screen/screen"
import { stoppedByLogOut } from "../../logic/signOut/signOut"
import { resumedAdd } from "../../logic/keyAdd/keyAdd"
import { back, backAction, BAR_TABS, stackOf } from "../../logic/stack/stack"
import { BlockedScreen } from "../BlockedScreen/BlockedScreen"
import { PaymentVoice } from "../PaymentNotice/PaymentNotice"
import { draftSend, openingForm, type PayTo } from "../PaySheet/PaySheet"
import { ScanScreen } from "../ScanScreen/ScanScreen"
import type { CheckPace, DailyDigest } from "../SettingsScreen/SettingsScreen"
import type { InvestOpening } from "../InvestWithdrawSheet/InvestWithdrawSheet"
import { Shell } from "../Shell/Shell"
import { WelcomeScreen } from "../WelcomeScreen/WelcomeScreen"
import { RootPage } from "./RootPage"
import { rootSheet } from "./RootSheet"
import { useAuth } from "./useAuth"
import { useNavigation } from "./useNavigation"
import { useOutcomes } from "./useOutcomes"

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
  /** Whether iOS tells the person of payments found while the app is away, for Settings. */
  notifying?: ShowingWork
  /** How often the phone checks for payments while the app is away, for Settings. */
  checkPace?: CheckPace
  /** Whether the phone sends a daily summary, for Settings' switch. */
  dailyDigest?: DailyDigest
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

/** No store, for a read that only one page makes. */
const NO_STORE = { get: () => undefined, subscribe: () => () => {} }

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
  notifying,
  checkPace,
  dailyDigest,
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
  /** Split a bill, which the build offers outside the demo, whose account isn't on a chain. */
  const splits = splitBill && !engine.demo
  const nav = useNavigation({
    // A log out that didn't finish says so on the tab it left from until open() shows another.
    onOpen: () => dropLogOutFailure(),
    splits,
  })
  const {
    bar,
    tab,
    over,
    person,
    pageSheet,
    paying,
    moving,
    vaultSheet,
    investWithdrawing,
    asked,
    scanning,
    investAsset,
    where,
    openSheet,
    closeSheet,
    closePay,
    closeMove,
    closeInvestWithdraw,
    openDetail,
    setOver,
    setScanning,
    open,
    showAccounts,
    showMore,
    openSend,
    openRequest,
    openContacts,
    openDeposit,
    leaveInvestAsset,
    investDeposit,
    openPerson,
    goBack,
    bill,
    split,
    openSplitForm,
    openSplit,
  } = nav
  /** The account whose add's sheet opened by itself, or was open already, so it opens once. */
  const resumed = useRef<string>(undefined)
  useEffect(() => {
    const address = multiPasskey ? resumedAdd(state?.account, resumed.current) : undefined
    if (!address || (pageSheet && pageSheet.kind !== "keyAdd")) return
    resumed.current = address
    if (!pageSheet) openSheet({ kind: "keyAdd" })
  })
  /** A request's pay sheet that Add money replaced while the balance was short of its amount. */
  const [topUp, setTopUp] = useState<PayTo>()
  /**
   * The @tag of the account last seen with no money: once its first money arrives, Accounts says
   * the @tag is theirs, until dismissed.
   */
  const [setupFor, setSetupFor] = useState<string>()
  /** The address of the account a sign-up opened, while it shows no money (`signedUpAccount`). */
  const [newAccount, setNewAccount] = useState<string>()
  /** The request that just reached someone, which their chat confirms for a few seconds. */
  const [lastAsk, setLastAsk] = useState<{ tag: string; amount: string }>()
  useEffect(() => {
    if (!lastAsk) return
    const timer = setTimeout(() => setLastAsk(undefined), ASKED_SHOWN_MS)
    return () => clearTimeout(timer)
  }, [lastAsk])
  /** The person answered the analytics ask, which waits no more for the page to post the answer. */
  const [consentAnswered, setConsentAnswered] = useState(false)
  const screen = screenFor(state)
  const auth = useAuth({
    engine,
    state,
    askEarly,
    testPasskey,
    pages: {
      showAccounts,
      backToTab: () => open(bar),
      closeSheet: () => {
        if (pageSheet?.kind !== "pay") closeSheet(pageSheet)
      },
      closeScanner: () => setScanning(false),
    },
  })
  const {
    route,
    note,
    way,
    page,
    remembered,
    last,
    signingUp,
    signOut,
    unremoved,
    onSignIn,
    onLogInLast,
    onReopen,
    onOpenAccount,
    onRemoveAccount,
    onSignUp,
    onElsewhere,
    onBack,
    onSignOut,
    dropLogOutFailure,
  } = auth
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
  // The split page's sheet, which the page holds: rendered only while it is open, so
  // `Sheet.Presence` sees it go.
  const splitPages = tab === "splitPage" ? engine.store("splitPage") : NO_STORE
  const splitPage = useSyncExternalStore(splitPages.subscribe, splitPages.get)
  const splitSheet = splitPage?.index === split.index ? splitPage.sheet : undefined
  /** Receive's QR code and link, or Add money while the @tag takes no payments yet. */
  const openYourCode = () => (noMoney ? open("addFunds") : openRequest())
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
  // The request's sheet follows its bubble, and goes once the request is no longer open.
  const askedLine =
    asked &&
    account?.chats?.byTag[asked.tag.toLowerCase()]?.find((line) => line.request?.id === asked.id)
  // A vault's details follow its line, and go while Savings doesn't list it, as the web's do.
  const vaultLine = vaultSheet && account?.savings?.lines.find((line) => line.id === vaultSheet.id)
  // An asset that leaves Invest takes its page with it, as on the web.
  useWhenTrue(tab === "investAsset" && investGone(account?.invest, investAsset), leaveInvestAsset)
  /** Opens an investing asset's withdraw sheet, with the address and amount Try again gives. */
  const investWithdraw = (line: EngineInvestLine, opening?: InvestOpening) => {
    sends.clear()
    openSheet({ kind: "investWithdraw", line, opening })
  }
  const outcomes = useOutcomes({ account, payment, sent, claiming, links, nav })
  const { claimAgain, sendOutcome, droppedSheet, toldPayment } = outcomes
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
  /** iOS or Android ended the app's background time while the payment ran. */
  const paused = !!state?.busy?.interrupted
  const topSheet = rootSheet({
    engine,
    state,
    account,
    link,
    claiming,
    links,
    openedLinks,
    sends,
    nav,
    auth,
    outcomes,
    askedLine,
    vaultLine,
    keys,
    hidden,
    paused,
    consent: !consentAnswered && asksConsent(state, payment, !!engine.demo),
    pay,
    openMove,
    retry,
    onTopUp: setTopUp,
    onAsked: setLastAsk,
    onConsent,
    onDemo,
    splits,
    splitPage,
    splitSheet,
  })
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
  const logOutStops = stoppedByLogOut(payment)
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
        onEnd={tab === "activity" && !over ? showMore : undefined}
        onOpen={openPerson}
        onL1Wallet={(address) => setOver({ kind: "l1Wallet", address })}
        onSend={openSend}
        onPaylink={(id) => links.show({ kind: "paylink", id })}
        onSplit={(id) => links.show({ kind: "split", id })}
        onPay={pay}
        onRequest={openRequest}
        onAsk={(tag, amount, address) => openAsk({ tag, address }, amount)}
        onDeposit={openDeposit}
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
        {(holds) => (
          <RootPage
            holds={holds}
            engine={engine}
            state={state}
            account={account}
            nav={nav}
            auth={auth}
            outcomes={outcomes}
            payment={payment}
            paymentProgress={paymentProgress}
            paused={paused}
            covered={covered}
            slide={slide}
            hidden={hidden}
            onHide={onHide}
            noMoney={noMoney}
            tagReady={tagReady}
            onTagSeen={() => setSetupFor(undefined)}
            lastAsk={lastAsk}
            keys={keys}
            multiPasskey={multiPasskey}
            logOutStops={logOutStops}
            look={look}
            appearance={appearance}
            app={app}
            showingWork={showingWork}
            notifying={notifying}
            checkPace={checkPace}
            dailyDigest={dailyDigest}
            onShare={onShare}
            onUnlock={onUnlock}
            onReceive={onReceive}
            pay={pay}
            openMove={openMove}
            openAsk={openAsk}
            investWithdraw={investWithdraw}
            splits={splits}
          />
        )}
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
