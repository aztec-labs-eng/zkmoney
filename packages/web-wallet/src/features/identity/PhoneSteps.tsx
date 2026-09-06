import { PHONE_STEPS_COPY } from "@obsidion/passkey-web"
import { NumberedStepRow, PrimaryGradientButton } from "@obsidion/web-ds"

/** The two things a laptop user does next, shown before every phone ceremony. */
export function PhoneSteps({
  onContinue,
  onCancel,
  cancelLabel = PHONE_STEPS_COPY.cancelLabel,
}: {
  onContinue?: () => void
  onCancel?: () => void
  cancelLabel?: string
}) {
  return (
    <div className="ww-invite-spinner ww-phone-steps" data-testid="phone-steps">
      <NumberedStepRow index={1}>{PHONE_STEPS_COPY.steps[0]}</NumberedStepRow>
      <NumberedStepRow index={2}>{PHONE_STEPS_COPY.steps[1]}</NumberedStepRow>
      <p className="ww-paylink-summary__caption">{PHONE_STEPS_COPY.caption}</p>
      {onContinue && (
        <PrimaryGradientButton
          title={PHONE_STEPS_COPY.continueLabel}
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
