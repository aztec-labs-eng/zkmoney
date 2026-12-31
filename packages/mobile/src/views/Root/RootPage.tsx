import type { EngineInvestLine, EngineProtection } from "@obsidion/mobile-engine/protocol"
import entryCopy from "@obsidion/wallet-features/activity/ActivityFeedEntry/ActivityFeedEntry.copy"
import { NO_FILTERS } from "@obsidion/wallet-features/activity/activityFilters"
import { useCallback } from "react"
import type { Appearance, AppearanceChoice } from "../../logic/appearance/appearance"
import { requestParty, type Person } from "../../logic/contacts/contacts"
import { entryTap, unseenRequest } from "../../logic/notifications/notifications"
import type {
  EngineClient,
  WalletAccount,
  WalletState,
} from "../../logic/engineClient/engineClient"
import { droppedVoiceKey, paymentRow, type EnginePayment } from "../../logic/payment/payment"
import type { ShowingWork } from "../../logic/payment/showingWork"
import { testNetworkName } from "../../logic/receive/receive"
import type { MoveDirection } from "../../logic/savings/savingsMove"
import type { LogOutStops } from "../../logic/signOut/signOut"
import { investAccount, savingsAccount } from "../../logic/accounts/accounts"
import { BAR_TABS, tabOpen, type BarTab, type Page } from "../../logic/stack/stack"
import { AccountsScreen, accountsHead } from "../AccountsScreen/AccountsScreen"
import { ActivityScreen } from "../ActivityScreen/ActivityScreen"
import { ContactScreen } from "../ContactScreen/ContactScreen"
import { ContactsScreen } from "../ContactsScreen/ContactsScreen"
import { NonContactRequestsScreen } from "../NonContactRequests/NonContactRequests"
import { OpenPaylinksScreen } from "../OpenPaylinksScreen/OpenPaylinksScreen"
import { OpenRequestsScreen } from "../OpenRequestsScreen/OpenRequestsScreen"
import { DemoNotice } from "../DemoNotice/DemoNotice"
import { vaultChoices } from "../FiltersSheet/FiltersSheet"
import { FeesNotice } from "../FeesNotice/FeesNotice"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { HomeScreen, walletHead } from "../HomeScreen/HomeScreen"
import { PaymentNotice } from "../PaymentNotice/PaymentNotice"
import { AskScreen } from "../AskScreen/AskScreen"
import type { BalancePage, BalancePager } from "../BalanceHead/BalanceHead"
import type { PayTo } from "../PaySheet/PaySheet"
import { AddFundsScreen } from "../AddFundsScreen/AddFundsScreen"
import { DepositScreen } from "../DepositScreen/DepositScreen"
import { InvestDepositScreen } from "../InvestDepositScreen/InvestDepositScreen"
import { RequestScreen } from "../RequestScreen/RequestScreen"
import { SplitFormScreen } from "../SplitFormScreen/SplitFormScreen"
import { SplitScreen } from "../SplitScreen/SplitScreen"
import { SendScreen } from "../SendScreen/SendScreen"
import { L1WalletScreen } from "../L1WalletScreen/L1WalletScreen"
import { WithdrawScreen } from "../WithdrawScreen/WithdrawScreen"
import { NotificationsScreen } from "../NotificationsScreen/NotificationsScreen"
import { SettingsScreen, type CheckPace } from "../SettingsScreen/SettingsScreen"
import { AccountProtectionScreen } from "../AccountProtectionScreen/AccountProtectionScreen"
import { SetupCard, TagReadyCard } from "../SetupCard/SetupCard"
import type { InvestOpening } from "../InvestWithdrawSheet/InvestWithdrawSheet"
import { InvestAssetScreen } from "../InvestAssetScreen/InvestAssetScreen"
import { InvestScreen, investHead } from "../InvestScreen/InvestScreen"
import { SavingsScreen, savingsHead } from "../SavingsScreen/SavingsScreen"
import { copy as shellCopy } from "../Shell/Shell.copy"
import type { OpenedRequest } from "../RequestSheet/RequestSheet"
import { WayInNotice } from "../WayInNotice/WayInNotice"
import type { Auth } from "./useAuth"
import type { Navigation } from "./useNavigation"
import type { Outcomes } from "./useOutcomes"

interface Props {
  /** The page to draw: a tab's own, or one over it. */
  holds: Page
  engine: EngineClient
  state: WalletState | undefined
  /** The account whose pages show, or the one the pay sheet opened on. */
  account: WalletAccount | undefined
  nav: Navigation
  auth: Auth
  outcomes: Outcomes
  payment: EnginePayment | undefined
  /** How far a proving payment has likely come, for the payment notice. None, a spinner. */
  paymentProgress?(payment: EnginePayment, now: number): number | undefined
  /** iOS or Android ended the app's background time while the payment ran. */
  paused: boolean
  /** A sheet or the scanner is over the page. */
  covered: boolean
  /** The slide of the page dots, which carries on across the tabs. */
  slide: BalancePager["slide"]
  hidden: boolean
  onHide(hide: boolean): void
  /** The account waits for its first money. */
  noMoney: boolean
  /** The first money arrived, so Accounts says the @tag is theirs until dismissed. */
  tagReady: boolean
  onTagSeen(): void
  /** The request that just reached someone, which their chat confirms. */
  lastAsk: { tag: string; amount: string } | undefined
  /** The account's keys, once read. */
  keys: EngineProtection | undefined
  multiPasskey: boolean
  /** The payment Log out waits for, if one runs. */
  logOutStops: LogOutStops | undefined
  look: AppearanceChoice
  appearance: Appearance
  app: { version: string; build: string }
  showingWork?: ShowingWork
  checkPace?: CheckPace
  onShare(share: boolean): void
  onUnlock(on: boolean): void
  onReceive(): void
  pay(to: PayTo): void
  openMove(direction: MoveDirection, amount?: string, vault?: string): void
  openAsk(person: Person, amount?: string): void
  investWithdraw(line: EngineInvestLine, opening?: InvestOpening): void
  /** Request link offers Split a bill, and a split's notification opens its page. */
  splits: boolean
}

/** The page a tab holds, or the one open over it, with the notices under each tab's balance. */
export function RootPage({
  holds,
  engine,
  state,
  account,
  nav,
  auth,
  outcomes,
  payment,
  paymentProgress,
  paused,
  covered,
  slide,
  hidden,
  onHide,
  noMoney,
  tagReady,
  onTagSeen,
  lastAsk,
  keys,
  multiPasskey,
  logOutStops,
  look,
  appearance,
  app,
  showingWork,
  checkPace,
  onShare,
  onUnlock,
  onReceive,
  pay,
  openMove,
  openAsk,
  investWithdraw,
  splits,
}: Props) {
  const {
    bar,
    over,
    person,
    contactsFrom,
    shown,
    depositToken,
    investing,
    investFrom,
    investAsset,
    sendQuery,
    requestAmount,
    activityFilters,
    filterActivity,
    where,
    openSheet,
    openDetail,
    openCancel,
    setOver,
    open,
    openRequest,
    openContacts,
    openList,
    openNonContacts,
    leave,
    openDeposit,
    openInvestAsset,
    investDeposit,
    openPerson,
    bill,
    split,
    openSplitForm,
    openSplit,
  } = nav
  const { page, method, backupPlaces, signOut, onSignOut } = auth
  const { seen, leftDrop, openOutcome, dropped, lostOutcome, listedRow, toldPayment } = outcomes
  const tag = account?.tag
  const l1Wallets = account?.contacts?.l1Wallets
  /** The investing asset whose page is open, as Invest lists it now. */
  const investShown = account?.invest?.lines.find((line) => line.id === investAsset)
  const walletOpen = tabOpen("wallet", where, covered)
  const onNotificationsShown = useCallback(
    (shown: boolean) =>
      void engine.request("notificationsAction", { action: shown ? "show" : "hide" }),
    [engine],
  )
  /** Opens a request's sheet. Opening one that Notifications lists counts as seeing it there. */
  const openAsked = (request: OpenedRequest) => {
    const { id } = request
    if (unseenRequest(account?.notifications, id))
      void engine.request("notificationsAction", { action: "openRequest", id })
    openSheet({ kind: "request", request })
  }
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
  return holds === "person" ? (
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
                  {tag && tagReady ? <TagReadyCard tag={tag} onDismiss={onTagSeen} /> : null}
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
          payment={paymentRow(payment, account?.activity, Date.now(), entryCopy.status)}
          open={walletOpen}
          onReceive={onReceive}
          onSend={() => openSheet({ kind: "send" })}
          onOpen={openDetail}
          onOpenPayment={openOutcome}
          onViewAll={() => open("activity")}
          onOpenList={openList}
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
          onViewAll={() => open("activity", { ...NO_FILTERS, account: "savings" })}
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
          onOpen={(line) => openInvestAsset(line.id)}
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
          engine={engine}
          activity={account?.activity}
          limit={shown}
          filters={activityFilters}
          vaults={vaultChoices(account)}
          onFilters={filterActivity}
          onOpenFilters={() => openSheet({ kind: "filters" })}
          onReadAgain={() => void engine.request("readInvest", null)}
          onOpen={openDetail}
          onOpenList={openList}
          onBack={() => open(bar)}
        />
      )}
      {holds === "openRequests" && account && (
        <OpenRequestsScreen
          engine={engine}
          account={account}
          onNew={() => open(noMoney ? "addFunds" : "ask")}
          onOpen={openDetail}
          onOpenRequest={openAsked}
          onPay={(tag, request) => pay({ kind: "tag", tag, request })}
          onNonContacts={openNonContacts}
          onBack={leave}
        />
      )}
      {holds === "openPaylinks" && (
        <OpenPaylinksScreen
          activity={account?.activity}
          onNew={() => pay({ kind: "link" })}
          onOpen={openDetail}
          onCancel={openCancel}
          onBack={leave}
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
            onSplit: (total: string, note: string) => openSplitForm({ total, note }),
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
          onBack={leave}
        />
      )}
      {holds === "addFunds" && account && (
        <AddFundsScreen
          engine={engine}
          onPick={openDeposit}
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
          onRequests={openNonContacts}
        />
      )}
      {holds === "requests" && account && (
        <NonContactRequestsScreen
          engine={engine}
          account={account}
          onBack={leave}
          onOpenRequest={openAsked}
        />
      )}
    </>
  )
}
