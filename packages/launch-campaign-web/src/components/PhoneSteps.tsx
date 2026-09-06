import { PHONE_STEPS_COPY } from "@obsidion/passkey-web"
import { GradientButton } from "./Chrome"

/**
 * The two things a laptop user does next, shown before every phone ceremony. Copy comes from the
 * package so both web fronts say the same thing; the numbered rows use the design-system classes the
 * campaign already loads.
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
      {PHONE_STEPS_COPY.steps.map((text, i) => (
        <div className="zkm-step-row" key={i}>
          <span className="zkm-step-row__bullet">{i + 1}</span>
          <span className="zkm-step-row__text">{text}</span>
        </div>
      ))}
      <p className="lcw-phone-steps__caption">{PHONE_STEPS_COPY.caption}</p>
      <GradientButton onClick={onContinue} className="lcw-phone-steps__continue">
        {PHONE_STEPS_COPY.continueLabel}
      </GradientButton>
      <button className="lcw-textlink" data-testid="phone-steps-cancel" onClick={onCancel}>
        {PHONE_STEPS_COPY.cancelLabel}
      </button>
    </div>
  )
}
