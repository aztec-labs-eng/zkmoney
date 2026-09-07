import { PHONE_STEPS_COPY, type PhoneReach, stepsCopyFor } from "@obsidion/passkey-web"
import { NumberedStepRow, PrimaryGradientButton } from "@obsidion/web-ds"

/**
 * The two things a laptop user does next, shown before every ceremony. `reach` is required so a new
 * call site cannot silently show a browser the phone steps for a route it just said it lacks.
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
  reach: PhoneReach
}) {
  const copy = stepsCopyFor(reach)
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
