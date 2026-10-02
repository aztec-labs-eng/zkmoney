import {
  PHONE_STEPS_COPY,
  stepsCopyFor,
  type PasskeyHint,
  type PhoneReach,
} from "@obsidion/passkey-web"
import { useId } from "react"
import iconKey from "../assets/icon-key.svg"
import iconShield from "../assets/icon-shield-check.svg"
import qrPreview from "../assets/passkey-qr-preview.png"
import { PASSKEYS_DOCS_URL, TERMS_URL } from "../links"
import { GradientButton } from "./Chrome"

function InfoMark() {
  return (
    <svg viewBox="0 0 16 16" width={14} height={14} aria-hidden focusable="false">
      <path
        fillRule="evenodd"
        fill="currentColor"
        d="M8 1.25a6.75 6.75 0 1 0 0 13.5 6.75 6.75 0 0 0 0-13.5ZM8 4.4a.95.95 0 1 1 0 1.9.95.95 0 0 1 0-1.9ZM7.25 7.5h1.5v4.25h-1.5Z"
      />
    </svg>
  )
}

/** The managers and keys that work, listed above the label while it is hovered or focused. */
function SupportedPasskeys() {
  const id = useId()
  const { label, title, providers, refused } = PHONE_STEPS_COPY.supported
  return (
    <div className="lcw-phone-steps__supported">
      <button type="button" className="lcw-phone-steps__supported-label" aria-describedby={id}>
        <InfoMark />
        {label}
      </button>
      <div className="lcw-phone-steps__tip" role="tooltip" id={id}>
        <strong>{title}</strong>
        <ul>
          {providers.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
        <p>{refused}</p>
      </div>
    </div>
  )
}

/**
 * What a laptop sign-up gets before its ceremony. The words and routes come from the package, so
 * both web fronts say the same thing. The phone over QR is the button drawn over a blurred picture
 * of the browser's QR step, so the picture is not taken for the code to scan; a security key is the
 * link under the card. Each opens the browser's sheet on its own route. Where the browser reports
 * no phone route, the key is the only way, so the sheet says so and skips the preview.
 */
export function PhoneSteps({
  reach,
  onChoose,
}: {
  reach: PhoneReach
  onChoose: (hints: readonly PasskeyHint[]) => void
}) {
  const copy = stepsCopyFor(reach)
  const [route, alt] = copy.routes
  const phone = route.hint === "hybrid"
  return (
    <div
      className={phone ? "lcw-phone-steps lcw-phone-steps--phone" : "lcw-phone-steps"}
      data-testid="phone-steps"
    >
      <span className="lcw-sheet-form__badge">
        <img src={iconKey} alt="" width={32} height={32} />
      </span>
      <div className="lcw-phone-steps__heading">
        <h2 className="lcw-sheet-form__title">{copy.title}</h2>
        <p className="lcw-phone-steps__sub">{copy.subtitle}</p>
      </div>
      {phone ? (
        <div className="lcw-phone-steps__preview">
          <div className="lcw-phone-steps__shot">
            <span className="lcw-phone-steps__crop">
              <img src={qrPreview} alt="" width={304} height={333} />
            </span>
            <button
              type="button"
              className="lcw-phone-steps__show"
              onClick={() => onChoose([route.hint])}
            >
              <span className="lcw-phone-steps__pill">{route.label}</span>
            </button>
          </div>
          <div className="lcw-phone-steps__why">
            <p className="lcw-phone-steps__why-title">
              <img src={iconShield} alt="" width={16} height={16} />
              {PHONE_STEPS_COPY.why.title}
            </p>
            <p className="lcw-phone-steps__why-body">
              {PHONE_STEPS_COPY.why.body}{" "}
              <a href={PASSKEYS_DOCS_URL} target="_blank" rel="noreferrer">
                {PHONE_STEPS_COPY.why.link}
              </a>
              .
            </p>
            <SupportedPasskeys />
          </div>
        </div>
      ) : (
        <>
          <p className="lcw-phone-steps__hint">
            {PHONE_STEPS_COPY.noPhone.note} {PHONE_STEPS_COPY.noPhone.keys}
          </p>
          <GradientButton
            onClick={() => onChoose([route.hint])}
            className="lcw-phone-steps__continue"
          >
            {route.label}
          </GradientButton>
        </>
      )}
      {alt && (
        <button type="button" className="lcw-phone-steps__alt" onClick={() => onChoose([alt.hint])}>
          {alt.label}
        </button>
      )}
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
