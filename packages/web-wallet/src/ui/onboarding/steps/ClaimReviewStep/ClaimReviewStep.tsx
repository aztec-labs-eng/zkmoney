import { useRef, type ReactNode } from "react"
import { GradientSpinner, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import type { PaylinkSignupQuote } from "@obsidion/wallet-features/paylink/paylinkSignupQuote"
import {
  OperationHandOff,
  type OperationHandOffHandle,
} from "../../../operations/OperationHandOff/OperationHandOff"
import { OnboardingCard } from "../../OnboardingCard"
import { ticketAmountFigure } from "../../../parts/GoldenTicket/GoldenTicket"
import { PaylinkSignupRows } from "../PaylinkSignupRows/PaylinkSignupRows"
import { SignupStepper } from "../SignupStepper"
import styles from "./ClaimReviewStep.module.css"
import { senderLine } from "@obsidion/wallet-features/paylink/senderLine"
import copy from "@obsidion/wallet-features/onboarding/steps/ClaimReviewStep.copy"

export function ClaimReviewStep({
  quote,
  amount,
  statusDetail,
  tokenSymbol,
  tokenDecimals,
  memo,
  senderTag,
  busy,
  status = copy.unclaimed,
  onHandOff,
  error,
  notices,
  claimable = true,
  settled = false,
  onClaim,
  onClose,
  speed,
}: {
  quote?: PaylinkSignupQuote
  amount?: bigint
  statusDetail?: string
  speed?: ReactNode
  tokenSymbol: string
  tokenDecimals: number
  memo?: string
  senderTag?: string
  busy: boolean
  status?: string
  onHandOff?: () => void
  error?: string
  notices?: ReactNode
  claimable?: boolean
  settled?: boolean
  onClaim: () => void
  onClose: () => void
}) {
  const shown = quote?.paylink ?? amount
  const working = useRef<OperationHandOffHandle>(null)
  const close = busy ? () => working.current?.leave() : onClose
  return (
    <OnboardingCard className="ww-modal--create ww-signup-step" onClose={close}>
      <SignupStepper current={2} />
      <div className="ww-claim-review">
        <div className="ww-claim-review__payment">
          <span className="ww-paylink-summary__label">{senderLine(senderTag)}</span>
          <span className="ww-paylink-summary__amount" data-testid="claim-review-amount">
            {shown === undefined
              ? copy.aPayment
              : `${ticketAmountFigure(shown, tokenDecimals)} ${tokenSymbol}`}
          </span>
          {memo && <span className="ww-paylink-summary__note">{memo}</span>}
        </div>
        <p className="ww-reg-sheet__summary">
          <Icon name="coins" size={20} color="var(--ink)" />
          <span>{copy.fees}</span>
        </p>
        <PaylinkSignupRows
          quote={quote}
          tokenSymbol={tokenSymbol}
          tokenDecimals={tokenDecimals}
          speed={settled ? undefined : speed}
        />
        {!settled && quote?.covers === false && (
          <p className="ww-invite-modal-error" role="alert">
            {copy.cannotCover}
          </p>
        )}
      </div>
      {busy ? null : settled ? (
        <div className={`ww-invite-spinner ${styles.working}`} role="status">
          <GradientSpinner />
          <div className={styles.workingText}>
            <span className="ww-invite-spinner__label">{status}</span>
            {statusDetail && <p className="ww-reg-sheet__note">{statusDetail}</p>}
          </div>
        </div>
      ) : (
        <span className="ww-claim-review__status">
          <Icon name="clock" size={14} color="var(--accent-warning)" />
          {status}
        </span>
      )}
      {error && (
        <p className="ww-invite-modal-error" role="alert">
          {error}
        </p>
      )}
      {notices && <div className="ww-claim-review__notices">{notices}</div>}
      {busy && <OperationHandOff ref={working} onLeave={onHandOff ?? onClose} until="sent" />}
      <div className="ww-claim-review__actions ww-sheet__actions">
        <PrimaryGradientButton title={copy.close} buttonStyle="secondary" onClick={close} />
        {!settled && !busy && (
          <PrimaryGradientButton
            title={copy.claim}
            isDisabled={quote === undefined || quote.covers === false || !claimable}
            onClick={onClaim}
          />
        )}
      </div>
    </OnboardingCard>
  )
}
