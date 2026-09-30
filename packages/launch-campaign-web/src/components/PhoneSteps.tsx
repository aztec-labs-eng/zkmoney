import {
  createStepsFor,
  currentUserAgentInfoSync,
  stepsCopyFor,
  type PasskeyHint,
  type PhoneReach,
} from "@obsidion/passkey-web"
import iconKey from "../assets/icon-key.svg"
import { TERMS_URL } from "../links"
import { GradientButton } from "./Chrome"

/** The copies glyph beside the second point. */
function CopiesGlyph() {
  return (
    <svg viewBox="0 0 24 24" role="img" aria-hidden focusable="false">
      <path
        d="M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M12 3v11m0 0-3.5-3.5M12 14l3.5-3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * What a laptop sign-up gets before its ceremony: the passkey in two lines, what to do in the
 * browser's prompt, and one button that opens it on every route the probe found, a phone over QR or
 * a security key. The routes and the lines come from the package, so both web fronts say the same
 * thing. Only a phone's passkey is backed up: a security key keeps the only copy of what it holds,
 * so the sheet never promises a backup while it offers a key.
 */
export function PhoneSteps({
  handle,
  reach,
  onChoose,
}: {
  handle: string
  reach: PhoneReach
  onChoose: (hints: readonly PasskeyHint[]) => void
}) {
  const hints = stepsCopyFor(reach).routes.map((route) => route.hint)
  const phone = hints.includes("hybrid")
  const lines = createStepsFor(reach, currentUserAgentInfoSync().osFamily)
  return (
    <div className="lcw-phone-steps" data-testid="phone-steps">
      <span className="lcw-sheet-form__badge">
        <img src={iconKey} alt="" width={32} height={32} />
      </span>
      <h2 className="lcw-sheet-form__title">Welcome {handle}!</h2>
      <ul className="lcw-phone-steps__points">
        <li className="lcw-phone-steps__point">
          <img src={iconKey} alt="" />
          <span>
            {phone
              ? "Secured with a passkey on your phone or security key. No password, no seed phrase."
              : "Secured with a passkey on your security key. No password, no seed phrase."}
          </span>
        </li>
        <li className="lcw-phone-steps__point">
          <CopiesGlyph />
          <span>
            {phone
              ? "A phone backs it up automatically. A security key keeps the only copy, so keep it safe."
              : "Kept on your security key. Nothing to write down or remember."}
          </span>
        </li>
      </ul>
      {lines.map((line) => (
        <p key={line} className="lcw-phone-steps__hint">
          {line}
        </p>
      ))}
      <GradientButton onClick={() => onChoose(hints)} className="lcw-phone-steps__continue">
        Sign up with passkey
      </GradientButton>
      <p className="lcw-phone-steps__legal">
        This is experimental software. Use at your own risk. By signing up you agree to the{" "}
        <a href={TERMS_URL} target="_blank" rel="noreferrer">
          Terms &amp; Conditions
        </a>
        .
      </p>
    </div>
  )
}
