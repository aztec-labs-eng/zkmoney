import {
  PHONE_STEPS_COPY,
  type PasskeyHint,
  type PhoneReach,
  type StepsHero,
  stepsCopyFor,
} from "@obsidion/passkey-web"
import { NumberedStepRow, PrimaryGradientButton } from "@obsidion/web-ds"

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
 * The two things a laptop user does next, shown before every ceremony. `reach` is required so a new
 * call site cannot silently show a browser the phone steps for a route it just said it lacks.
 *
 * A creation takes `onChoose` and offers the routes: it asks for a cross-device authenticator, so
 * the browser opens on the one the user names. Everything else takes `onContinue` and offers one
 * button, because an assertion cannot be steered — the browser weighs the hint against the passkeys
 * it can already reach and may open its own list instead. The steps are worth showing either way:
 * the phone that answers may be in another room.
 */
export function PhoneSteps({
  onChoose,
  onContinue,
  onCancel,
  cancelLabel = PHONE_STEPS_COPY.cancelLabel,
  reach,
}: {
  onChoose?: (hint: PasskeyHint) => void
  onContinue?: () => void
  onCancel?: () => void
  cancelLabel?: string
  reach: PhoneReach
}) {
  const copy = stepsCopyFor(reach)
  const steps = onChoose ? copy.createSteps : copy.signInSteps
  return (
    <div className="ww-invite-spinner ww-phone-steps" data-testid="phone-steps">
      <div className="ww-phone-steps__hero">
        <DeviceGlyph glyph={copy.hero.glyph} />
        <p className="ww-phone-steps__hero-title">
          <WarningMark />
          {copy.hero.title}
        </p>
      </div>
      <NumberedStepRow index={1}>{steps[0]}</NumberedStepRow>
      <NumberedStepRow index={2}>{steps[1]}</NumberedStepRow>
      <p className="ww-phone-steps__caption">{copy.caption}</p>
      {onChoose &&
        copy.routes.map((route, i) =>
          i === 0 ? (
            <PrimaryGradientButton
              key={route.hint}
              title={route.label}
              testId="phone-steps-continue"
              onClick={() => onChoose(route.hint)}
            />
          ) : (
            <button
              key={route.hint}
              type="button"
              className="zkm-btn-reset zkm-pressable ww-phone-steps__alt"
              data-testid={`phone-steps-${route.hint}`}
              onClick={() => onChoose(route.hint)}
            >
              {route.label}
            </button>
          ),
        )}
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
