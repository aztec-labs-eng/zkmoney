import { useEffect, useRef } from "react"
import { useNavigate } from "react-router-dom"
import { parseUnits } from "viem"
import { useResource, useStore } from "@obsidion/front-core"
import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { getConfig } from "../../../config/env"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { useActionGuard, useActionVerdict } from "../../actionGate"
import { balanceMovingCopy } from "../../backupPasskey/backupPasskeyCopy"
import { ClaimReviewStep } from "../../onboarding/steps/ClaimReviewStep"
import { useRegistrationPricing } from "../../registration/registrationPricing"
import {
  commitRegistrationProverTip,
  useRegistrationTerms,
} from "../../registration/registrationTerms"
import { useActiveWithdrawalFee } from "../../withdraw/withdrawalFee"
import { SpeedRow } from "../../withdraw/speedChoice"
import { usePolledChainSeconds } from "../chainTime"
import { ClaimLinkModal, ClaimProvingModal } from "../ClaimLinkModal"
import { ClaimToL1Modal } from "../ClaimToL1Modal"
import {
  claimWaitSeconds,
  closedLinkMessage,
  LINK_STATUS_LABEL,
  PAYLINK_NOT_CLAIMABLE_YET_MESSAGE,
  useClaimCountdown,
  withExpiry,
} from "../claimWindow"
import { paylinkSignupQuote } from "../paylinkSignupQuote"
import { useRegistrationSpeed } from "../registrationProverTip"
import { planLinkClaimSwap } from "../sponsoredPaylink"
import {
  bindLinkDeposit,
  ticketHoldNotice,
  ticketSignupCommitted,
  ticketSignupContinuation,
  unfundedRegistration,
} from "../ticketContinuation"
import { useLinkVoucher, usePaylinkDeps } from "../usePaylinkDeps"
import copy from "./ClaimLinkSheet.copy"
import { openClaimFlow, reviewQuote, type ClaimInputs } from "./claimFlow"

/**
 * Home's claim of an inbound paylink (ULT-671 pages 6–7). The prompt gives way to the claim sheet
 * for the beats that need the user present (Google sign-in, the zkJWT prove, the passkey), and the
 * sheet closes as the passkey ends: the bell carries the claim from there. A failure before the
 * hand-off reopens the prompt behind an error sheet, the prompt being the retry. Either flavor can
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
  const own = useSession()
  const wallet = useResource(own.wallet)
  const claimDeps = usePaylinkDeps()
  const chainNow = usePolledChainSeconds(wallet?.node)
  const guard = useActionGuard()
  const claimVerdict = useActionVerdict("claim")
  const navigate = useNavigate()
  const config = getConfig()
  const inputs: ClaimInputs = { requested, onDone, claimDeps, chainNow, detecting: false }
  const flow = useScreenFlow(inputs, (live) => openClaimFlow(own, fragment, live))
  const s = useStore(flow.state)
  const link = s.link && withExpiry(s.link, chainNow)

  // The signup this link paid for, while this account still owes it the claim's burn. Until the
  // burns load, a signup's own burn is missing and it reads as unfunded or funded elsewhere.
  const burnList = useStore(own.withdrawals.list)
  const registrationsRead = useStore(own.registrations.view, (v) => v.loaded || v.failed)
  const claimState = useStore(own.claims.state)
  const burns = burnList.hydrated ? burnList.records : null
  const continuation =
    claimDeps && burns
      ? ticketSignupContinuation(fragment, claimDeps.account.getAddress().toString(), burns)
      : null
  // This account's registration still waiting for its deposit, when no registration is this
  // link's yet: the link pays it when its note covers the deposit, the fees and the tip.
  const entered = useStore(own.identity, (i) => i.value?.address)
  const accountAddress = claimDeps?.account.getAddress().toString() ?? entered
  const unfunded =
    accountAddress && burns && continuation === null && !ticketSignupCommitted(fragment)
      ? unfundedRegistration(accountAddress, burns)
      : null
  const running = claimState.running.has(fragment)
  const failure = claimState.failures.get(fragment)
  const { sweepFee } = useRegistrationPricing(continuation !== null || !!unfunded)

  const claimBusy = running || s.claiming
  const loading = !s.readSettled && link?.status === "unclaimed" && link.amount === undefined
  // Grace window: the claim's timestamp check runs at inclusion, so a claim is offered only once
  // the window is known to be open.
  const claimWait = claimWaitSeconds(link?.claimableFrom, chainNow)
  const countdown = useClaimCountdown(claimWait, chainNow, wallet?.node)
  const unreadable = s.readSettled && link?.status === "unclaimed" && link.claimableFrom == null
  // Nothing is offered off this tab's earlier read alone, nor once the reads stopped without the
  // note: only a read here supplies its token, email and commitment.
  const offerRetry = s.readSettled && link?.status === "unclaimed" && s.noteMissed
  const offeredWait = s.seedOnly || offerRetry ? undefined : claimWait
  // The automatic claim cannot get past this on its own, so the review is where the tap is.
  const autoBlocked =
    continuation?.activation.state === "ready" &&
    (link?.flavor === "email" || unreadable || (link !== null && link.status !== "unclaimed"))
  // Home's own claim of this link is still to come on this page.
  const autoDue =
    continuation?.activation.state === "ready" &&
    link?.flavor === "direct" &&
    !autoBlocked &&
    !claimState.autoTried.has(fragment)

  const hold = continuation
    ? ticketHoldNotice(continuation.activation.state, continuation.record.tag)
    : undefined
  const submitted = continuation?.activation.state === "submitted"
  // The review's amount: the note as the signup read it, else as this sheet's own read has it.
  const paylinkAmount =
    continuation?.stash.amount !== undefined
      ? BigInt(continuation.stash.amount)
      : link?.amount !== undefined
      ? parseUnits(link.amount, tokenDecimalsForNetwork(config.network))
      : undefined
  const reviewing =
    continuation !== null &&
    (requested ||
      link?.flavor === "email" ||
      unreadable ||
      (link !== null && link.status !== "unclaimed") ||
      claimState.autoTried.has(fragment))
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
  const quoting =
    reviewing && !!link && !s.l1Open && !(s.claiming && !requested) && !running && !submitted
  const reviewRecord = continuation?.record
  const reviewTerms = useRegistrationTerms(reviewRecord?.account, reviewRecord?.tag)
  const liveFee = useActiveWithdrawalFee(
    quoting || (reviewing && reviewTerms?.withdrawalFee === undefined),
  )
  const reviewSpeed = useRegistrationSpeed({
    active: quoting,
    node: wallet?.node,
    noteAmount: paylinkAmount,
    schedule: reviewSchedule,
    withdrawalFee: liveFee,
    initialSpeed: reviewTerms?.speed,
    onCommit: (tip, speed, fee) =>
      reviewRecord && commitRegistrationProverTip(own.registrations, reviewRecord, tip, speed, fee),
    commitKey: reviewRecord && `${reviewRecord.account}:${reviewRecord.tag}`,
  })

  // The registration this link may fund: its split, shown before the claim, with the speed choice
  // that commits the tip. A link with no voucher, or a note short of the split, claims as any other.
  const voucher = useLinkVoucher(unfunded ? link : null)
  const fundSchedule = unfunded?.schedule
  const fundFee = useActiveWithdrawalFee(!!unfunded)
  const fundTip = useRef<{ tip: bigint; speed: "standard" | "faster"; fee?: bigint }>(undefined)
  const fundSpeed = useRegistrationSpeed({
    active: !!unfunded && voucher.uses !== 0,
    node: wallet?.node,
    noteAmount: paylinkAmount,
    schedule: fundSchedule,
    withdrawalFee: fundFee,
    onCommit: (tip, speed, fee) => {
      fundTip.current = { tip, speed, fee }
    },
  })
  // The review is chosen, and priced, only once the voucher and the sweep fee answered.
  const fundQuote =
    voucher.uses !== undefined &&
    sweepFee !== undefined &&
    fundSchedule &&
    fundFee !== undefined &&
    fundSpeed.proverTip !== undefined
      ? paylinkSignupQuote({
          ...(paylinkAmount !== undefined ? { paylink: paylinkAmount } : {}),
          schedule: fundSchedule,
          withdrawalFee: fundFee,
          sweepFee,
          proverTip: fundSpeed.proverTip,
        })
      : undefined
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
  useEffect(() => {
    own.claims.fund(linkFunding ? { fragment, state: linkFunding, amount: paylinkAmount } : null)
  }, [own.claims, fragment, linkFunding, paylinkAmount])
  const fundAndClaim = () => {
    if (!unfunded || fundQuote?.covers !== true || !voucher.uses) return
    fundSpeed.settle()
    const committed = fundTip.current ?? { tip: 0n, speed: "standard" as const }
    const bound = bindLinkDeposit(
      unfunded.record,
      { fragment, amount: paylinkAmount, senderTag: link?.senderTag },
      committed.tip,
      committed.speed,
      committed.fee,
    )
    flow.claim(true, bound ?? Promise.resolve(), false)
  }

  // A signup's claim keeps its review on screen while it runs, so it closes there: one asked for,
  // or one tapped on a direct link. An email link's sign-in has the claim sheet.
  const reviewKept = continuation !== null && (requested || (s.tapped && link?.flavor === "direct"))
  const decimals = tokenDecimalsForNetwork(config.network)
  const windowStatus =
    offeredWait === undefined
      ? copy.windowChecking
      : offeredWait
      ? PAYLINK_NOT_CLAIMABLE_YET_MESSAGE
      : undefined
  const onClaim = () =>
    guard("claim", () => void flow.claim(continuation !== null, reviewSpeed.saved()))
  if (!link) return null
  if (s.l1Open)
    return (
      <ClaimToL1Modal
        link={link}
        ready={!!claimDeps}
        onClose={() => flow.openL1(false)}
        onHandOff={onDone}
        onConfirm={flow.claimToL1}
        planSwap={(recipient, receiveAsset, quote, amount, proverTip) =>
          claimDeps
            ? planLinkClaimSwap(
                claimDeps,
                fragment,
                amount,
                recipient,
                receiveAsset,
                quote,
                proverTip,
              )
            : Promise.reject(new Error(copy.loading))
        }
        node={wallet?.node}
      />
    )
  if (s.claiming && !reviewKept)
    return (
      <ClaimProvingModal
        beat={s.beat}
        onCancel={s.beat === "signing-in" ? flow.cancelSignIn : undefined}
        onLeave={flow.handOff}
      />
    )
  if (continuation && !reviewing) return null
  if (continuation)
    // A signup's claim keeps its own step: the review, which closes while a claim runs on in the
    // background, its status the review's word.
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
          claimBusy
            ? copy.claiming
            : submitted
            ? fmt(copy.registering, { tag: continuation.record.tag })
            : link.status !== "unclaimed" || offerRetry
            ? LINK_STATUS_LABEL[link.status]
            : windowStatus ?? LINK_STATUS_LABEL[link.status]
        }
        statusDetail={submitted && !claimBusy ? copy.sweeping : undefined}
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
            <button
              type="button"
              className="zkm-btn-reset ww-send-to__link"
              onClick={() => {
                onDone()
                navigate(`/claim/${continuation.record.tag}`)
              }}
            >
              {copy.checkRegistration}
            </button>
          ) : !hold && offerRetry && !claimBusy ? (
            <button
              type="button"
              className="zkm-btn-reset ww-send-to__link"
              onClick={flow.retryRead}
            >
              {copy.tryAgain}
            </button>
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
        status={windowStatus ?? LINK_STATUS_LABEL[link.status]}
        error={failure}
        claimable={fundQuote?.covers === true && offeredWait === 0 && !running}
        onClaim={fundAndClaim}
        // Close keeps the link: the hero leads back to this review.
        onClose={onDone}
      />
    )
  return (
    <ClaimLinkModal
      link={link}
      claimWait={offeredWait}
      countdown={countdown}
      loading={loading}
      mustUpgrade={claimVerdict === "upgrade"}
      waiting={claimVerdict === "moving" ? balanceMovingCopy.message : undefined}
      onRetryRead={offerRetry ? flow.retryRead : undefined}
      onClose={flow.dismiss}
      onClaim={onClaim}
      onClaimToL1={() => guard("claim", () => flow.openL1(true))}
    />
  )
}
