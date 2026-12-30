import { useMemo, useState, type ReactNode } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  canSelfFinalizeWithdrawal,
  type NotificationEntry,
  type ReadonlyStore,
  receivesToAccount,
  type SwapExitReason,
  UNREAD,
  swapExitReasonFor,
  withdrawalAmounts,
  type WithdrawalRecord,
  withdrawalReleaseEta,
  withdrawalWait,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useOptionalStore } from "@obsidion/wallet-features/flows/useOptionalStore"
import { Icon, PrimaryGradientButton, TextLink } from "@obsidion/web-ds"
import { useAnalytics } from "../../../lib/analytics"
import { usdFigure } from "../../parts/format"
import { AddressLink } from "../../parts/AddressLink/AddressLink"
import { useL1Links } from "../../parts/detailRows"
import { withdrawalDestination } from "@obsidion/wallet-features/paylink/linkWithdrawal"
import { BalanceSkeleton } from "../../parts/Skeletons"
import type { EntryOpener } from "../../shell/NotificationsPanel/NotificationsPanel"
import { NotificationsBell } from "../../shell/NotificationsBell/NotificationsBell"
import { withdrawalStatus } from "../../withdraw/WithdrawalDetailModal"
import { operationIdOf } from "@obsidion/wallet-features/operations/operationEntries"
import { TabLine } from "../../operations/TabLine"
import { releaseNote } from "@obsidion/wallet-features/withdraw/waitingNote"
import { SwapExitModal } from "../../withdraw/SwapExitModal"
import { WithdrawalExitModal } from "../../withdraw/WithdrawalExitModal"
import { InvitationChrome } from "../../onboarding/InvitationChrome"
import { useGoldenTicketOffer } from "@obsidion/wallet-features/flows/paylink/useGoldenTicketOffer"
import { ticketKnownSpent } from "@obsidion/wallet-features/flows/paylink/ticketSpent"
import { PaylinkOnboardingScreen } from "../PaylinkOnboardingScreen"
import { ticketSignupResumable } from "@obsidion/wallet-features/flows/paylink/ticketContinuation"
import {
  linkBaseUnits,
  ticketThresholdLabel,
} from "@obsidion/wallet-features/flows/paylink/ticketThresholdUnits"
import ticketCopy from "@obsidion/wallet-features/paylink/ticketThreshold.copy"
import copy from "@obsidion/wallet-features/paylink/PaylinkVisitorScreen/PaylinkVisitorScreen.copy"
import { fmt, fmtNodes } from "../../../lib/fmt"
import { ClaimProgressModal, hasClaimReceipt } from "../ClaimProgressModal"
import { ClaimToL1Modal } from "../ClaimToL1Modal"
import { usePolledChainSeconds } from "@obsidion/wallet-features/flows/paylink/usePolledChainSeconds"
import { useClaimCountdown } from "@obsidion/wallet-features/flows/paylink/useClaimCountdown"
import { claimWaitSeconds } from "@obsidion/wallet-features/paylink/claimWindow"
import { cashOutLink } from "@obsidion/wallet-features/flows/paylink/paylinkExit"
import {
  useLinkExitDeps,
  useLinkWithdrawal,
} from "@obsidion/wallet-features/flows/paylink/usePaylinkDeps"
import type { LinkPageState } from "@obsidion/wallet-features/flows/paylink/linkPageTransition"
import {
  openVisitorFlow,
  type VisitorAnalytics,
} from "@obsidion/wallet-features/flows/paylink/visitorFlow"
import { VOUCHER_ANSWER_MS } from "@obsidion/wallet-features/paylink/linkVoucher"
import voucherCopy from "@obsidion/wallet-features/paylink/linkVoucher.copy"
import { visitorChoice } from "@obsidion/wallet-features/paylink/visitorChoice"
import claimWindowCopy from "@obsidion/wallet-features/paylink/claimWindow.copy"
import { senderLine } from "@obsidion/wallet-features/paylink/senderLine"
import type { PaymentLink } from "@obsidion/wallet-features/paylink/types"
import { useSession } from "../../../session/session"
import { useOpened, useScreenFlow } from "../../parts/useScreenFlow"
import styles from "./PaylinkVisitorScreen.module.css"
import { useContactDirectory } from "../../../session/contacts"

/**
 * `/link#…` for a visitor with no account. A link whose escrow holds a voucher offers two ways to
 * take the money — an account here, or a claim to an external Ethereum wallet the link itself pays
 * for — and asks which before either. Without a voucher the only way through is signup, so the page
 * opens on it, and the stashed fragment reopens as the claim prompt once that lands.
 *
 * Both choices stay visible while funding is checked; the external claim enables once the read
 * succeeds and the signer connects. A failed check offers retry instead of silently selecting signup.
 *
 * A cash-out is an ordinary operation with the page as its row: status and whether the page may
 * close, then its receipt, which the bell opens too.
 */
export function PaylinkVisitorScreen({
  link,
  linkPage,
  onRetryStatus,
}: {
  link: PaymentLink
  /**
   * The link page's state. The voucher read waits for its status reads: a fresh escrow's note is
   * readable only a few blocks late, and the voucher read would miss it the same way. Reads that
   * stopped without the note leave this tab's earlier read, which shows the link's amount and
   * window but not the token the cash-out prices its fee in.
   */
  linkPage: ReadonlyStore<LinkPageState>
  /** Reads the link's status again. */
  onRetryStatus: () => void
}) {
  const analytics = useAnalytics()
  const navigate = useNavigate()
  const { state: routeState } = useLocation()
  const session = useSession()
  const { config } = session.page
  const device = useStore(session.device)
  const { statusSettled, noteMissed } = useStore(linkPage)
  // A claim is offered only once the window is known to be open; the chain refuses one before.
  const chainNow = usePolledChainSeconds(session)
  const claimWait = claimWaitSeconds(link.claimableFrom, chainNow)
  const countdown = useClaimCountdown(session, claimWait, chainNow)
  // The status reads stopped without the note, so the cash-out waits on a re-read.
  const unreadable =
    statusSettled && link.status === "unclaimed" && (noteMissed || link.claimableFrom == null)
  const flow = useScreenFlow(
    {
      session,
      sentHere: receivesToAccount(routeState),
      analytics: {
        markTicket: () => analytics.landing.markTicket(session.page.now()),
        ticketStarted: () => {
          analytics.landing.markTicket(session.page.now())
          analytics.fireOnboardingEvent("onboarding_started", { entry: "ticket" })
        },
        chose: (choice, ticket) => analytics.fireEvent("paylink_visitor_chose", { choice, ticket }),
      } satisfies VisitorAnalytics,
    },
    (latest) => openVisitorFlow({ session, linkPage, link }, latest),
  )
  const { signup, ticketSignup, cashOut, voucher } = useStore(flow.state)
  const deps = useLinkExitDeps(session)
  const voucherRead = useStore(
    voucher ? session.linkVouchers(link.fragment, voucher.token, VOUCHER_ANSWER_MS) : UNREAD,
  )
  const withdrawal = useLinkWithdrawal(session, link)
  const [receiptOpen, setReceiptOpen] = useState(false)
  const [exit, setExit] = useState<"finalize" | SwapExitReason | null>(null)
  // The manual exits open on elapsed time, not on a record write, so the page re-reads the clock
  // once the burn is sent.
  const [openedAt] = useState(session.page.now)
  const burned = !!withdrawal?.l2TxHash
  const { wallClock } = useSession().page
  const now = useOptionalStore(burned ? wallClock : undefined, openedAt)
  // The release estimate the Savings moves share, read once the burn is sent.
  const timing = useStore(burned ? session.page.savingsMoveTiming() : UNREAD)
  // The network's ticket offer decides what "Receive to zk.money" means: the link paying for the
  // account (the three-step signup), or an ordinary signup with the link claimed on Home after. A
  // read that failed decides neither, so the choice retries it instead.
  const { offer: offered, failed: offerFailed, retry: retryOffer } = useGoldenTicketOffer(session)

  useOpened(() => analytics.reportLanding("paylink"))

  // A shared browser holds other visitors' cash-outs and other notifications: this page's bell
  // shows only this link's.
  const localId = withdrawal?.localId
  const operationId = withdrawal?.operationId
  const scope = useMemo(
    () => ({
      key: `${localId}:${operationId}`,
      entry: (entry: NotificationEntry) => {
        const target = entry.target as { type: string; bridgeKind?: string; sourceId?: string }
        const own =
          target.type === "bridge.txDetail" &&
          target.bridgeKind === "withdrawal" &&
          localId !== undefined &&
          target.sourceId === localId
        return own || (operationId !== undefined && operationIdOf(entry.id) === operationId)
      },
      operation: (id: string) => operationId !== undefined && id === operationId,
    }),
    [localId, operationId],
  )
  const openEntry: EntryOpener = () =>
    withdrawal && hasClaimReceipt(withdrawal) ? () => setReceiptOpen(true) : null
  const bell = <NotificationsBell openEntry={openEntry} place="page" scope={scope} />

  const decimals = tokenDecimalsForNetwork(config.network)
  const { offer, failed, known, canCashOut, tracking, eligibility } = visitorChoice({
    offered,
    spent: ticketKnownSpent(device, link.fragment),
    voucher: voucherRead,
    unclaimed: link.status === "unclaimed",
    amount: linkBaseUnits(link.amount, decimals),
    withdrawal,
    cashOut,
    resumable: ticketSignupResumable(session, link.fragment),
  })
  const error = failed ? voucherCopy.failed : undefined
  // A link with no voucher has one way through, the ordinary signup: the ticket signup's claim
  // batch is paid by the voucher, so a spent one cannot pay for the account.
  const voucherless = known && !canCashOut && !cashOut
  // The same manual exits a wallet's activity row offers once no relayer has moved the withdrawal.
  const canFinalize = !!withdrawal && canSelfFinalizeWithdrawal(withdrawal, now)
  const swapExit = withdrawal ? swapExitReasonFor(withdrawal, now) : null
  // A link this browser cashed out reads as claimed on chain. Saying so plainly is the difference
  // between "your money is on its way" and "someone else took it".
  // The ticket signup keeps this page as the backdrop of its modal steps whatever the reads say
  // once it has started: the wizard is never swapped under the visitor.
  const choosing = !tracking && (ticketSignup || (!signup && !voucherless))
  // Either signup mode is picked only once the voucher read has answered: the link pays for the
  // account, ticket or name price, only through it.
  const voucherUnread = !known
  // The status reads stopped without the note: their re-read is the retry.
  const amountFailed = eligibility === "unknown" && statusSettled
  const thresholdNote =
    offer && eligibility === "below_threshold"
      ? fmt(ticketCopy.below, { minimum: ticketThresholdLabel(offer.threshold, decimals) })
      : undefined
  const accountRetry = offerFailed
    ? retryOffer
    : voucherUnread && error
    ? flow.retryVoucher
    : amountFailed
    ? onRetryStatus
    : undefined
  const accountChecking =
    !accountRetry && (offer === undefined || voucherUnread || eligibility === "unknown")

  const closed = link.status === "unclaimed" ? undefined : claimWindowCopy.closed[link.status]
  const summary = (
    <VisitorSummary
      link={link}
      statusSettled={statusSettled}
      withdrawal={tracking ? withdrawal : undefined}
      noVoucher={known && !canCashOut}
    />
  )

  let page: ReactNode
  if (tracking && withdrawal) {
    page = (
      <InvitationChrome actions={bell} page={session.page}>
        <div className="ww-invite__content ww-invite__content--landing ww-invite__content--visitor">
          {summary}
          <p className="ww-invite-modal-foot">
            <TabLine operationId={withdrawal.operationId} place="page" />
            {releaseNote(
              withdrawal,
              withdrawalWait(withdrawal, now),
              timing.status === "ready"
                ? withdrawalReleaseEta(withdrawal, timing.value.releaseSeconds, now)
                : undefined,
            )}
          </p>
          {canFinalize && (
            <PrimaryGradientButton title={copy.finalize} onClick={() => setExit("finalize")} />
          )}
          {swapExit && (
            <PrimaryGradientButton
              title={swapExit === "stuck" ? copy.finalize : copy.recover}
              onClick={() => setExit(swapExit)}
            />
          )}
          {hasClaimReceipt(withdrawal) && (
            <TextLink onClick={() => setReceiptOpen(true)} inline>
              {copy.viewReceipt}
            </TextLink>
          )}
        </div>
      </InvitationChrome>
    )
  } else if (closed && !cashOut) {
    // A closed link has nothing to offer: the message is the whole page. A link this browser is
    // cashing out reads as claimed once the burn lands, so that sheet stays up until it resolves.
    page = (
      <InvitationChrome actions={bell} page={session.page}>
        <div className="ww-invite__content ww-invite__content--landing ww-invite__content--visitor">
          {summary}
        </div>
      </InvitationChrome>
    )
  } else if (choosing) {
    const checking = !known || (claimWait === undefined && !unreadable)
    const externalCaption = error
      ? copy.external.failed
      : checking
      ? copy.external.checking
      : unreadable
      ? copy.external.unreadable
      : countdown
      ? countdown
      : !deps
      ? copy.external.connecting
      : copy.external.ready
    const externalPending = !error && (checking || (!unreadable && !countdown && !deps))
    page = (
      <InvitationChrome actions={bell} page={session.page}>
        <div className="ww-invite__content ww-invite__content--landing ww-invite__content--visitor">
          {summary}
          <VisitorChoices
            privateFlag={offer !== undefined}
            account={{
              // Until the offer, voucher and amount are read the button promises nothing: a click
              // here would have to pick the paid signup for a visitor the link may be about to pay
              // for. A read that failed is not a confirmed absence, so the click retries it.
              disabled: signup || accountChecking || thresholdNote !== undefined,
              onClick: accountRetry ?? (() => flow.startSignup()),
              pending: accountChecking,
              note: accountRetry
                ? copy.account.retry
                : accountChecking
                ? copy.account.checking
                : thresholdNote
                ? thresholdNote
                : offer === null
                ? copy.account.signup
                : copy.account.ready,
            }}
            external={{
              disabled:
                !known || !canCashOut || signup || (!unreadable && (!deps || claimWait !== 0)),
              onClick: () => {
                if (unreadable) return onRetryStatus()
                flow.openCashOut()
              },
              pending: externalPending,
              note: externalCaption,
            }}
            error={error}
            onRetry={flow.retryVoucher}
            // The passkey prompt, not the key this browser last held: that may be this link's own signup.
            onLogIn={() => navigate("/enter?choose=1")}
          />
        </div>
        {signup && ticketSignup && (
          <PaylinkOnboardingScreen
            embedded
            ticketSignup
            // Back to the choice; the flow drops the uncommitted ticket intent.
            onExit={flow.exitSignup}
          />
        )}
        {cashOut && deps && (
          <ClaimToL1Modal
            link={link}
            ready={true}
            onClose={flow.closeCashOut}
            // No passkey in this flow: the modal closes as the proof starts, and the page carries
            // the withdrawal from there.
            onHandOff={flow.closeCashOut}
            linkRecovers
            onConfirm={(choice, onStage) =>
              cashOutLink(
                { ...deps, screener: choice.screener },
                link.fragment,
                choice.recipient,
                onStage,
                choice.receiveAsset,
                choice.quote,
                choice.bridge,
              )
            }
            onClaimInstead={thresholdNote ? undefined : () => flow.startSignup()}
          />
        )}
      </InvitationChrome>
    )
  } else {
    page = (
      <InvitationChrome actions={bell} page={session.page}>
        <PaylinkOnboardingScreen embedded inviteHeader={summary} />
      </InvitationChrome>
    )
  }

  return (
    <>
      {page}
      {exit === "finalize" && withdrawal && (
        <WithdrawalExitModal record={withdrawal} onClose={() => setExit(null)} />
      )}
      {exit && exit !== "finalize" && withdrawal && (
        <SwapExitModal
          record={withdrawal}
          reason={exit}
          linkFragment={link.fragment}
          pace={session.page.pace}
          onClose={() => setExit(null)}
        />
      )}
      {receiptOpen && withdrawal && (
        <ClaimProgressModal
          record={withdrawal}
          now={now}
          memo={link.memo}
          onClose={() => setReceiptOpen(false)}
        />
      )}
    </>
  )
}

/** What the link pays, or why it no longer can, or the cash-out this browser made with it. */
function VisitorSummary({
  link,
  statusSettled,
  withdrawal,
  noVoucher,
}: {
  link: PaymentLink
  statusSettled: boolean
  /** This browser's cash-out of the link, which the summary reports instead. */
  withdrawal?: WithdrawalRecord
  /** The voucher read found no way to cash the link out. */
  noVoucher: boolean
}) {
  const closed = link.status === "unclaimed" ? undefined : claimWindowCopy.closed[link.status]
  const { contacts } = useContactDirectory()
  return (
    <>
      <span className="ww-invite-modal-badge">
        <Icon name="link" size={32} color="#fff" />
      </span>
      <div className="ww-paylink-summary">
        <span className="ww-paylink-summary__label">
          {withdrawal
            ? copy.youWithdrew
            : closed
            ? closed.title
            : senderLine(link.senderTag, contacts)}
        </span>
        {/* A cash-out spends the escrow note the link's amount is read from; the record keeps it,
            gross of the fee the receipt itemizes. */}
        {withdrawal ? (
          <span className="ww-paylink-summary__amount">
            {usdFigure(withdrawalAmounts(withdrawal).grossDisplay)}
          </span>
        ) : link.amount ? (
          <span className="ww-paylink-summary__amount">${link.amount}</span>
        ) : (
          // The amount's line (40px/1.3), held while the note is read.
          !closed && !statusSettled && <BalanceSkeleton width={120} height={40} />
        )}
        {link.memo && <span className="ww-paylink-summary__note">{link.memo}</span>}
      </div>
      {(withdrawal || closed || noVoucher) && (
        <p className="ww-paylink-summary__caption">
          {withdrawal
            ? fmtNodes(copy.withdrawnTo, {
                status: withdrawalStatus(withdrawal).label,
                recipient: <DestinationLink record={withdrawal} />,
              })
            : closed
            ? closed.caption
            : copy.noVoucher}
        </p>
      )}
    </>
  )
}

function DestinationLink({ record }: { record: WithdrawalRecord }) {
  const { recipientUrl } = useL1Links()
  const destination = withdrawalDestination(record)
  return <AddressLink address={destination.recipient} url={recipientUrl(destination)} />
}

type VisitorOption = { disabled: boolean; onClick?: () => void; pending: boolean; note: string }

/** The two ways to receive the link's funds, and the way in for an existing account. */
function VisitorChoices({
  privateFlag,
  account,
  external,
  error,
  onRetry,
  onLogIn,
}: {
  privateFlag: boolean
  account: VisitorOption
  external: VisitorOption
  error?: string
  onRetry?: () => void
  onLogIn: () => void
}) {
  return (
    <>
      <p className="ww-paylink-summary__caption">{copy.choose}</p>
      <div className="ww-paymethods">
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-deposit__connect ww-paymethod ww-paymethod--best"
          disabled={account.disabled}
          onClick={account.onClick}
        >
          {privateFlag && (
            <span className={styles.flag}>
              <span>{copy.private}</span>
            </span>
          )}
          <span className="ww-deposit__connect-icon">
            <Icon name="lock-shield" size={24} color="#fff" />
          </span>
          <span className="ww-deposit__connect-text">
            <b>{copy.receiveToAccount}</b>
            <OptionNote pending={account.pending}>{account.note}</OptionNote>
          </span>
          <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
        </button>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-deposit__connect ww-paymethod"
          disabled={external.disabled}
          onClick={external.onClick}
        >
          <span className="ww-deposit__connect-icon">
            <Icon name="wallet" size={24} color="#fff" />
          </span>
          <span className="ww-deposit__connect-text">
            <b>{copy.claimToEthereum}</b>
            <OptionNote pending={external.pending}>{external.note}</OptionNote>
          </span>
          <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
        </button>
      </div>
      {error && (
        <>
          <p className="ww-invite-modal-error" role="alert">
            {error}
          </p>
          <PrimaryGradientButton title={copy.tryAgain} buttonStyle="secondary" onClick={onRetry} />
        </>
      )}
      <p className="ww-invite-modal-foot">
        {copy.haveAccount}{" "}
        <TextLink onClick={onLogIn} inline gradient>
          {copy.logIn}
        </TextLink>
      </p>
    </>
  )
}

/** An option's second line, which pulses like the app's loading shimmer while its answer is pending. */
function OptionNote({ pending, children }: { pending: boolean; children: ReactNode }) {
  return <span aria-busy={pending || undefined}>{children}</span>
}
