import { PHONE_STEPS_COPY, type PhoneReach } from "@obsidion/passkey-web"
import { NumberedStepRow, PrimaryGradientButton } from "@obsidion/web-ds"

/**
 * The two things a laptop user does next, shown before every ceremony. A browser that reports no
 * way to reach another device gets the security-key steps instead: pointing it at a phone or a QR
 * code would name a route it cannot take.
 */
export function PhoneSteps({
  onContinue,
  onCancel,
  cancelLabel = PHONE_STEPS_COPY.cancelLabel,
  reach,
}: {
  onContinue?: () => void
  onCancel?: () => void
  cancelLabel?: string
  reach?: PhoneReach
}) {
  const copy = reach === "no-hybrid" ? PHONE_STEPS_COPY.noPhone : PHONE_STEPS_COPY
  return (
    <div className="ww-invite-spinner ww-phone-steps" data-testid="phone-steps">
      <NumberedStepRow index={1}>{copy.steps[0]}</NumberedStepRow>
      <NumberedStepRow index={2}>{copy.steps[1]}</NumberedStepRow>
      <p className="ww-paylink-summary__caption">{copy.caption}</p>
      {onContinue && (
        <PrimaryGradientButton
          title={copy.continueLabel}
          testId="phone-steps-continue"
          onClick={onContinue}
        />
      )}
      {onCancel && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-pill"
          data-testid="phone-steps-cancel"
          onClick={onCancel}
        >
          {cancelLabel}
        </button>
      )}
    </div>
  )
}
