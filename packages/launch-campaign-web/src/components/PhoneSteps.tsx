import { stepsCopyFor, type PasskeyHint, type PhoneReach } from "@obsidion/passkey-web"
import iconKey from "../assets/icon-key.svg"
import iconShield from "../assets/icon-shield-check.svg"
import qrPreview from "../assets/passkey-qr-preview.png"
import { TERMS_URL } from "../links"
import { GradientButton } from "./Chrome"

/**
 * What a laptop sign-up gets before its ceremony. The routes come from the package, so both web
 * fronts offer the same ones: the phone over QR is the button and a security key the link under
 * it, and each opens the browser's sheet on its own route. A preview of the QR step says what the
 * next screen is for before it appears. Where the browser reports no phone route, the key is the
 * only way, so the sheet says so and skips the preview.
 */
export function PhoneSteps({
  reach,
  onChoose,
}: {
  reach: PhoneReach
  onChoose: (hints: readonly PasskeyHint[]) => void
}) {
  const hints = stepsCopyFor(reach).routes.map((route) => route.hint)
  const phone = hints.includes("hybrid")
  return (
    <div className="lcw-phone-steps" data-testid="phone-steps">
      <span className="lcw-sheet-form__badge">
        <img src={iconKey} alt="" width={32} height={32} />
      </span>
      <div className="lcw-phone-steps__heading">
        <h2 className="lcw-sheet-form__title">
          {phone
            ? "Create account by saving a passkey on your phone"
            : "Create account with your security key"}
        </h2>
        <p className="lcw-phone-steps__sub">One-time setup. About 20 seconds.</p>
      </div>
      {phone ? (
        <div className="lcw-phone-steps__preview">
          <figure className="lcw-phone-steps__shot">
            <span className="lcw-phone-steps__crop">
              <img src={qrPreview} alt="The QR code your browser shows" width={304} height={333} />
            </span>
            <figcaption className="lcw-phone-steps__label">What you should see next</figcaption>
          </figure>
          <div className="lcw-phone-steps__why">
            <p className="lcw-phone-steps__why-title">
              <img src={iconShield} alt="" width={16} height={16} />
              Why use the phone?
            </p>
            <p className="lcw-phone-steps__why-body">
              Saving the key on your phone is safer, and keeps it in sync across your devices.
            </p>
          </div>
        </div>
      ) : (
        <p className="lcw-phone-steps__hint">
          The passkey is saved on your security key, which keeps the only copy. Keep it safe.
        </p>
      )}
      <GradientButton
        onClick={() => onChoose([phone ? "hybrid" : "security-key"])}
        className="lcw-phone-steps__continue"
      >
        {phone ? "Create account using my phone" : "Create account with my security key"}
      </GradientButton>
      {phone && (
        <button
          type="button"
          className="lcw-phone-steps__alt"
          onClick={() => onChoose(["security-key"])}
        >
          Have a security key? Use it instead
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
