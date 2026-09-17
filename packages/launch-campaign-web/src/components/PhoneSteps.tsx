import {
  PHONE_STEPS_COPY,
  type PasskeyHint,
  type PhoneReach,
  type StepsHero,
  stepsCopyFor,
} from "@obsidion/passkey-web"
import { GradientButton } from "./Chrome"

/** The device the steps ask for, drawn so the sheet reads at a glance for people who skip the words. */
function DeviceGlyph({ glyph }: { glyph: StepsHero["glyph"] }) {
  return (
    <svg viewBox="0 0 56 64" role="img" aria-hidden focusable="false">
      {glyph === "phone" ? (
        <>
          <rect
            x="11"
            y="3"
            width="34"
            height="58"
            rx="7"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
          />
          <rect x="22" y="8" width="12" height="2.5" rx="1.25" fill="currentColor" />
          <rect x="23" y="53" width="10" height="2.5" rx="1.25" fill="currentColor" opacity="0.5" />
        </>
      ) : (
        <>
          <rect
            x="3"
            y="20"
            width="40"
            height="24"
            rx="7"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
          />
          <path
            d="M43 27h7a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3h-7"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
          />
          <circle cx="17" cy="32" r="5" fill="none" stroke="currentColor" strokeWidth="2.5" />
        </>
      )}
    </svg>
  )
}

/** The mark on the line above the steps: the sheet that follows cannot be finished without the device. */
function WarningMark() {
  return (
    <svg viewBox="0 0 24 24" role="img" aria-hidden focusable="false">
      <circle cx="12" cy="12" r="12" fill="var(--accent-gold)" />
      <path d="M12 5.5v7.5" stroke="#141414" strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="12" cy="17.6" r="1.6" fill="#141414" />
    </svg>
  )
}

/**
 * The two things a laptop user does next, shown before every ceremony. Copy and the choice between
 * its variants come from the package, so both web fronts say the same thing; the numbered rows use
 * the design-system classes the campaign already loads.
 *
 * A creation takes `onChoose` and offers the routes: it asks for a cross-device authenticator, so
 * the browser opens on the one the user names. A sign-in takes `onContinue` and offers one button,
 * because an assertion cannot be steered — the browser weighs the hint against the passkeys it can
 * already reach and may open its own list instead.
 */
export function PhoneSteps({
  onChoose,
  onContinue,
  onCancel,
  reach,
}: {
  onChoose?: (hint: PasskeyHint) => void
  onContinue?: () => void
  onCancel: () => void
  reach: PhoneReach
}) {
  const copy = stepsCopyFor(reach)
  const steps = onChoose ? copy.createSteps : copy.signInSteps
  return (
    <div className="lcw-phone-steps" data-testid="phone-steps">
      <div className="lcw-phone-steps__hero">
        <DeviceGlyph glyph={copy.hero.glyph} />
        <p className="lcw-phone-steps__hero-title">
          <WarningMark />
          {copy.hero.title}
        </p>
      </div>
      {steps.map((text, i) => (
        <div className="zkm-step-row" key={i}>
          <span className="zkm-step-row__bullet">{i + 1}</span>
          <span className="zkm-step-row__text">{text}</span>
        </div>
      ))}
      <p className="lcw-phone-steps__caption">{copy.caption}</p>
      {onChoose &&
        copy.routes.map((route, i) =>
          i === 0 ? (
            <GradientButton
              key={route.hint}
              onClick={() => onChoose(route.hint)}
              className="lcw-phone-steps__continue"
            >
              {route.label}
            </GradientButton>
          ) : (
            <button
              key={route.hint}
              className="lcw-phone-steps__alt"
              data-testid={`phone-steps-${route.hint}`}
              onClick={() => onChoose(route.hint)}
            >
              {route.label}
            </button>
          ),
        )}
      {onContinue && (
        <GradientButton onClick={onContinue} className="lcw-phone-steps__continue">
          {PHONE_STEPS_COPY.continueLabel}
        </GradientButton>
      )}
      <button className="lcw-textlink" data-testid="phone-steps-cancel" onClick={onCancel}>
        {PHONE_STEPS_COPY.cancelLabel}
      </button>
    </div>
  )
}
