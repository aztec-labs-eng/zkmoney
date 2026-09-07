import { PHONE_STEPS_COPY, type PhoneReach, stepsCopyFor } from "@obsidion/passkey-web"
import { GradientButton } from "./Chrome"

/**
 * The two things a laptop user does next, shown before every ceremony. Copy and the choice between
 * its variants come from the package, so both web fronts say the same thing; the numbered rows use
 * the design-system classes the campaign already loads.
 */
export function PhoneSteps({
  onContinue,
  onCancel,
  reach,
}: {
  onContinue: () => void
  onCancel: () => void
  reach: PhoneReach
}) {
  const copy = stepsCopyFor(reach)
  return (
    <div className="lcw-phone-steps" data-testid="phone-steps">
      {copy.steps.map((text, i) => (
        <div className="zkm-step-row" key={i}>
          <span className="zkm-step-row__bullet">{i + 1}</span>
          <span className="zkm-step-row__text">{text}</span>
        </div>
      ))}
      <p className="lcw-phone-steps__caption">{copy.caption}</p>
      <GradientButton onClick={onContinue} className="lcw-phone-steps__continue">
        {copy.continueLabel}
      </GradientButton>
      <button className="lcw-textlink" data-testid="phone-steps-cancel" onClick={onCancel}>
        {PHONE_STEPS_COPY.cancelLabel}
      </button>
    </div>
  )
}
