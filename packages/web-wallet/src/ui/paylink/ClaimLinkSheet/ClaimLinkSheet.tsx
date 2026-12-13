import type { ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { parseUnits } from "viem"
import { bestEffort, commitRegistrationProverTip, ticketSignupFunding } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { ModalSteps } from "../../parts/Modal"
import flowStyles from "../../parts/flow/flow.module.css"
import { settleStep, useStepDir } from "../../parts/flow/useFlowSteps"
import claimCopy from "@obsidion/wallet-features/paylink/ClaimLinkModal/ClaimLinkModal.copy"
import { useActionState, useActionVerdict } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { errorCatalog } from "@obsidion/wallet-features/errorCatalog"
import { ClaimReviewStep } from "../../onboarding/steps/ClaimReviewStep/ClaimReviewStep"
import { useRegistrationPricing } from "@obsidion/wallet-features/flows/registration/useRegistrationPricing"
import { useRegistrationTerms } from "@obsidion/wallet-features/flows/registration/useRegistrationTerms"
import { useActiveWithdrawalFee } from "@obsidion/wallet-features/flows/withdraw/useActiveWithdrawalFee"
import { SpeedRow } from "../../withdraw/speedChoice"
import { usePolledChainSeconds } from "@obsidion/wallet-features/flows/paylink/usePolledChainSeconds"
import { ClaimLinkModal, ClaimProvingModal } from "../ClaimLinkModal"
import { ClaimToL1Modal } from "../ClaimToL1Modal"
import { useClaimCountdown } from "@obsidion/wallet-features/flows/paylink/useClaimCountdown"
import { closedLinkMessage } from "@obsidion/wallet-features/paylink/claimWindow"
import claimWindowCopy from "@obsidion/wallet-features/paylink/claimWindow.copy"
import { paylinkSignupQuote } from "@obsidion/wallet-features/paylink/paylinkSignupQuote"
import { useRegistrationSpeed } from "@obsidion/wallet-features/flows/paylink/useRegistrationSpeed"
import {
  bindLinkDeposit,
  ticketSignupCommitted,
  ticketSignupContinuation,
  unfundedRegistration,
} from "@obsidion/wallet-features/flows/paylink/ticketContinuation"
import { ticketHoldNotice } from "@obsidion/wallet-features/paylink/ticketHold"
import { useClaimOffer } from "@obsidion/wallet-features/flows/paylink/useClaimOffer"
import {
  useLinkVoucher,
  usePaylinkDeps,
} from "@obsidion/wallet-features/flows/paylink/usePaylinkDeps"
import copy from "@obsidion/wallet-features/paylink/ClaimLinkSheet/ClaimLinkSheet.copy"
import {
  DETECT_BUDGET_MS,
  openClaimFlow,
  reviewQuote,
  type ClaimInputs,
} from "@obsidion/wallet-features/flows/paylink/claimFlow"
import { TextLink } from "@obsidion/web-ds"

/**
 * Home's claim of an inbound paylink (ULT-671 pages 6–7). The prompt gives way to the claim sheet
 * for the beat that needs the user present (the passkey), and the
 * sheet closes as the passkey ends: the bell carries the claim from there. A failure before the
 * hand-off reopens the prompt behind an error sheet, the prompt being the retry. The link can
 * instead burn to Ethereum, which runs as a withdrawal with its own live row.
 *
 * A link that paid for this account's signup is claimed by Home's own task; its review opens when
 * asked for, once that claim ended without a claim, when the reads stopped without the window, or
 * when the link closed. Closing it keeps the link stashed, since the signup's funding waits for it.
 *
 * `requested`: an activation surface asked for this link's review, so it opens whatever the claim's
 * state. `onReviewClosed`: that review closed while Home's own claim is still to come.
 */
export function ClaimLinkSheet({
  fragment,
  requested,
  onDone,
  onReviewClosed,
}: {
  fragment: string
  requested: boolean
  onDone: () => void
  onReviewClosed: () => void
}) {
  const session = useSession()
  const claimDeps = usePaylinkDeps(session)
  const chainNow = usePolledChainSeconds(session)
  const guard = useScreenFlow(
    {
      state: useActionState(session, session.page.demo.active()),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press
  const claimVerdict = useActionVerdict(session, "claim", session.page.demo.active())
  const navigate = useNavigate()
  const decimals = tokenDecimalsForNetwork(session.page.config.network)
  const inputs: ClaimInputs = {
    requested,
    onDone,
    claimDeps,
    chainNow,
    detecting: false,
    funding: null,
  }
  const flow = useScreenFlow(inputs, (latest) => openClaimFlow(session, fragment, latest))
  const s = useStore(flow.state)
  const {
    link,
    loading,
    claimWait,
    offerRetry,
    offeredWait,
    tapOnly,
    running,
    failure,
    tried,
    windowStatus: windowState,
  } = useClaimOffer(session, fragment, s, chainNow)

  // The signup this link paid for, while this account still owes it the claim's burn. Until the
  // burns load, a signup's own burn is missing and it reads as unfunded or funded elsewhere.
  const burnList = useStore(session.withdrawals.list)
  const registrationsRead = useStore(session.registrations.view, (v) => v.loaded || v.failed)
  const burns = burnList.hydrated ? burnList.records : null
  const entered = useStore(session.identity, (i) => i.value?.address)
  const address = claimDeps && entered
  const continuation = burns ? ticketSignupContinuation(session, fragment, address, burns) : null
  // This account's registration still waiting for its deposit, when no registration is this
  // link's yet: the link pays it when its note covers the deposit, the fees and the tip.
  const accountAddress = entered
  const unfunded =
    accountAddress && burns && continuation === null && !ticketSignupCommitted(session, fragment)
      ? unfundedRegistration(session, accountAddress, burns)
      : null
  const { sweepFee } = useRegistrationPricing(session, continuation !== null || !!unfunded)

  const countdown = useClaimCountdown(session, claimWait, chainNow)
  const autoDue =
    continuation?.activation.state === "ready" && link?.flavor === "direct" && !tapOnly && !tried

  const hold = continuation
    ? ticketHoldNotice(
        session.page.platform.errors,
        continuation.activation.state,
        continuation.record.tag,
      )
    : undefined
  const submitted = continuation?.activation.state === "submitted"
  // The review's amount: the note as the signup read it, else as this sheet's own read has it.
  const paylinkAmount =
    continuation?.stash.amount !== undefined
      ? BigInt(continuation.stash.amount)
      : link?.amount !== undefined
      ? parseUnits(link.amount, decimals)
      : undefined
  const reviewing = continuation !== null && (requested || tapOnly || tried)
  // Only a ready signup has a fundable quote; the split it was offered stands in.
  const reviewSchedule = !continuation
    ? undefined
    : continuation.activation.state === "ready"
    ? continuation.activation.schedule
    : {
        fee: BigInt(continuation.stash.schedule.fee),
        min: BigInt(continuation.stash.schedule.minDeposit),
      }
  // Only the review on screen quotes, and only while nothing burned yet.
  const quoting = reviewing && !!link && !s.l1Open && !running && !submitted
  const reviewRecord = continuation?.record
  const reviewTerms = useRegistrationTerms(session, reviewRecord?.account, reviewRecord?.tag)
  const liveFee = useActiveWithdrawalFee(
    session,
    quoting || (reviewing && reviewTerms?.withdrawalFee === undefined),
  )
  const reviewSpeed = useRegistrationSpeed(session, {
    active: quoting,
    noteAmount: paylinkAmount,
    schedule: reviewSchedule,
    withdrawalFee: liveFee,
    initialSpeed: reviewTerms?.speed,
  })

  // The registration this link may fund: its split, shown before the claim, with the speed choice
  // that commits the tip. A link with no voucher, or a note short of the split, claims as any other.
  // The sheet's decision budget bounds the voucher read: a slow phone answers after the visitor
  // page's deadline.
  const voucher = useLinkVoucher(session, unfunded ? link : null, { deadlineMs: DETECT_BUDGET_MS })
  const fundSchedule = unfunded?.schedule
  const fundFee = useActiveWithdrawalFee(session, !!unfunded)
  const fundSpeed = useRegistrationSpeed(session, {
    active: !!unfunded && voucher.uses !== 0,
    noteAmount: paylinkAmount,
    schedule: fundSchedule,
    withdrawalFee: fundFee,
  })
  // The review is chosen, and priced, only once the voucher and the sweep fee answered.
  const fundFigures =
    voucher.uses !== undefined &&
    sweepFee !== undefined &&
    fundSchedule &&
    fundFee !== undefined &&
    fundSpeed.proverTip !== undefined
      ? {
          ...(paylinkAmount !== undefined ? { paylink: paylinkAmount } : {}),
          schedule: fundSchedule,
          withdrawalFee: fundFee,
          sweepFee,
          proverTip: fundSpeed.proverTip,
        }
      : undefined
  const fundQuote =
    fundFigures && paylinkSignupQuote({ ...fundFigures, funding: ticketSignupFunding(fundFigures) })
  // Which modal applies is decided before any shows: the plain prompt never flashes ahead of the
  // review. A read that fails, or a decision past its time, falls back to the plain prompt.
  const fundRefused =
    !unfunded ||
    voucher.uses === 0 ||
    voucher.error !== undefined ||
    s.detectExpired ||
    link?.status !== "unclaimed" ||
    fundQuote?.covers === false
  const detecting =
    continuation === null &&
    !!accountAddress &&
    !s.detectExpired &&
    (!registrationsRead || !burns || (!fundRefused && fundQuote === undefined))
  inputs.detecting = detecting
  // The hero asks for no deposit while the link may pay an entered account's unfunded registration,
  // and leads back to the review once it does.
  const linkFunding =
    !unfunded || link?.status !== "unclaimed"
      ? null
      : detecting
      ? "checking"
      : !fundRefused && fundQuote !== undefined
      ? "review"
      : null
  inputs.funding = linkFunding ? { fragment, state: linkFunding, amount: paylinkAmount } : null
  const fundAndClaim = () => {
    const shown = fundSpeed.decision
    if (!unfunded || fundQuote?.covers !== true || !voucher.uses || !shown) return
    const { tip, speed, withdrawalFee } = shown
    const bound = bindLinkDeposit(
      session,
      unfunded.record,
      { fragment, amount: paylinkAmount, senderTag: link?.senderTag },
      tip,
      speed,
      withdrawalFee,
    )
    flow.claim(true, bound ?? Promise.resolve(), false)
  }

  // A signup's tapped claim keeps its review on screen while it runs; an email link's sign-in has
  // the claim sheet, unless the review was asked for.
  const reviewKept = continuation !== null && (requested || link?.flavor === "direct")
  const windowStatus =
    windowState === "checking"
      ? copy.windowChecking
      : windowState === "notYet"
      ? errorCatalog["paylink.windowNotOpen"].words
      : undefined
  // The tap commits the speed the review shows; the claim burns it once saved.
  const onClaim = () =>
    guard("claim", () => {
      const shown = reviewSpeed.decision
      const saved =
        reviewRecord && shown
          ? commitRegistrationProverTip(
              session.registrations,
              reviewRecord,
              shown.tip,
              shown.speed,
              shown.withdrawalFee,
            )
          : Promise.resolve()
      // A claim that does not start leaves the save on its own.
      void bestEffort("unknown", saved)
      void flow.claim(continuation !== null, saved)
    })
  const sheetKey = s.l1Open ? "l1" : s.claiming && !reviewKept ? "proving" : "claim"
  const dir = useStepDir(sheetKey, sheetKey === "claim" ? 0 : 1)
  const steps = (sheet: ReactNode) => (
    <ModalSteps
      label={claimCopy.title}
      className={flowStyles.stepped}
      dir={dir}
      animateHeight
      onAnimationEnd={settleStep}
    >
      {sheet}
    </ModalSteps>
  )
  if (!link) return null
  if (s.l1Open)
    return steps(
      <ClaimToL1Modal
        link={link}
        ready={!!claimDeps}
        onBack={() => flow.openL1(false)}
        onClose={flow.dismiss}
        onHandOff={onDone}
        onConfirm={flow.claimToL1}
        offersSpeed
      />,
    )
  if (s.claiming && !reviewKept) return steps(<ClaimProvingModal onLeave={flow.handOff} />)
  if (continuation && !reviewing) return null
  if (continuation)
    return (
      <ClaimReviewStep
        quote={reviewQuote({
          quoting,
          live: { tip: reviewSpeed.proverTip, fee: liveFee },
          terms: reviewTerms,
          schedule: reviewSchedule,
          paylink: paylinkAmount,
          sweepFee,
        })}
        tokenSymbol={WALLET_TOKEN_SYMBOL}
        tokenDecimals={decimals}
        speed={<SpeedRow choice={reviewSpeed.choice} outcome={reviewSpeed.outcome} />}
        memo={continuation.stash.memo ?? link.memo}
        senderTag={continuation.stash.senderTag ?? link.senderTag}
        busy={s.claiming}
        onHandOff={flow.handOff}
        status={
          running
            ? copy.claiming
            : submitted
            ? fmt(copy.registering, { tag: continuation.record.tag })
            : link.status !== "unclaimed" || offerRetry
            ? claimWindowCopy.status[link.status]
            : windowStatus ?? claimWindowCopy.status[link.status]
        }
        statusDetail={submitted && !running ? copy.sweeping : undefined}
        amount={paylinkAmount}
        // A claim at work or sent has nothing left to claim; its status says what follows.
        settled={running || submitted}
        error={
          running || submitted
            ? undefined
            : closedLinkMessage(link.status) ??
              hold ??
              failure ??
              (offerRetry ? copy.windowUnread : undefined)
        }
        notices={
          hold && !submitted ? (
            <TextLink
              inline
              onClick={() => {
                onDone()
                navigate(`/claim/${continuation.record.tag}`)
              }}
            >
              {copy.checkRegistration}
            </TextLink>
          ) : !hold && offerRetry && !running ? (
            <TextLink onClick={flow.retryRead} inline>
              {copy.tryAgain}
            </TextLink>
          ) : undefined
        }
        claimable={
          continuation.activation.state === "ready" &&
          link.status === "unclaimed" &&
          offeredWait === 0 &&
          !running
        }
        onClaim={onClaim}
        onClose={autoDue ? onReviewClosed : onDone}
      />
    )
  if (detecting) return null
  if (!fundRefused)
    return (
      <ClaimReviewStep
        quote={fundQuote}
        amount={paylinkAmount}
        tokenSymbol={WALLET_TOKEN_SYMBOL}
        tokenDecimals={decimals}
        speed={<SpeedRow choice={fundSpeed.choice} outcome={fundSpeed.outcome} />}
        memo={link.memo}
        senderTag={link.senderTag}
        busy={s.claiming}
        onHandOff={flow.handOff}
        status={windowStatus ?? claimWindowCopy.status[link.status]}
        error={failure}
        claimable={fundQuote?.covers === true && offeredWait === 0 && !running}
        onClaim={fundAndClaim}
        // Close keeps the link: the hero leads back to this review.
        onClose={onDone}
      />
    )
  return steps(
    <ClaimLinkModal
      link={link}
      claimWait={offeredWait}
      countdown={countdown}
      loading={loading}
      mustUpgrade={claimVerdict === "upgrade"}
      waiting={
        claimVerdict === "moving" ? errorCatalog["backupPasskey.balanceMoving"].words : undefined
      }
      onRetryRead={offerRetry ? flow.retryRead : undefined}
      onClose={flow.dismiss}
      onClaim={onClaim}
      onClaimToL1={() => guard("claim", () => flow.openL1(true))}
    />,
  )
}
