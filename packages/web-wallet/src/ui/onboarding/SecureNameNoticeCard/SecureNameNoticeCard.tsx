import { useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import {
  currentRegistration,
  depositDetailOffer,
  depositOwed,
  fundsIn,
  loadedRegistrations,
  memoryStore,
  peekClaimStash,
  registrationRecordForSipa,
  registrationRecoveryNeeded,
  reservedUntil,
  selectSipaDeposit,
  shownSipaPhase,
  type SipaProcessingState,
} from "@obsidion/front-core"
import { usePastUserCheck } from "@obsidion/wallet-features/flows/registration/usePastUserCheck"
import { formatDateLabel, formatTimeLabel } from "@obsidion/wallet-features/dateLabels"
import processingReasonCopy from "@obsidion/wallet-features/deposit/processingReason.copy"
import { DEPOSIT_PHASE_COPY } from "@obsidion/wallet-features/depositPhase"
import { useStore } from "@obsidion/front-core/react"
import {
  railStage,
  type RailStage,
} from "@obsidion/wallet-features/onboarding/SecureNameNoticeCard/railStage"
import { Card, Icon, PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import styles from "./SecureNameNoticeCard.module.css"
import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import paylinkCoins from "../../../assets/home/paylink-coins.webp"
import { DepositDetailModal } from "../../parts/DepositDetailModal/DepositDetailModal"
import { readsBridgeFills } from "@obsidion/wallet-features/flows/bridgeFillDetectors"
import rowCopy from "../../parts/ActivityRow.copy"
import { DepositExitModal } from "../../deposit/DepositExitModal/DepositExitModal"
import { usePolledChainSeconds } from "@obsidion/wallet-features/flows/paylink/usePolledChainSeconds"
import { useClaimCountdown } from "@obsidion/wallet-features/flows/paylink/useClaimCountdown"
import { claimWaitSeconds } from "@obsidion/wallet-features/paylink/claimWindow"
import { tabStash } from "../../../platform/storage/tabStash"
import {
  claimLinkId,
  claimRefused,
  linkOf,
  ticketClaimGate,
  ticketClaimView,
} from "@obsidion/wallet-features/flows/paylink/ticketClaim"
import { useActionVerdict } from "@obsidion/wallet-features/flows/useActionGate"
import {
  openTicketClaimReview,
  ticketActivation,
} from "@obsidion/wallet-features/flows/paylink/ticketContinuation"
import { useSipaProcessing } from "@obsidion/wallet-features/flows/deposit/useSipaProcessing"
import {
  useDepositAdmission,
  useDepositShown,
} from "@obsidion/wallet-features/flows/registration/useDepositAdmission"
import {
  useRegistrationEscalated,
  useRegistrationPublishStalled,
} from "@obsidion/wallet-features/flows/registration/useRegistrationEscalated"
import { useOpenRegistration } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import {
  signedWithoutSchedule,
  termsUnpriced,
} from "@obsidion/wallet-features/registration/registrationAsk"
import { useRegistrationTerms } from "@obsidion/wallet-features/flows/registration/useRegistrationTerms"
import { useRegistrationPricing } from "@obsidion/wallet-features/flows/registration/useRegistrationPricing"
import pausedCopy from "@obsidion/wallet-features/registration/registrationPaused.copy"
import { formatTokenAmount } from "../../deposit/DepositTermsRows/DepositTermsRows"
import { useRegistrationRefunded } from "@obsidion/wallet-features/flows/registration/useRegistrationRefunded"
import { useSession } from "../../../session/session"
import { fmt } from "../../../lib/fmt"
import copy from "@obsidion/wallet-features/onboarding/SecureNameNoticeCard/SecureNameNoticeCard.copy"

function holdBody(countdown: string | undefined): string {
  return countdown === undefined ? copy.hold.preparing : fmt(copy.hold.countdown, { countdown })
}

function railLabel({ deposit, shown }: RailStage): string | null {
  if (!deposit) return null
  return shown
    ? processingReasonCopy[shown.reason.kind].short
    : DEPOSIT_PHASE_COPY[shownSipaPhase(deposit)].live ?? null
}

const NO_STATES = memoryStore<ReadonlyMap<string, SipaProcessingState>>(new Map()).readonly

function LiveDepositDetail(props: { sipaAddress: string; tag: string; onClose: () => void }) {
  const session = useSession()
  const { sipaDeposits, registrations, page } = session
  const deposit = useStore(sipaDeposits.view, (set) => selectSipaDeposit(set, props.sipaAddress))
  const unread = useStore(registrations.view, (view) => view.failed)
  const { state: processing } = useSipaProcessing(session, props.sipaAddress)
  const now = useStore(page.wallClock)
  const [exit, setExit] = useState<NonNullable<ReturnType<typeof depositDetailOffer>>>()
  if (!deposit) return null
  if (exit) {
    return (
      <DepositExitModal
        record={deposit}
        reason={exit.reason}
        canSweep={exit.canSweep}
        sweepable={exit.sweepable}
        onClose={props.onClose}
      />
    )
  }
  const offer = unread
    ? undefined
    : depositDetailOffer(deposit, {
        processing,
        registration: registrationRecordForSipa(registrations, deposit.sipaAddress) ?? undefined,
        now,
      })
  return (
    <DepositDetailModal
      session={session}
      readsFills={readsBridgeFills(page.config)}
      record={deposit}
      registrationTag={props.tag}
      exit={
        offer
          ? {
              title: offer.action === "sweep" ? rowCopy.action.sweep : rowCopy.action.recover,
              sweep: offer.canSweep,
              onStart: () => setExit(offer),
            }
          : undefined
      }
      onClose={props.onClose}
    />
  )
}

function BannerLoader({ testId }: { testId?: string }) {
  return (
    <span className={styles.loader} data-testid={testId}>
      <Spinner size={20} color="#fff" />
    </span>
  )
}

export function SecureNameNoticeCard({ ask }: { ask: (note: string) => ReactNode }) {
  const navigate = useNavigate()
  const session = useSession()
  const { config } = session.page
  const escalated = useRegistrationEscalated(session)
  const { wallClock } = useSession().page
  const nowMs = useStore(wallClock)
  const open = useOpenRegistration(session)
  const record = open?.record ?? null
  const deposits = useStore(session.sipaDeposits.view)
  const observer = session.sipaProcessingObserver
  useStore(observer?.states ?? NO_STATES)
  const railAt = railStage(
    currentRegistration(loadedRegistrations(session.registrations)),
    deposits,
    (sipa) => observer?.stateFor(sipa),
    nowMs,
  )
  const rail = railLabel(railAt)
  const moment = railAt.openEnded ? "" : copy.moment
  const depositAdmitted = useDepositAdmission(session, record)
  const seen = useDepositShown(session, record)
  const refunded = useRegistrationRefunded(session, record)
  const publishStalled = useRegistrationPublishStalled(session, record)
  const stashed = peekClaimStash(tabStash)
  const stashedLink = stashed === null ? null : linkOf(session.page, stashed)
  const claims = useStore(session.claims.state)
  const claimRunning = stashed !== null && claims.running.has(stashed)
  const operations = useStore(session.operations.view, (view) => view.records)
  const chainNow = usePolledChainSeconds(session, stashedLink !== null)
  const opensAt = stashedLink?.claimableFrom ?? undefined
  const countdown = useClaimCountdown(session, claimWaitSeconds(opensAt, chainNow), chainNow)
  const claimOpen = useActionVerdict(session, "claim", session.page.demo.active()) === "open"
  const linkFunding = claims.funding
  const terms = useRegistrationTerms(session, record?.account, record?.tag)
  const { owner: pastUserOwner } = usePastUserCheck(session)
  const unsignedFallback = signedWithoutSchedule(terms)
  const { sweepFee, schedule: chainAmounts } = useRegistrationPricing(
    session,
    record !== null,
    unsignedFallback,
  )
  const [detailOpen, setDetailOpen] = useState(false)
  const burns = useStore(session.withdrawals.list)

  if (!open || !record || open.stage === undefined || !burns.hydrated) return null
  const { stage } = open
  const ticket = ticketActivation(session, record, terms, burns.records, nowMs)
  if (ticket) {
    const holdEnds = reservedUntil(terms, nowMs)
    const heldFor =
      holdEnds === undefined
        ? ""
        : fmt(copy.ticket.heldFor, { date: formatDateLabel(holdEnds, nowMs) })
    const auto =
      ticket.state === "ready"
        ? ticketClaimView(
            ticketClaimGate({
              activation: ticket.state,
              link: linkOf(session.page, ticket.stash.fragment),
              chainNow,
              open: claimOpen,
            }),
            claims,
            ticket.stash.fragment,
            claimRefused(operations, claimLinkId(ticket.stash.fragment)),
          )
        : undefined
    const claimingLink =
      (claimRunning && ticket.state === "submitted") ||
      auto?.kind === "claiming" ||
      auto?.kind === "hold"
    const held = auto?.kind === "hold" ? auto.hold : undefined
    const submitted = claimingLink || ticket.state === "submitted"
    const verify = ticket.state === "missing_link" && terms?.paylinkPastUser === true
    const tag = record.tag
    const title = held
      ? fmt(copy.ticket.title.held, { tag })
      : submitted
      ? fmt(copy.claiming, { tag })
      : ticket.state === "ready"
      ? copy.claimPayment
      : ticket.state === "blocked"
      ? fmt(copy.ticket.title.blocked, { tag })
      : ticket.state === "renew"
      ? copy.ticket.title.renew
      : verify
      ? copy.ticket.title.verify
      : copy.ticket.title.open
    const body = held
      ? holdBody(typeof held === "object" ? countdown : undefined)
      : claimingLink
      ? copy.ticket.body.claiming
      : ticket.state === "submitted"
      ? rail
        ? fmt(copy.ticket.body.rail, { rail })
        : fmt(copy.ticket.body.submitted, { tag })
      : ticket.state === "ready"
      ? fmt(copy.ticket.body.ready, { tag, heldFor })
      : ticket.state === "blocked"
      ? copy.ticket.body.blocked
      : ticket.state === "renew"
      ? fmt(copy.ticket.body.renew, { tag })
      : verify
      ? fmt(copy.ticket.body.verify, { tag, heldFor })
      : fmt(copy.ticket.body.open, { tag, heldFor })
    return (
      <button
        type="button"
        className="zkm-btn-reset ww-banner ww-banner--activate"
        data-testid="secure-name-notice"
        data-ticket-state={ticket.state}
        aria-label={fmt(copy.activateLabel, { tag })}
        onClick={() =>
          verify
            ? session.pastUser.recheck(pastUserOwner)
            : openTicketClaimReview(session) || navigate(`/claim/${record.tag}`)
        }
      >
        <span className={styles.lead}>
          {submitted && <BannerLoader />}
          <span className="ww-banner__text">
            <span className="ww-banner__title">{title}</span>
            <span className="ww-banner__body">{body}</span>
          </span>
        </span>
        <img src={paylinkCoins} alt="" />
        <span className="ww-banner__chevron">
          <Icon name="chevron-right" size={12} color="#fff" />
        </span>
      </button>
    )
  }
  const needsRefund = registrationRecoveryNeeded(
    record,
    terms,
    { depositAdmitted, refunded, seen },
    sweepFee || undefined,
  )
  if (needsRefund || (record.phase === "awaiting_deposit" && depositAdmitted)) {
    return (
      <button
        type="button"
        className="zkm-btn-reset ww-banner ww-banner--activate"
        data-testid="registration-pending-notice"
        aria-label={fmt(copy.recovery.label, { tag: record.tag })}
        onClick={() => navigate(`/claim/${record.tag}?recovery=1`)}
      >
        <span className={styles.lead}>
          {!needsRefund && <BannerLoader testId="deposit-detected" />}
          <span className="ww-banner__text">
            <span className="ww-banner__title">
              {needsRefund ? copy.recovery.title : fmt(copy.claiming, { tag: record.tag })}
            </span>
            <span className="ww-banner__body">
              {needsRefund
                ? refunded
                  ? copy.recovery.refunded
                  : copy.recovery.recover
                : fmt(copy.recovery.pending, { tag: record.tag })}
            </span>
          </span>
        </span>
        <img src={paylinkCoins} alt="" />
        <span className="ww-banner__chevron">
          <Icon name="chevron-right" size={8.5} color="#fff" />
        </span>
      </button>
    )
  }
  if (fundsIn(stage) || stage === "funding") {
    const stuck = escalated && (stage === "received" || stage === "sweeping")
    return (
      <>
        <button
          type="button"
          className="zkm-btn-reset ww-banner ww-banner--activate"
          data-testid="claiming-notice"
          aria-label={fmt(copy.claiming, { tag: record.tag })}
          onClick={() =>
            openTicketClaimReview(session) ||
            (selectSipaDeposit(deposits, record.sipaAddress)
              ? setDetailOpen(true)
              : navigate(`/claim/${record.tag}`))
          }
        >
          <span className={styles.lead}>
            <BannerLoader testId="deposit-detected" />
            <span className="ww-banner__text">
              <span className="ww-banner__title">{fmt(copy.claiming, { tag: record.tag })}</span>
              <span className="ww-banner__body">
                {stuck
                  ? copy.fundsIn.stuck
                  : fmt(copy.fundsIn.stage, {
                      stage:
                        rail ??
                        (stage === "funding" ? copy.fundsIn.funding : copy.fundsIn.received),
                      moment,
                    })}
              </span>
            </span>
          </span>
          <img src={paylinkCoins} alt="" />
          <span className="ww-banner__chevron">
            <Icon name="chevron-right" size={12} color="#fff" />
          </span>
        </button>
        {detailOpen && (
          <LiveDepositDetail
            sipaAddress={record.sipaAddress}
            tag={record.tag}
            onClose={() => setDetailOpen(false)}
          />
        )}
      </>
    )
  }
  if (depositOwed(stage) && linkFunding && linkFunding.fragment === stashed) {
    const checking = linkFunding.state === "checking"
    const amount =
      linkFunding.amount === undefined
        ? copy.linkFunding.amountUnknown
        : fmt(copy.linkFunding.amount, {
            amount: formatTokenAmount(
              linkFunding.amount,
              tokenDecimalsForNetwork(config.network),
              WALLET_TOKEN_SYMBOL,
            ),
          })
    return (
      <button
        type="button"
        className="zkm-btn-reset ww-banner ww-banner--activate"
        data-testid="secure-name-notice"
        data-link-funding={linkFunding.state}
        aria-label={
          checking
            ? copy.linkFunding.checkingLabel
            : fmt(copy.linkFunding.claimLabel, { tag: record.tag })
        }
        disabled={checking}
        onClick={() => session.claims.request(linkFunding.fragment)}
      >
        <span className={styles.lead}>
          {checking && <BannerLoader />}
          <span className="ww-banner__text">
            <span className="ww-banner__title">
              {checking ? copy.linkFunding.checkingTitle : copy.claimPayment}
            </span>
            <span className="ww-banner__body">
              {checking
                ? fmt(copy.linkFunding.checkingBody, { tag: record.tag })
                : fmt(copy.linkFunding.claimBody, { amount, tag: record.tag })}
            </span>
          </span>
        </span>
        <img src={paylinkCoins} alt="" />
        {!checking && (
          <span className="ww-banner__chevron">
            <Icon name="chevron-right" size={12} color="#fff" />
          </span>
        )}
      </button>
    )
  }
  if (!depositOwed(stage)) return null
  const feeWaived = !termsUnpriced(terms) && terms?.feeWaived === true
  const paused = unsignedFallback && chainAmounts === null
  const stalled = !paused && publishStalled
  const held = reservedUntil(terms, nowMs)
  const heldLine =
    held === undefined
      ? undefined
      : fmt(copy.deposit.held, { date: formatDateLabel(held, nowMs), time: formatTimeLabel(held) })
  if (!paused && !stalled)
    return ask([heldLine, feeWaived && copy.deposit.free].filter(Boolean).join(" "))

  return (
    <button
      type="button"
      className="zkm-btn-reset ww-banner ww-banner--activate"
      data-testid="secure-name-notice"
      aria-label={fmt(copy.activateLabel, { tag: record.tag })}
      onClick={() =>
        paused ? session.page.depositSheet.set(true) : navigate(`/claim/${record.tag}`)
      }
    >
      <span className="ww-banner__text">
        <span className="ww-banner__title">
          {paused ? pausedCopy.title : copy.deposit.title.unpublished}
        </span>
        <span className="ww-banner__body">
          {paused
            ? pausedCopy.notice
            : fmt(copy.deposit.unpublished, { held: heldLine ? `${heldLine} ` : "" })}
        </span>
      </span>
      <img src={paylinkCoins} alt="" />
      <span className="ww-banner__chevron">
        <Icon name="chevron-right" size={8.5} color="#fff" />
      </span>
    </button>
  )
}

export function RegisterNameCard() {
  const navigate = useNavigate()
  const session = useSession()
  const identity = useStore(session.identity).value
  const open = useOpenRegistration(session)
  if (!identity || identity.handle || open) return null
  return (
    <Card padding={16} style={{ marginBottom: 24 }}>
      <div
        data-testid="register-name-prompt"
        style={{ display: "flex", flexDirection: "column", gap: 10 }}
      >
        <span
          className="zkm-type-card-title"
          style={{ color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
        >
          {copy.registerName.title}
        </span>
        <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
          {copy.registerName.body}
        </span>
        <PrimaryGradientButton
          title={copy.registerName.action}
          onClick={() => navigate("/claim")}
        />
      </div>
    </Card>
  )
}
