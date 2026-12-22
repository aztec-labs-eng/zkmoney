import { HostedFrame, ModalSteps } from "../../parts/Modal"
import flowStyles from "../../parts/flow/flow.module.css"
import { useStepDir } from "../../parts/flow/useFlowSteps"
import type { ReactNode } from "react"
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom"
import type { Address } from "viem"
import {
  canManualRegistrationSweep,
  claimTerms,
  isRegistrationEscalated,
  isTicketSignupCreating,
  normalizeTag,
  peekTicketSignup,
  pendingRecordState,
  reservedUntil,
  selectPendingEntry,
  ticketSignupFunding,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { Network, WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { Icon, PrimaryGradientButton, TextLink } from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { EndpointsHold } from "../EndpointsHold/EndpointsHold"
import { useNextRoute } from "../../parts/hooks"
import {
  useDepositAdmission,
  useDepositShown,
} from "@obsidion/wallet-features/flows/registration/useDepositAdmission"
import {
  openCeremonyGate,
  openCreationProbe,
} from "@obsidion/wallet-features/flows/identity/ceremonyGate"
import { IosFloorNotice } from "../../identity/IosFloorNotice"
import { PasskeyRefusal, leadsWithPhone, refusalFor } from "../../identity/PasskeyRefusal"
import { GateStep, PhoneSteps } from "../../identity/PhoneSteps"
import { phoneLinkFor } from "../../identity/PhoneLink/phoneLinkFor"
import { liveInvite } from "@obsidion/wallet-features/flows/invite/inboundInvite"
import { currentDevicePosture, currentOpenInBrowserHref } from "@obsidion/passkey-web"
import { InAppBrowserNotice } from "../../identity/InAppBrowserNotice"
import { walletInAppUpFront } from "../../../platform/auth/inAppUpFront"
import { enteredIdentity } from "../../../session/account"
import { tabStash } from "../../../platform/storage/tabStash"
import { OperationHandOff } from "../../operations/OperationHandOff/OperationHandOff"
import {
  boundTicketSignup,
  ticketTagWaived,
} from "@obsidion/wallet-features/flows/paylink/ticketContinuation"
import { ticketHoldNotice } from "@obsidion/wallet-features/paylink/ticketHold"
import type { PaylinkKit } from "@obsidion/wallet-features/flows/paylink/usePaylinkDeps"
import { paylinkSignupQuote } from "@obsidion/wallet-features/paylink/paylinkSignupQuote"
import { useActiveWithdrawalFee } from "@obsidion/wallet-features/flows/withdraw/useActiveWithdrawalFee"
import { useRegistrationSpeed } from "@obsidion/wallet-features/flows/paylink/useRegistrationSpeed"
import { SpeedRow } from "../../withdraw/speedChoice"
import { ticketEligibility } from "@obsidion/wallet-features/paylink/ticketThreshold"
import ticketCopy from "@obsidion/wallet-features/paylink/ticketThreshold.copy"
import {
  isTicketLinkSpent,
  type SignupStage,
} from "@obsidion/wallet-features/flows/onboarding/tagClaim"
import { ActivationDraft } from "../ActivationHome/ActivationHome"
import { VerifyPastUserModal } from "../../registration/VerifyPastUserModal/VerifyPastUserModal"
import { claimChosenName } from "@obsidion/wallet-features/flows/onboarding/oxideOnboarding"
import { OwnTagSheet } from "../OwnTagSheet/OwnTagSheet"
import { useRegistrationStage } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { selectDepositEntry } from "@obsidion/wallet-features/flows/registration/owedRegistration"
import { InvitationChrome } from "../InvitationChrome"
import { CreateWalletStep } from "../steps/CreateWalletStep/CreateWalletStep"
import { LostRegistrationNoticeCard } from "../LostRegistrationNoticeCard/LostRegistrationNoticeCard"
import { ConnectPendingNotice } from "../../contacts/ConnectPendingNotice"
import { OnboardingCard, OnboardingSpinnerBody } from "../OnboardingCard"
import { onboardingErrors } from "@obsidion/wallet-features/flows/onboarding/onboardingErrorCopy"
import pausedCopy from "@obsidion/wallet-features/registration/registrationPaused.copy"
import { passkeysSupported, UNSUPPORTED_BROWSER_MESSAGE } from "@obsidion/passkey-web"
import { formatTokenAmount, swapAssetsLabel } from "../../deposit/DepositTermsRows/DepositTermsRows"
import {
  formatDepositDue,
  formatDepositSeen,
} from "@obsidion/wallet-features/registration/depositAmounts"
import { RegistrationSheet } from "../RegistrationSheet/RegistrationSheet"
import { useRegistrationRefunded } from "@obsidion/wallet-features/flows/registration/useRegistrationRefunded"
import { RegistrationRefundAction } from "../RegistrationRefundAction/RegistrationRefundAction"
import { ManualSweepAction } from "../RegistrationDepositDetailModal/RegistrationDepositDetailModal"
import { useSipaProcessing } from "@obsidion/wallet-features/flows/deposit/useSipaProcessing"
import { heldDepositLine } from "@obsidion/wallet-features/deposit/processingCopy"
import { InvitationStep, type InviteNotice } from "../steps/InvitationStep/InvitationStep"
import { ClaimTagModal } from "../steps/ClaimTagModal"
import { AccountReadyStep } from "../steps/SignupBackup/AccountReadyStep/AccountReadyStep"
import { BackupPickStep } from "../steps/SignupBackup/BackupPickStep/BackupPickStep"
import { PasskeyReadyStep } from "../steps/SignupBackup/PasskeyReadyStep/PasskeyReadyStep"
import { ChooseTagStep } from "../steps/ChooseTagStep/ChooseTagStep"
import { TicketPaymentCard, ticketClaimLabel } from "../steps/GoldenTicketHead"
import type { TicketVariant } from "../../parts/GoldenTicket/GoldenTicket"
import { PaylinkSignupRows } from "../steps/PaylinkSignupRows/PaylinkSignupRows"
import { WelcomeStep } from "../steps/WelcomeStep"
import { useDepositWatch } from "@obsidion/wallet-features/flows/sipa/useDepositWatch"
import { useRegistrationTerms } from "@obsidion/wallet-features/flows/registration/useRegistrationTerms"
import {
  quotedRegistrationKind,
  registrationQuote,
  scheduleForRecord,
  signedSchedule,
  signedWithoutSchedule,
  termsUnpriced,
} from "@obsidion/wallet-features/registration/registrationAsk"
import { pastUserPickFree } from "@obsidion/wallet-features/registration/pastUser"
import { askedTotal, askRules } from "../../../app/askRules"
import { useRegistrationPricing } from "@obsidion/wallet-features/flows/registration/useRegistrationPricing"
import { useSession } from "../../../session/session"
import { fmt } from "../../../lib/fmt"
import copy from "@obsidion/wallet-features/onboarding/OnboardingScreen/OnboardingScreen.copy"
import enterCopy from "@obsidion/wallet-features/onboarding/EnterAppScreen/EnterAppScreen.copy"
import styles from "./OnboardingScreen.module.css"
import {
  reopenChoiceFor,
  retryChoiceFor,
} from "@obsidion/wallet-features/flows/onboarding/createFailure"
import {
  openSignupFlow,
  type SignupInputs,
} from "@obsidion/wallet-features/flows/onboarding/signupFlow"
import type { BrowserPasskey } from "../../../platform/browserPlatform"
import type { InviteNote, Step } from "@obsidion/wallet-features/flows/onboarding/signupTransition"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { useDepositTokens } from "@obsidion/wallet-features/flows/sipa/useDepositTokens"
import type { WebWalletConfig } from "../../../config/env"
import errorWords from "@obsidion/wallet-features/errorCatalog.copy"
import { codeCopy } from "@obsidion/wallet-features/errorCatalog"
import { useAnalytics } from "../../../lib/analytics"

const PAYLINK_TICKET_REFUSED_MESSAGE = errorWords["registration.ticketRefused"]

function depositChainLabel(config: WebWalletConfig): string {
  return config.network === Network.SANDBOX ? "the sandbox L1" : config.l1Chain.name
}

const PENDING_URGENCY_MS = 5 * 60_000
const claimName = claimChosenName(askRules)
const STEP_DEPTH: Record<Step, number> = {
  invite: 0,
  terms: 1,
  tag: 2,
  create: 3,
  ready: 4,
  backup: 5,
  accountReady: 6,
  claim: 7,
  pending: 8,
}
function paylinkSignupLabel(stage: SignupStage | undefined, tag: string): string {
  switch (stage) {
    case "ticket_prove":
      return copy.paylinkStage.ticket
    case "reserve":
      return fmt(copy.paylinkStage.reserve, { tag })
    case "derive":
    case "broadcast":
      return fmt(copy.paylinkStage.setup, { tag })
    default:
      return copy.paylinkStage.checking
  }
}

function inviteNoticeOf(
  note: InviteNote | undefined,
  claimErrorMessage: (error: unknown) => string,
): InviteNotice | undefined {
  if (note?.kind === "unverified") {
    const { error } = note
    const message = error instanceof Error ? errorMessage(error) : undefined
    const detail = message ? fmt(copy.handleUnverifiedDetail, { message }) : ""
    return { kind: "error", message: fmt(copy.handleUnverified, { detail }) }
  }
  if (note?.kind === "refused") return { kind: "error", message: claimErrorMessage(note.error) }
  if (note?.kind === "drawFailed") return { kind: "error", message: copy.drawFailed }
  return note?.kind === "failed" ? { kind: "error", message: copy.claimFailed } : note
}

const NOTE_TEXT = {
  mismatch: codeCopy({ code: "passkey.claimMismatch" }),
  notOffered: copy.passkeyNotOffered,
  ticketPaused: copy.ticketPaused,
  ticketRefused: PAYLINK_TICKET_REFUSED_MESSAGE,
}

function TicketSheet(
  props: Omit<Parameters<typeof PhoneSteps>[0], "reach" | "creation" | "loading">,
) {
  const { auth, page } = useSession()
  const probed = useStore(
    useScreenFlow(undefined, () => openCreationProbe(page.platform.passkey, auth)).answers,
  )
  return (
    <PhoneSteps
      {...props}
      reach={probed?.reach ?? "unknown"}
      creation={probed?.creation}
      loading={!probed}
    />
  )
}

export interface OnboardingScreenProps {
  embedded?: boolean
  draftTag?: string
  ticketSignup?: boolean
  inviteHeader?: ReactNode
  onExit?: () => void
  paylinkKit?: PaylinkKit
}
export function OnboardingScreen({
  embedded = false,
  draftTag,
  ticketSignup = false,
  inviteHeader,
  onExit,
  paylinkKit,
}: OnboardingScreenProps) {
  const { handle: routeParam } = useParams()
  const rendered = useSession()
  const analytics = useAnalytics()
  const registrationTokens = useDepositTokens(rendered, "registration")
  const routeHandle = (routeParam === undefined ? null : normalizeTag(routeParam)) ?? undefined
  const { pathname, state: location } = useLocation()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const next = useNextRoute()
  const { config } = rendered.page
  const { pastUser, device } = rendered
  const ceremony = useScreenFlow(rendered, (latest) => openCeremonyGate(latest))
  const { gate, cancel: cancelGate, dismiss: dismissGate } = ceremony
  const gateState = useStore(ceremony.state)
  const inputs: SignupInputs<BrowserPasskey> = {
    navigate,
    gate: { gate, cancel: cancelGate, dismiss: dismissGate },
    ticketHeld: false,
    embedded,
    draftTag,
    ticketSignup,
    paylinkKit,
    routeHandle,
    pathname,
    params,
    next,
    boundGrantOwner: (location as { boundGrantOwner?: string } | null)?.boundGrantOwner,
  }
  const flow = useScreenFlow(inputs, (latest) =>
    openSignupFlow(
      {
        session: rendered,
        front: rendered.page.signupFront(rendered.page),
        mock: rendered.page.onboardingMock?.(),
      },
      latest,
    ),
  )
  const { fromPaylink, freshStart, mock, resuming } = flow
  const s = useStore(flow.state)
  const { step, handle } = s
  const busy = s.busy > 0
  const tagField = useStore(flow.tagField)
  const boundGrant = (tag: string) =>
    flow.enterGo(`/enter?handle=${encodeURIComponent(tag)}&bound=1`)
  const pastUserVerified = useStore(pastUser.state, (p) => p.verified)
  const verifying = useStore(pastUser.state, (p) => p.open)
  useStore(rendered.registrations.view)
  const identityView = useStore(rendered.identity)
  const { passkeyMap } = useStore(device)
  const record = flow.record()
  const { wallClock } = useSession().page
  const nowMs = useStore(wallClock)
  const { ticketAttempt } = s
  const resumingTicket = ticketAttempt !== null && !isTicketSignupCreating(ticketAttempt)
  const inAppMode = walletInAppUpFront(device.get(), config.rpId)
  const inAppHold = inAppMode !== undefined
  const { claimErrorMessage, enterErrorMessage, passkeyErrorMessage } = onboardingErrors(
    rendered.page.platform,
  )
  const inviteNotice = inviteNoticeOf(s.inviteNote, claimErrorMessage)
  const modalError =
    s.modalError &&
    (s.modalError.kind === "claim"
      ? claimErrorMessage(s.modalError.error, { tag: handle })
      : s.modalError.kind === "enter"
      ? enterErrorMessage(s.modalError.error)
      : passkeyErrorMessage(s.modalError.error))
  const inlineNotice =
    s.note &&
    (s.note.kind === "ticketHold"
      ? ticketHoldNotice(rendered.page.platform.errors, s.note.state, s.note.tag)
      : NOTE_TEXT[s.note.kind])
  const closeBusySheet = () => flow.closeBusySheet(gateState.kind !== "idle")

  const pendingTag = record?.tag ?? handle
  const alreadyEntered = enteredIdentity(identityView, passkeyMap, config.rpId) !== null
  const stage = useRegistrationStage(rendered, record)
  const entered = identityView.value !== null
  const toDeposit =
    useStore(rendered.owedRegistration, (owed) => selectDepositEntry(owed, record, entered)) &&
    !fromPaylink &&
    !s.entryFailed
  const depositsFailed = useStore(rendered.sipaDeposits.view, (view) => view.failed)
  const pendingHeld =
    !mock && record !== null && ((stage === undefined && !depositsFailed) || toDeposit)
  const heldLabel =
    toDeposit && !entered && !s.keys ? enterCopy.signingIn : copy.busyLabel.preparing
  const { shown: sweepHold } = useSipaProcessing(rendered, record?.sipaAddress)
  const sweepBlocker = sweepHold?.blocker
  const terms = useRegistrationTerms(rendered, record?.account, record?.tag)
  const recordState = pendingRecordState(record, stage, terms)
  const { openPending, custodyHeld, awaitingDeposit, linkBurnOut } = recordState
  const depositAdmitted = useDepositAdmission(rendered, record)
  const refunded = useRegistrationRefunded(rendered, record)
  const refundedFrom = record?.replaced?.refunded ? record.replaced.sipaAddress : undefined
  const broadcastSpent = record?.replaced?.broadcastSpent === true
  const ticketStash = fromPaylink ? peekTicketSignup(tabStash) : boundTicketSignup(tabStash, terms)
  const paylinkStashed = ticketStash !== null
  const ticketWaived = ticketStash !== null && ticketTagWaived(ticketStash, terms)
  const ticketVariant: TicketVariant = !ticketStash?.paid
    ? "golden"
    : ticketStash.pastUser && ticketWaived
    ? "welcomeBack"
    : "paid"
  const pendingUrgent =
    openPending &&
    record !== null &&
    (custodyHeld || (!record.broadcast && !paylinkStashed)) &&
    nowMs - record.startTime > PENDING_URGENCY_MS
  const readChain = (step === "terms" || step === "pending") && !mock
  const readChainSchedule = readChain && signedWithoutSchedule(terms)
  const pricing = useRegistrationPricing(rendered, readChain || paylinkStashed, readChainSchedule)
  const relayerFee = mock ? mock.fee : pricing.sweepFee
  const checkStatus = () => {
    pricing.retry()
    void flow.checkPendingStatus()
  }
  const expectedEarned = flow.expectedEarned()
  const signedTerms = s.freshClaim?.terms ?? terms
  const signedWaiver =
    s.freshClaim?.terms !== undefined
      ? s.freshClaim.terms.reduced === true
      : terms?.fee !== undefined
      ? terms.feeWaived === true
      : undefined
  const feeWaived = !termsUnpriced(signedTerms) && (signedWaiver ?? expectedEarned)
  const claimDeadline = s.freshClaim
    ? claimTerms(s.freshClaim).deadline
    : terms?.deadline || undefined
  const chainAmounts = pricing.schedule
  const quoteLive = terms?.deadline === undefined || terms.deadline * 1000 > nowMs
  const claimQuote = s.freshClaim?.terms && signedSchedule(s.freshClaim.terms)
  const committedFee = record?.fee !== undefined ? BigInt(record.fee) : undefined
  const amounts = mock
    ? { min: mock.min, fee: mock.fee }
    : claimQuote ??
      scheduleForRecord(
        quoteLive ? terms : undefined,
        readChainSchedule ? chainAmounts ?? undefined : undefined,
        committedFee,
      )
  const scheduleUnavailable =
    !mock && amounts === undefined && !(readChainSchedule && chainAmounts === undefined)
  const registrationsPaused = readChainSchedule && chainAmounts === null
  const ticketSchedule = ticketStash
    ? amounts ?? {
        fee: BigInt(ticketStash.schedule.fee),
        min: BigInt(ticketStash.schedule.minDeposit),
      }
    : undefined
  const ticketWithdrawalFee = useActiveWithdrawalFee(rendered, !mock && ticketStash !== null)
  const ticketSpeed = useRegistrationSpeed(rendered, {
    active: !mock && ticketStash !== null,
    noteAmount: ticketStash?.amount !== undefined ? BigInt(ticketStash.amount) : undefined,
    schedule: ticketSchedule,
    withdrawalFee: ticketWithdrawalFee,
    initialSpeed: ticketStash?.speed ?? terms?.speed,
  })
  inputs.ticketSpeed = ticketSpeed
  const ticketBeforePasskey =
    fromPaylink && (step === "tag" || step === "terms" || step === "create")
  const ticketProverTip = mock
    ? 0n
    : ticketSpeed.proverTip ?? (ticketBeforePasskey ? 0n : undefined)
  const ticketFee = mock ? 0n : ticketWithdrawalFee
  const ticketFigures =
    ticketStash && ticketSchedule && ticketProverTip !== undefined && ticketFee !== undefined
      ? {
          ...(ticketStash.amount !== undefined ? { paylink: BigInt(ticketStash.amount) } : {}),
          schedule: ticketSchedule,
          sweepFee: relayerFee,
          proverTip: ticketProverTip,
          withdrawalFee: ticketFee,
          ticket: ticketWaived,
        }
      : undefined
  const paylinkQuote =
    ticketFigures &&
    paylinkSignupQuote({ ...ticketFigures, funding: ticketSignupFunding(ticketFigures) })
  const chainLabel = depositChainLabel(config)
  const earnedAskLabel = formatDepositDue(
    askedTotal("earned_tag"),
    tokenDecimalsForNetwork(config.network),
  )
  const watchedDeposit = useDepositWatch(
    rendered,
    openPending && !mock && record && canManualRegistrationSweep(record)
      ? (record.sipaAddress as Address)
      : null,
  )
  const depositSeen = mock ? mock.received ?? 0n : watchedDeposit.balance
  const shown = useDepositShown(rendered, record)
  const {
    ticketBlocked,
    depositSeenAny,
    needsRefund,
    quoteExpired,
    quoteMismatch,
    replaceUnfunded,
    paylinkPending,
  } = selectPendingEntry({
    record,
    terms,
    stage,
    paylinkStashed,
    depositAdmitted,
    refunded,
    depositSeen,
    shown,
    sweepFee: relayerFee,
    expectedEarned,
    feeWaived,
    signedQuote: claimQuote ?? signedSchedule(terms),
    claimDeadline,
    registrationsPaused,
    earnedAsk: askedTotal("earned_tag"),
    nowMs,
  })
  const quotedKind = quotedRegistrationKind(askRules, feeWaived, amounts)
  const pendingQuote = registrationQuote(askRules, amounts, quotedKind)
  const depositReceived =
    depositSeenAny && pendingQuote.floor !== undefined && depositSeen >= pendingQuote.floor
  const paylinkClaiming = busy && (s.busyStage === "passkey" || s.busyStage === "claiming")
  const pendingTitle = (() => {
    if (needsRefund) return fmt(copy.pendingTitle.recover, { tag: pendingTag })
    if (depositAdmitted) return fmt(copy.pendingTitle.received, { tag: pendingTag })
    if (custodyHeld || depositReceived) return fmt(copy.pendingTitle.received, { tag: pendingTag })
    if (quoteExpired) return fmt(copy.pendingTitle.refresh, { tag: pendingTag })
    if (awaitingDeposit) {
      return paylinkStashed || feeWaived ? copy.activate : copy.instantAccess
    }
    return fmt(copy.pendingTitle.claiming, { tag: pendingTag })
  })()
  const pendingBody = (() => {
    const tag = { tag: pendingTag }
    if (needsRefund) {
      return refunded
        ? copy.pendingBody.refunded
        : depositAdmitted
        ? copy.pendingBody.refundAdmitted
        : copy.pendingBody.refund
    }
    if (depositAdmitted) return copy.pendingBody.admitted
    if (pendingUrgent) return fmt(copy.pendingBody.urgent, tag)
    if (custodyHeld || depositReceived) return copy.pendingBody.received
    if (replaceUnfunded) return copy.pendingBody.replaceUnfunded
    if (quoteMismatch) return copy.pendingBody.quoteMismatch
    if (quoteExpired) return fmt(copy.pendingBody.expired, tag)
    if (linkBurnOut && !paylinkStashed) return fmt(copy.pendingBody.sweeping, tag)
    if (awaitingDeposit && paylinkStashed) return fmt(copy.pendingBody.paylink, tag)
    if (awaitingDeposit) return fmt(copy.pendingBody.awaiting, tag)
    return copy.pendingBody.confirming
  })()
  const retryWarranted =
    openPending &&
    record !== null &&
    !quoteExpired &&
    !needsRefund &&
    !replaceUnfunded &&
    !broadcastSpent &&
    ((!record.broadcast && !paylinkStashed) ||
      isRegistrationEscalated(record, nowMs) ||
      pendingUrgent)
  const checkNote = (() => {
    if (record === null) return undefined
    const minutes =
      s.checkedAt === undefined ? undefined : Math.floor((nowMs - s.checkedAt) / 60_000)
    return (
      <>
        {!busy &&
          minutes !== undefined &&
          fmt(copy.checked, {
            when: minutes < 1 ? copy.justNow : fmt(copy.minutesAgo, { minutes }),
          })}
        <TextLink ariaLabel={copy.checkAgain} onClick={checkStatus} disabled={busy} inline>
          {busy ? copy.checking : copy.checkAgain}
        </TextLink>
        {retryWarranted && !s.pendingRefusal && (
          <TextLink inline onClick={flow.retryClaim} disabled={busy}>
            {busy && s.busyStage ? copy.busy[s.busyStage] : copy.retry}
          </TextLink>
        )}
      </>
    )
  })()
  const gateDismissible = expectedEarned || feeWaived
  const termsFree = expectedEarned
  const termsBusy = step === "create" && s.modalBusy
  const termsDismissible = !termsBusy && (step === "terms" || gateDismissible)
  const termsKind = quotedKind
  const termsQuote = registrationQuote(askRules, amounts, termsKind)
  const termsTotalLabel = formatDepositDue(
    termsQuote.total,
    tokenDecimalsForNetwork(config.network),
  )
  const { modalRefusal } = s
  const refusalRow = modalRefusal && refusalFor(modalRefusal)
  const inAppRefusal = !!refusalRow?.openInBrowser
  const sheetRetries = inAppRefusal && !draftTag
  const inAppDeadEnd = inAppRefusal && !refusalRow?.retry
  const ctaStyle =
    (inAppRefusal && currentOpenInBrowserHref(window.location.href)) ||
    (step === "create" && modalRefusal && leadsWithPhone(modalRefusal))
      ? "secondary"
      : "gradient"
  const inAppWait = inAppHold && s.modalBusy
  const inAppCard = inAppHold && !s.modalBusy && !(step === "create" && modalRefusal)
  const refusalKeepsActions = !!refusalRow?.retry && (sheetRetries || fromPaylink)
  const refusalToPicker = step === "create" && !!modalRefusal && !inAppRefusal && !fromPaylink
  const refusalOverSheet =
    step === "create" && !!modalRefusal && fromPaylink && !inAppRefusal && refusalKeepsActions
  const chooseAgain = () =>
    flow.backFromRefusal(modalRefusal ? reopenChoiceFor(modalRefusal) : undefined)

  const termsNotices = (
    <>
      {inAppMode && inAppCard && (
        <InAppBrowserNotice
          mode={inAppMode}
          reportContext="onboarding"
          testId="create-in-app-notice"
          exits={
            termsDismissible && (
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable ww-invite-pill"
                data-testid="create-in-app-back"
                onClick={flow.closeToInvite}
              >
                {copy.back}
              </button>
            )
          }
        />
      )}
      {step === "terms" && registrationsPaused && (
        <p className={styles.feedback} data-testid="registrations-paused">
          {pausedCopy.notice}
        </p>
      )}
      {fromPaylink &&
        isTicketSignupCreating(ticketAttempt) &&
        !termsBusy &&
        !inAppDeadEnd &&
        !inAppCard && (
          <p className="ww-invite-modal-error" role="alert">
            {copy.unsavedSignup}
          </p>
        )}
      {step === "create" && <IosFloorNotice />}
      {refusalToPicker && (
        <PasskeyRefusal
          error={modalRefusal}
          primary={{
            title: copy.chooseAnother,
            onClick: chooseAgain,
            testId: "create-choose-again",
          }}
          reportContext="onboarding"
          testId="create-refused"
        />
      )}
      {refusalOverSheet && (
        <PasskeyRefusal error={modalRefusal} reportContext="onboarding" testId="create-refused" />
      )}
      {step === "create" && modalRefusal && !refusalToPicker && !refusalOverSheet && (
        <PasskeyRefusal
          error={modalRefusal}
          onRetry={sheetRetries ? undefined : () => flow.backToSheet(retryChoiceFor(modalRefusal))}
          onPhone={() => flow.backToSheet("phone")}
          busy={s.modalBusy}
          reportContext="onboarding"
          testId="create-refused"
          retryTestId="create-retry"
          exits={
            draftTag ? (
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable ww-invite-pill"
                data-testid="create-back"
                onClick={flow.closeToInvite}
              >
                {copy.back}
              </button>
            ) : (
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable ww-invite-pill"
                data-testid="create-start-over"
                onClick={flow.logOut}
              >
                {copy.startOver}
              </button>
            )
          }
        />
      )}
      {step === "create" && modalError && (
        <p className="ww-invite-modal-error" role="alert">
          {modalError}
        </p>
      )}
      {!passkeysSupported() && (
        <p className="ww-invite-modal-error" role="alert">
          <Icon name="alert-triangle" size={14} color="var(--accent-pink)" />{" "}
          {UNSUPPORTED_BROWSER_MESSAGE}
        </p>
      )}
    </>
  )
  const gateHeld = termsBusy && gateState.kind === "awaiting-action"
  const ticketSheet =
    fromPaylink &&
    !!ticketStash &&
    !resumingTicket &&
    !isTicketSignupCreating(ticketAttempt) &&
    currentDevicePosture() === "laptop"
  const ticketUnpriced =
    fromPaylink &&
    !!ticketStash &&
    (paylinkQuote === undefined || paylinkQuote.tagWaived === undefined)
  const linkShort = fromPaylink && !!ticketStash && paylinkQuote?.covers === false
  const ticketUncovered = linkShort && !ticketStash?.paid
  const ticketFeeUnread = fromPaylink && !!ticketStash && relayerFee === undefined
  const ticketThreshold =
    fromPaylink && ticketStash && !resumingTicket
      ? ticketStash.paid
        ? undefined
        : ticketEligibility(ticketStash.amount, ticketStash.threshold)
      : undefined
  const ticketHeld =
    ticketUnpriced ||
    ticketUncovered ||
    (ticketThreshold !== undefined && ticketThreshold !== "eligible")
  inputs.ticketHeld = ticketHeld
  const ticketAmount = ticketStash?.amount === undefined ? undefined : BigInt(ticketStash.amount)
  const ticketRows =
    fromPaylink && ticketStash ? (
      <>
        <PaylinkSignupRows
          quote={paylinkQuote}
          tokenSymbol={WALLET_TOKEN_SYMBOL}
          tokenDecimals={tokenDecimalsForNetwork(config.network)}
          speed={
            mock ? undefined : (
              <SpeedRow choice={ticketSpeed.choice} outcome={ticketSpeed.outcome} />
            )
          }
        />
        {ticketThreshold === "below_threshold" && ticketStash.threshold && (
          <p className="ww-invite-modal-error" role="alert">
            {fmt(ticketCopy.below, {
              minimum: formatTokenAmount(
                BigInt(ticketStash.threshold),
                tokenDecimalsForNetwork(config.network),
                WALLET_TOKEN_SYMBOL,
              ),
            })}
          </p>
        )}
        {ticketThreshold === "unknown" && (
          <p className="ww-invite-modal-error" role="alert">
            {copy.ticket.amountUnread}
          </p>
        )}
        {ticketUncovered && (
          <p className="ww-invite-modal-error" role="alert">
            {copy.ticket.uncovered}
          </p>
        )}
        {linkShort && !ticketUncovered && (
          <p className="ww-reg-sheet__note">{copy.ticket.nameUncovered}</p>
        )}
        {ticketFeeUnread && !pricing.failed && (
          <p className="ww-invite__checking">{copy.ticket.feeChecking}</p>
        )}
        {ticketFeeUnread && pricing.failed && (
          <p className="ww-invite-modal-error" role="alert">
            {copy.ticket.feeUnread}{" "}
            <TextLink onClick={pricing.retry} inline>
              {copy.ticket.tryAgain}
            </TextLink>
          </p>
        )}
      </>
    ) : undefined
  const ticketSplit = ticketRows && (
    <>
      {ticketAmount !== undefined && (
        <TicketPaymentCard
          amount={ticketAmount}
          tokenDecimals={tokenDecimalsForNetwork(config.network)}
          tokenSymbol={WALLET_TOKEN_SYMBOL}
          senderTag={ticketStash?.senderTag}
          variant={ticketVariant}
        />
      )}
      {ticketRows}
    </>
  )
  const busyLabel =
    s.busyPhase === "claim"
      ? fromPaylink
        ? paylinkSignupLabel(s.signupStage, handle)
        : copy.busyLabel.preparing
      : resumingTicket
      ? copy.busyLabel.confirming
      : gateState.kind === "probing"
      ? copy.busyLabel.probing
      : copy.busyLabel.creating
  const draftBusy = !!draftTag && termsBusy && gateState.kind !== "awaiting-action"
  const runningWarning =
    s.busyPhase === "passkey" && gateState.kind === "idle" && !resumingTicket
      ? s.creationWarning
      : undefined
  const mockSheet = step === "create" ? mock?.sheet : undefined
  const phoneLink = phoneLinkFor({
    tab: tabStash,
    landing: analytics.landing,
    invite: liveInvite(s.invite, nowMs),
    grant: rendered.signup.pageGrantToken(new URL(window.location.href)) !== undefined,
  })
  const termsActions =
    mockSheet?.reach && mockSheet.creation ? (
      <PhoneSteps
        reach={mockSheet.reach}
        creation={mockSheet.creation}
        reopened={mockSheet.reopened}
        tag={handle}
        onChoose={flow.chooseOnSheet}
      />
    ) : mockSheet ? (
      <TicketSheet reopened={mockSheet.reopened} tag={handle} onChoose={flow.chooseOnSheet} />
    ) : termsBusy && gateState.kind === "awaiting-action" ? (
      <GateStep
        state={gateState}
        details={ticketSplit}
        tag={handle}
        onPick={flow.warn}
        phoneLink={phoneLink}
      />
    ) : draftBusy ? (
      <PhoneSteps
        reach="unknown"
        busy={busyLabel}
        warning={runningWarning}
        tag={handle}
        {...(s.busyPhase === "claim" && { title: copy.createAccount })}
        onChoose={() => {}}
      />
    ) : termsBusy || inAppWait ? (
      <OnboardingSpinnerBody label={busyLabel} warning={runningWarning} />
    ) : (refusalRow && !refusalKeepsActions) || inAppCard ? null : ticketSheet ? (
      <TicketSheet
        details={ticketSplit}
        tag={handle}
        phoneLink={phoneLink}
        disabled={!passkeysSupported() || ticketHeld}
        onChoose={flow.chooseOnSheet}
      />
    ) : (
      <div className={fromPaylink ? "ww-deposit-actions ww-sheet__actions" : "ww-deposit-actions"}>
        <PrimaryGradientButton
          title={
            fromPaylink
              ? isTicketSignupCreating(ticketAttempt)
                ? copy.cta.anotherPasskey
                : resumingTicket
                ? copy.cta.continuePasskey
                : ticketClaimLabel(
                    handle,
                    ticketAmount,
                    tokenDecimalsForNetwork(config.network),
                    WALLET_TOKEN_SYMBOL,
                  ) ?? copy.cta.createAccount
              : fmt(copy.cta.deposit, { total: termsTotalLabel })
          }
          buttonStyle={ctaStyle}
          isDisabled={!passkeysSupported() || ticketHeld}
          onClick={flow.continueSignup}
        />
        {termsFree && !fromPaylink && (
          <TextLink
            onClick={() => flow.leaveTerms(false)}
            disabled={!passkeysSupported()}
            size={13}
          >
            {copy.later}
          </TextLink>
        )}
      </div>
    )

  const sheetClose =
    fromPaylink || (step !== "terms" && step !== "create")
      ? undefined
      : termsDismissible
      ? flow.closeToInvite
      : termsBusy
      ? closeBusySheet
      : undefined
  const backupClose = fromPaylink || s.backupBusy ? undefined : flow.closeToInvite
  const signupContinueLabel = fromPaylink ? copy.claimPayment : copy.activate
  const activating = step === "create" && s.modalBusy && s.busyPhase === "claim"
  const stepDir = useStepDir(step, STEP_DEPTH[activating ? "claim" : step])
  const modals = step !== "invite" && (
    <HostedFrame
      label={copy.sheetLabel}
      className={flowStyles.stepped}
      dir={stepDir}
      onClose={sheetClose}
    >
      {(step === "terms" || step === "create") &&
        (fromPaylink ? (
          <WelcomeStep
            tag={handle}
            resuming={resumingTicket}
            gated={gateHeld || (ticketSheet && !termsBusy) || inAppCard}
            busy={termsBusy && !gateHeld}
            split={ticketSplit}
            onClose={termsDismissible ? flow.closeToInvite : undefined}
            notices={termsNotices}
            actions={termsActions}
          />
        ) : (
          <RegistrationSheet
            tag={handle}
            now={nowMs}
            title={
              (termsBusy && gateState.kind === "awaiting-action") || draftBusy || mockSheet
                ? undefined
                : draftTag
                ? copy.draftTitle
                : termsFree
                ? copy.activate
                : copy.instantAccess
            }
            onClose={termsDismissible ? flow.closeToInvite : termsBusy ? closeBusySheet : undefined}
            onBack={
              refusalToPicker
                ? chooseAgain
                : draftTag && termsDismissible
                ? flow.backFromTerms
                : undefined
            }
            payment={
              step === "create" || registrationsPaused || inAppCard
                ? undefined
                : {
                    chainLabel,
                    total: termsQuote.total,
                    fee: termsQuote.fee,
                    sweepFee: relayerFee,
                    scheduleUnavailable,
                    kind: termsKind,
                    tokenSymbol: mock?.tokenSymbol ?? WALLET_TOKEN_SYMBOL,
                    swapAssets: swapAssetsLabel(registrationTokens),
                    tokenDecimals: tokenDecimalsForNetwork(config.network),
                  }
            }
            notices={termsNotices}
            actions={termsActions}
          />
        ))}
      {step === "tag" && (
        <ChooseTagStep
          ticket={{
            amount: ticketAmount,
            tokenDecimals: tokenDecimalsForNetwork(config.network),
            tokenSymbol: WALLET_TOKEN_SYMBOL,
            senderTag: ticketStash?.senderTag,
            variant: ticketVariant,
          }}
          tagField={tagField}
          onType={flow.typeTag}
          busy={s.inviteBusy}
          notice={inviteNotice}
          resuming={resuming || flow.leftoverTag !== undefined}
          boundGrantOwner={flow.boundGrantOwner()}
          onBoundGrant={boundGrant}
          split={ticketRows}
          held={ticketHeld}
          onClaim={(h) => void flow.unlockAccess(h)}
          onLogIn={flow.logIn}
          onCancel={flow.cancelUnlock}
          onClose={() => onExit?.()}
        />
      )}
      {step === "ready" && s.rootPasskey && (
        <PasskeyReadyStep
          passkey={s.rootPasskey}
          busy={s.modalBusy}
          continueLabel={signupContinueLabel}
          onAdd={flow.pickBackup}
          {...(flow.restarted && {
            onUseExisting: flow.useExistingBackup,
            existingBusy: s.backupBusy === true,
            error:
              (s.backupRefusal &&
                ("code" in s.backupRefusal ? codeCopy(s.backupRefusal) : s.backupRefusal.words)) ??
              modalError,
          })}
          onContinue={flow.readyContinue}
          onBack={s.keys ? undefined : flow.backFromReady}
          onClose={backupClose}
        />
      )}
      {step === "backup" && s.rootPasskey && (
        <BackupPickStep
          root={s.rootPasskey}
          tag={handle}
          refused={s.backupRefused}
          refusal={s.backupRefusal}
          error={modalError}
          busy={s.backupBusy === true}
          onAdd={flow.addBackup}
          onBack={flow.backFromBackup}
          onChooseAgain={flow.backFromBackupRefusal}
          onClose={backupClose}
        />
      )}
      {step === "accountReady" && s.rootPasskey && s.backupPasskey && (
        <AccountReadyStep
          root={s.rootPasskey}
          backup={s.backupPasskey}
          busy={s.modalBusy}
          continueLabel={signupContinueLabel}
          onContinue={flow.readyContinue}
          onClose={backupClose}
        />
      )}
      {step === "claim" && (
        <ClaimTagModal
          handle={handle}
          busy={s.modalBusy}
          error={modalError}
          onClaim={() => void flow.claimTagStep()}
          onCancel={() => flow.cancelModalOp(gateState.kind !== "idle")}
          onClose={flow.closeToInvite}
          {...(onExit &&
            s.modalError?.kind === "claim" &&
            isTicketLinkSpent(s.modalError.error) && {
              instead: { title: copy.viewPaylink, onClick: onExit },
            })}
        />
      )}
      {step === "pending" && pendingHeld && (
        <OnboardingCard>
          <OnboardingSpinnerBody label={heldLabel} />
        </OnboardingCard>
      )}
      {step === "pending" && !pendingHeld && (
        <RegistrationSheet
          tag={pendingTag}
          now={nowMs}
          title={pendingTitle}
          reservedUntil={reservedUntil(s.freshClaim ? claimTerms(s.freshClaim) : terms, nowMs)}
          note={pendingBody}
          onClose={
            depositAdmitted || refundedFrom || alreadyEntered
              ? flow.intoWallet
              : gateDismissible || paylinkStashed
              ? flow.closeToInvite
              : undefined
          }
          settlement={
            paylinkPending && !ticketBlocked
              ? {
                  quote: paylinkQuote,
                  tokenSymbol: WALLET_TOKEN_SYMBOL,
                  tokenDecimals: tokenDecimalsForNetwork(config.network),
                  speed: mock ? undefined : (
                    <SpeedRow choice={ticketSpeed.choice} outcome={ticketSpeed.outcome} />
                  ),
                }
              : undefined
          }
          notices={
            <>
              {gateState.kind === "awaiting-action" && (
                <GateStep state={gateState} onPick={flow.warn} onCancel={flow.cancelPendingGate} />
              )}
              {(quoteMismatch || replaceUnfunded || depositAdmitted || needsRefund) && record && (
                <section aria-label={copy.existing.label}>
                  {depositSeenAny && (
                    <p>
                      {copy.existing.detected}{" "}
                      {formatDepositSeen(depositSeen, tokenDecimalsForNetwork(config.network))}
                    </p>
                  )}
                  {custodyHeld && <p>{heldDepositLine(sweepHold) ?? copy.existing.processing}</p>}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 8 }}>
                    {checkNote}
                  </div>
                </section>
              )}
              {(needsRefund || replaceUnfunded) && record && (
                <RegistrationRefundAction
                  record={record}
                  unfunded={!needsRefund}
                  holdsFunds={depositSeen > 0n}
                  onRestart={needsRefund ? flow.restartAfterRefund : flow.replaceAtEarnedPrice}
                />
              )}
              {broadcastSpent && record && canManualRegistrationSweep(record) && (
                <section aria-label={copy.earned.label}>
                  <p>
                    {(custodyHeld || depositReceived || depositAdmitted) && sweepBlocker
                      ? sweepBlocker.kind === "capacity"
                        ? copy.earned.capacity
                        : copy.earned.tooLarge
                      : custodyHeld || depositReceived || depositAdmitted
                      ? copy.earned.sweep
                      : fmt(copy.earned.fund, {
                          refunded: refundedFrom ? copy.earned.refundedPrefix : "",
                          ask: earnedAskLabel,
                        })}{" "}
                    {copy.earned.gas}
                  </p>
                  <ManualSweepAction record={record} attempt={flow.sweepAttempt} />
                </section>
              )}
              {paylinkPending && !ticketBlocked && <p className={styles.feedback}>{checkNote}</p>}
              {record &&
                !quoteMismatch &&
                !replaceUnfunded &&
                !depositAdmitted &&
                !needsRefund &&
                !(paylinkPending && !ticketBlocked) && (
                  <p className={styles.feedback}>{checkNote}</p>
                )}
              {s.pendingRefusal && (
                <PasskeyRefusal
                  error={s.pendingRefusal}
                  onRetry={() => void flow.retryClaim()}
                  busy={busy}
                  testId="pending-refused"
                  retryTestId="pending-retry"
                  exits={
                    <button
                      type="button"
                      className="zkm-btn-reset zkm-pressable ww-invite-pill"
                      data-testid="pending-log-out"
                      onClick={flow.logOut}
                      disabled={busy}
                    >
                      {copy.logOut}
                    </button>
                  }
                />
              )}
              {inlineNotice && <span className={styles.feedback}>{inlineNotice}</span>}
              {ticketBlocked && s.note?.kind !== "ticketRefused" && (
                <span className={styles.feedback}>{PAYLINK_TICKET_REFUSED_MESSAGE}</span>
              )}
            </>
          }
          actions={
            <div className="ww-deposit-actions">
              {s.entryFailed && (
                <PrimaryGradientButton
                  title={copy.retryEnter}
                  isDisabled={busy}
                  onClick={flow.retryEntry}
                />
              )}
              {openPending && (
                <>
                  {quoteExpired && !replaceUnfunded && (
                    <PrimaryGradientButton
                      title={busy && s.busyStage ? copy.busy[s.busyStage] : copy.refreshAmount}
                      isDisabled={busy}
                      onClick={() => void flow.refreshExpiredQuote()}
                    />
                  )}
                  {paylinkPending &&
                    !ticketBlocked &&
                    paylinkClaiming &&
                    !s.claimLeft &&
                    (s.busyStage === "passkey" ? (
                      <OnboardingSpinnerBody label={copy.busyLabel.confirming} />
                    ) : (
                      <OperationHandOff
                        onLeave={() => void flow.enterPastClaim(pendingTag)}
                        until="sent"
                      />
                    ))}
                  {paylinkPending && !ticketBlocked && !paylinkClaiming && (
                    <PrimaryGradientButton
                      title={copy.claimPayment}
                      isDisabled={
                        busy || paylinkQuote === undefined || paylinkQuote.covers === false
                      }
                      onClick={() => void flow.settlePendingPaylink()}
                    />
                  )}
                  {(depositAdmitted || refundedFrom) && (
                    <PrimaryGradientButton title={copy.backToWallet} onClick={flow.intoWallet} />
                  )}
                  {!paylinkPending &&
                    !quoteExpired &&
                    awaitingDeposit &&
                    feeWaived &&
                    !quoteMismatch &&
                    !depositAdmitted && (
                      <PrimaryGradientButton
                        title={copy.enterLater}
                        isDisabled={busy}
                        onClick={() => void flow.enterDepositLater()}
                      />
                    )}
                </>
              )}
              {(feeWaived || paylinkStashed) && (
                <TextLink onClick={flow.logOut} disabled={busy} size={13}>
                  {copy.logOut}
                </TextLink>
              )}
            </div>
          }
        />
      )}
    </HostedFrame>
  )

  const invitation = fromPaylink ? null : (
    <>
      {step === "invite" && (
        <>
          <ConnectPendingNotice />
          <LostRegistrationNoticeCard />
        </>
      )}
      {!draftTag && !routeHandle && verifying && (
        <VerifyPastUserModal claim={claimName} onChoose={() => flow.picking(true)} />
      )}
      {s.pickingName && !verifying && (
        <ModalSteps hosted label={copy.sheetLabel} className={flowStyles.stepped}>
          <OwnTagSheet
            free={pastUserPickFree(pastUserVerified)}
            submitLabel={copy.continue}
            onVerify={() => pastUser.setOpen(true)}
            onClose={() => flow.picking(false)}
            onPick={flow.chooseOwnTag}
            onLogIn={flow.logIn}
          />
        </ModalSteps>
      )}
      {draftTag ? (
        <ActivationDraft
          drawn={draftTag}
          chosen={s.chosenTag}
          notice={inviteNotice}
          onKeep={flow.keepDrawnTag}
          onChooseOwn={() => flow.picking(true)}
          onCreate={flow.createChosenAccount}
          onActivate={flow.activateAccount}
          onAddBackup={flow.backupFromHome}
          madePasskey={s.rootPasskey}
          madeBackup={s.backupPasskey}
          onReroll={flow.rerollDrawnTag}
          onLogOut={flow.dropDraft}
        />
      ) : freshStart ? (
        <CreateWalletStep
          busy={s.inviteBusy}
          returning={flow.returning}
          notice={step === "invite" ? inviteNotice : undefined}
          onCreate={() => void flow.createDrawnWallet()}
          onLogIn={flow.logIn}
        />
      ) : (
        <InvitationStep
          tagField={tagField}
          onType={flow.typeTag}
          busy={s.inviteBusy}
          header={inviteHeader}
          notice={step === "invite" ? inviteNotice : undefined}
          resuming={resuming}
          boundGrantOwner={flow.boundGrantOwner()}
          onBoundGrant={boundGrant}
          onUnlock={(h) => void flow.unlockAccess(h)}
          onLogIn={flow.logIn}
        />
      )}
    </>
  )

  const hold = s.inviteBusy && <EndpointsHold holds={rendered.page.endpointHolds} />
  if (embedded) {
    return (
      <>
        {invitation}
        {modals}
        {hold}
      </>
    )
  }
  const landing = freshStart && !draftTag
  return (
    <InvitationChrome bare={landing} landing={landing} page={rendered.page}>
      {invitation}
      {modals}
      {hold}
    </InvitationChrome>
  )
}
