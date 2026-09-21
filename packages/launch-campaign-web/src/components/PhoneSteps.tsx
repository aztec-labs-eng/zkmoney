import { SIGN_IN_SHEET_COPY } from "@obsidion/passkey-web"
import { GradientButton } from "./Chrome"

/**
 * The sheet before a laptop sign-in. The browser cannot be steered to one device — its own account
 * chooser lists every passkey it can reach and honours no routing hint — so this promises no device
 * and names the one action, leaving the prompt to offer whatever holds the passkey: this computer's
 * synced copy, a phone over QR, or a security key. Copy comes from the package, so both web fronts
 * say the same thing.
 */
export function PhoneSteps({
  onContinue,
  onCancel,
}: {
  onContinue: () => void
  onCancel: () => void
}) {
  return (
    <div className="lcw-phone-steps" data-testid="phone-steps">
      <p className="lcw-phone-steps__hero-title">{SIGN_IN_SHEET_COPY.title}</p>
      <p className="lcw-phone-steps__caption">{SIGN_IN_SHEET_COPY.subtitle}</p>
      <GradientButton onClick={onContinue} className="lcw-phone-steps__continue">
        {SIGN_IN_SHEET_COPY.continueLabel}
      </GradientButton>
      <button className="lcw-textlink" data-testid="phone-steps-cancel" onClick={onCancel}>
        {SIGN_IN_SHEET_COPY.cancelLabel}
      </button>
    </div>
  )
}
