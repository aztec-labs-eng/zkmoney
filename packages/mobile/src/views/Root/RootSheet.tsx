import type {
  ChatLine,
  EngineProtection,
  EngineSavingsLine,
  EngineSplitPage,
} from "@obsidion/mobile-engine/protocol"
import { contactOf, counterpartyOf } from "../../logic/contacts/contacts"
import type {
  EngineClient,
  WalletAccount,
  WalletState,
} from "../../logic/engineClient/engineClient"
import type { Links, ShownLink } from "../../logic/links/links"
import type { OpenedLinks, OpenedNext } from "../../logic/links/opened"
import type { Retry } from "../../logic/outcome/outcome"
import { choicesFor } from "../../logic/passkeyChoice/passkeyChoice"
import { failedKey } from "../../logic/payment/payment"
import type { Sends } from "../../logic/payment/sends"
import type { MoveDirection } from "../../logic/savings/savingsMove"
import { l1WalletNamed, l1WalletTitle } from "../../logic/withdraw/withdraw"
import { ClaimSheet } from "../ClaimSheet/ClaimSheet"
import { FiltersSheet } from "../FiltersSheet/FiltersSheet"
import { ConsentSheet } from "../ConsentSheet/ConsentSheet"
import { LinkSheet } from "../LinkSheet/LinkSheet"
import { PasskeyChoiceSheet } from "../PasskeyChoiceSheet/PasskeyChoiceSheet"
import { AskSheet } from "../AskSheet/AskSheet"
import { RenameSheet } from "../RenameSheet/RenameSheet"
import { PaySheet, type PaidRequest, type PayTo } from "../PaySheet/PaySheet"
import { OutcomeSheet } from "../PaymentOutcome/PaymentOutcome"
import { ReceiveSheet } from "../ReceiveSheet/ReceiveSheet"
import { RequestLinkSheet } from "../RequestLinkSheet/RequestLinkSheet"
import { SplitLinkSheet } from "../SplitLinkSheet/SplitLinkSheet"
import { SplitPageSheet } from "../SplitScreen/SplitScreen"
import { PayWaySheet } from "../PayWaySheet/PayWaySheet"
import { SendSheet } from "../SendSheet/SendSheet"
import { KeyAddSheet } from "../KeyAddSheet/KeyAddSheet"
import { SavingsMoveSheet } from "../SavingsMoveSheet/SavingsMoveSheet"
import { InvestWithdrawSheet } from "../InvestWithdrawSheet/InvestWithdrawSheet"
import { RequestSheet } from "../RequestSheet/RequestSheet"
import { TxDetailSheet } from "../TxDetailSheet/TxDetailSheet"
import { VaultDetailsSheet } from "../VaultDetailsSheet/VaultDetailsSheet"
import { SecondKeySheet } from "../SecondKeySheet/SecondKeySheet"
import { WayInSheet } from "../WayInSheet/WayInSheet"
import type { Auth } from "./useAuth"
import type { Navigation, Over } from "./useNavigation"
import type { Outcomes } from "./useOutcomes"

interface Options {
  engine: EngineClient
  state: WalletState | undefined
  /** The account whose pages show, or the one the pay sheet opened on. */
  account: WalletAccount | undefined
  link: OpenedNext | undefined
  claiming: ShownLink | undefined
  links: Links
  openedLinks: OpenedLinks
  sends: Sends
  nav: Navigation
  auth: Auth
  outcomes: Outcomes
  /** The open request sheet's bubble, while the chat still has it. */
  askedLine: ChatLine | undefined
  /** The line of the open vault details, while Savings lists it. */
  vaultLine: EngineSavingsLine | undefined
  /** The account's keys, once read. */
  keys: EngineProtection | undefined
  hidden: boolean
  /** iOS or Android ended the app's background time while the payment ran. */
  paused: boolean
  /** The analytics ask waits for its answer. */
  consent: boolean
  pay(to: PayTo): void
  openMove(direction: MoveDirection, amount?: string, vault?: string): void
  retry(again: Retry): void
  /** Add money replaces a request's pay sheet, which opens again once the balance covers it. */
  onTopUp(to: PayTo): void
  /** A request reached someone, which their chat confirms. */
  onAsked(ask: { tag: string; amount: string }): void
  onConsent(share: boolean): void
  onDemo?(): void
  /** Receive offers Split a bill. */
  splits: boolean
  /** The open split page, and the sheet it holds open over it. */
  splitPage: EngineSplitPage | undefined
  splitSheet: EngineSplitPage["sheet"]
}

/**
 * The one sheet over the app's pages, or nothing. It is a function and not a component, because
 * `Sheet.Presence` keeps the sheet's own element up until iOS has slid it away.
 */
export function rootSheet({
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
  consent,
  pay,
  openMove,
  retry,
  onTopUp,
  onAsked,
  onConsent,
  onDemo,
  splits,
  splitPage,
  splitSheet,
}: Options) {
  const {
    over,
    person,
    pageSheet,
    opens,
    paying,
    moving,
    vaultSheet,
    investWithdrawing,
    detail,
    askedSheet,
    asked,
    closeSheet,
    closePay,
    closeMove,
    closeInvestWithdraw,
    activityFilters,
    filterActivity,
    setOver,
    open,
    openSend,
    openRequest,
    openSplitForm,
  } = nav
  const {
    route,
    note,
    page,
    method,
    backupPlaces,
    last,
    choosing,
    secondKey,
    onSignIn,
    onLogIn,
    onLogInLast,
    onChoose,
    onStopChoosing,
    onCancelTag,
    onSignUp,
    onSecondKey,
    onSecondKeyDone,
  } = auth
  const {
    see,
    sendOutcome,
    sendRetry,
    droppedSheet,
    droppedRetry,
    viewLastPayment,
    opened,
    openedOutcome,
    leavingOutcome,
  } = outcomes
  const l1Wallets = account?.contacts?.l1Wallets
  const investWithdrawn =
    investWithdrawing &&
    (account?.invest?.lines.find((line) => line.id === investWithdrawing.line.id) ??
      investWithdrawing.line)
  // The item's mark opens whoever the funds moved with or a request went to, or the wallet they
  // left for or came from, unless its page is already open.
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
          onTopUp(paying.to)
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
        cancel={detail?.cancel}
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
    ) : pageSheet?.kind === "filters" ? (
      <FiltersSheet
        key={opens}
        filters={activityFilters}
        account={account}
        onApply={(filters) => {
          filterActivity(filters)
          closeSheet(pageSheet)
        }}
        onClose={() => closeSheet(pageSheet)}
      />
    ) : account && pageSheet?.kind === "ask" ? (
      <AskSheet
        key={opens}
        engine={engine}
        tag={pageSheet.tag}
        initialAmount={pageSheet.amount}
        onAsked={(amount) => {
          closeSheet(pageSheet)
          onAsked({ tag: pageSheet.tag, amount })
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
                openSplitForm()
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
      consent && <ConsentSheet onAnswer={onConsent} />
    )
  // The sign-up waits for the second key's answer, so its sheet comes before any other.
  return secondKey ? (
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
}
