import { NumberedStepRow, PrimaryGradientButton } from "@obsidion/web-ds"

/** The two things a laptop user does next, shown before every phone ceremony. */
export function PhoneSteps({
  onContinue,
  onCancel,
  cancelLabel = "Cancel",
}: {
  onContinue?: () => void
  onCancel?: () => void
  cancelLabel?: string
}) {
  return (
    <div className="ww-invite-spinner ww-phone-steps" data-testid="phone-steps">
      <NumberedStepRow index={1}>Open your phone.</NumberedStepRow>
      <NumberedStepRow index={2}>
        Scan the QR code with the phone that holds your passkey.
      </NumberedStepRow>
      <p className="ww-paylink-summary__caption">
        Transactions are approved with your passkey: on this computer when it holds a synced copy,
        otherwise on your phone.
      </p>
      {onContinue && (
        <PrimaryGradientButton
          title="Continue with your phone"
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
