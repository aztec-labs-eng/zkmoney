import {
  APPROVE_AGAIN_COPY,
  PHONE_STEPS_COPY,
  SIGN_IN_SHEET_COPY,
  type PasskeyHint,
  type PhoneReach,
  type StepsHero,
  createStepsFor,
  currentUserAgentInfoSync,
  mayStartLaptopCeremony,
  stepsCopyFor,
} from "@obsidion/passkey-web"
import type { ReactNode } from "react"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { TERMS_URL } from "../../lib/links"
import type { GateState } from "./ceremonyGate"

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
 * The creation sheet, mirroring the campaign's sign-up sheet so a passkey is offered the same way on
 * both fronts: what the passkey gives in two lines, what to do in the browser's prompt, and one
 * button that opens it on every route the probe found, a phone over QR or a security key. `reach`
 * is required so a new call site cannot silently show a browser the phone route it just said it
 * lacks. Only a phone's passkey is backed up: a security key keeps the only copy of what it holds,
 * so the sheet never promises a backup while it offers a key.
 */
export function PhoneSteps({
  onChoose,
  onCancel,
  cancelLabel = PHONE_STEPS_COPY.cancelLabel,
  reach,
  handle,
  details,
  disabled,
}: {
  onChoose: (hints: readonly PasskeyHint[]) => void
  onCancel?: () => void
  cancelLabel?: string
  reach: PhoneReach
  /** The tag being signed up, for the welcome; absent on a creation that names none. */
  handle?: string
  /** What the signup commits to, between the points and the button: a payment's split. */
  details?: ReactNode
  /** The button waits: what it would commit to is not priced yet, or cannot be afforded. */
  disabled?: boolean
}) {
  const hints = stepsCopyFor(reach).routes.map((route) => route.hint)
  const phone = hints.includes("hybrid")
  const lines = createStepsFor(reach, currentUserAgentInfoSync().osFamily)
  return (
    <div className="ww-invite-spinner ww-phone-steps" data-testid="phone-steps">
      <span className="ww-phone-steps__badge">
        <Icon name="key" size={28} color="#fff" />
      </span>
      <p className="ww-phone-steps__hero-title">
        {handle ? `Welcome ${handle}!` : "Set up your passkey"}
      </p>
      <ul className="ww-phone-steps__points">
        <li className="ww-phone-steps__point">
          <Icon name="key" size={20} color="var(--text-primary)" />
          <span>
            {phone
              ? "Secured with a passkey on your phone or security key. No password, no seed phrase."
              : "Secured with a passkey on your security key. No password, no seed phrase."}
          </span>
        </li>
        <li className="ww-phone-steps__point">
          <Icon name="install" size={20} color="var(--text-primary)" />
          <span>
            {phone
              ? "A phone backs it up automatically. A security key keeps the only copy, so keep it safe."
              : "Kept on your security key. Nothing to write down or remember."}
          </span>
        </li>
      </ul>
      {details}
      {lines.map((line) => (
        <p key={line} className="ww-phone-steps__hint">
          {line}
        </p>
      ))}
      <PrimaryGradientButton
        title={handle ? "Sign up with passkey" : "Continue with passkey"}
        testId="phone-steps-continue"
        // A browser below the floor is refused on every route: its one step is the update line.
        isDisabled={disabled || !mayStartLaptopCeremony(reach)}
        onClick={() => onChoose(hints)}
      />
      <p className="ww-phone-steps__legal">
        This is experimental software. Use at your own risk. By signing up you agree to the{" "}
        <a href={TERMS_URL} target="_blank" rel="noreferrer">
          Terms &amp; Conditions
        </a>
        .
      </p>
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

/**
 * The laptop sign-in sheet: one "Continue" that opens the browser's account chooser. The chooser
 * lists whatever holds the passkey — this computer's synced copy, a phone over QR, a security key —
 * and honours no routing hint, so the sheet names the action rather than promising a device.
 */
export function SignInSheet({
  onContinue,
  onCancel,
  busy = false,
  cancelLabel = SIGN_IN_SHEET_COPY.cancelLabel,
}: {
  onContinue: () => void
  onCancel?: () => void
  /** A ceremony is running: no second tap may start a competing prompt. */
  busy?: boolean
  cancelLabel?: string
}) {
  return (
    <div className="ww-invite-spinner ww-phone-steps" data-testid="sign-in-sheet">
      <p className="ww-phone-steps__hero-title">{SIGN_IN_SHEET_COPY.title}</p>
      <p className="ww-phone-steps__caption">{SIGN_IN_SHEET_COPY.subtitle}</p>
      <PrimaryGradientButton
        title={SIGN_IN_SHEET_COPY.continueLabel}
        testId="sign-in-continue"
        isLoading={busy}
        onClick={onContinue}
      />
      {onCancel && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-pill"
          data-testid="sign-in-cancel"
          onClick={onCancel}
        >
          {cancelLabel}
        </button>
      )}
    </div>
  )
}

/**
 * The one tap before a sign-in's second passkey prompt, on every device. The prompt would
 * otherwise open seconds after the last tap, which a browser may refuse; the sheet also says why
 * the passkey is asked twice.
 */
export function ApproveAgainStep({
  onContinue,
  onCancel,
  cancelLabel = APPROVE_AGAIN_COPY.cancelLabel,
}: {
  onContinue: () => void
  onCancel?: () => void
  cancelLabel?: string
}) {
  return (
    <div className="ww-invite-spinner ww-phone-steps" data-testid="approve-again">
      <div className="ww-phone-steps__hero">
        <DeviceGlyph glyph="phone" />
        <p className="ww-phone-steps__hero-title">
          <WarningMark />
          {APPROVE_AGAIN_COPY.title}
        </p>
      </div>
      <p className="ww-phone-steps__caption">{APPROVE_AGAIN_COPY.body}</p>
      <PrimaryGradientButton
        title={APPROVE_AGAIN_COPY.continueLabel}
        testId="approve-again-continue"
        onClick={onContinue}
      />
      {onCancel && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-pill"
          data-testid="approve-again-cancel"
          onClick={onCancel}
        >
          {cancelLabel}
        </button>
      )}
    </div>
  )
}

/**
 * What a screen shows while its gate holds: the "Sign in" sheet, the creation phone steps, or the
 * one tap before a sign-in's second prompt. The gate's prompt decides, so a sign-in hold hosted by a
 * creation screen still shows the "Sign in" sheet.
 */
export function GateStep({
  state,
  onCancel,
  cancelLabel,
  handle,
  details,
}: {
  state: Extract<GateState, { kind: "awaiting-action" }>
  onCancel?: () => void
  cancelLabel?: string
  /** The tag a creation signs up, for its welcome. */
  handle?: string
  /** A creation's payment split, shown on its sheet. */
  details?: ReactNode
}) {
  if (state.prompt === "approve-again") {
    return (
      <ApproveAgainStep
        onContinue={() => state.proceed()}
        onCancel={onCancel}
        cancelLabel={cancelLabel}
      />
    )
  }
  if (state.prompt === "sign-in") {
    return (
      <SignInSheet
        onContinue={() => state.proceed()}
        onCancel={onCancel}
        cancelLabel={cancelLabel}
      />
    )
  }
  // A creation's one button opens the browser's sheet on every route it can reach: no steering when
  // a phone route exists (the sheet then offers the phone over QR and a security key alike, as the
  // campaign's does), the key alone where that is all this computer reaches.
  return (
    <PhoneSteps
      onChoose={(hints) => state.proceed(hints.includes("hybrid") ? undefined : "security-key")}
      onCancel={onCancel}
      cancelLabel={cancelLabel}
      reach={state.reach}
      handle={handle}
      details={details}
    />
  )
}
