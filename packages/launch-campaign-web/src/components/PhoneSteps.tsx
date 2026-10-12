import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import {
  PHONE_HELP_COPY,
  PHONE_STEPS_COPY,
  currentUserAgentInfoSync,
  extensionAnswersPasskeys,
  stepsCopyFor,
  type PasskeyHint,
  type PhoneReach,
} from "@obsidion/passkey-web"
import iconAlert from "../assets/icon-alert-triangle.svg"
import iconKey from "../assets/icon-key.svg"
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

function CheckMark() {
  return (
    <svg viewBox="0 0 16 16" width={14} height={14} aria-hidden focusable="false">
      <circle cx="8" cy="8" r="6.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M5 8.2l2 2 4-4.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * The managers and key that work, behind a label under the QR button. The tooltip opens above the
 * preview on hover or keyboard focus, and a click pins it for a touch screen.
 */
function SupportedPasskeys() {
  const { label, title, providers, refused } = PHONE_STEPS_COPY.supported
  const id = useId()
  const [pinned, setPinned] = useState(false)
  return (
    <div className="lcw-phone-steps__tiprow" data-testid="phone-steps-supported">
      <button
        type="button"
        className="lcw-phone-steps__tiprow-label"
        aria-describedby={id}
        aria-expanded={pinned}
        onClick={() => setPinned((open) => !open)}
        onBlur={() => setPinned(false)}
      >
        <InfoMark />
        {label}
      </button>
      <div className="lcw-phone-steps__tip" role="tooltip" id={id}>
        <strong>{title}</strong>
        <ul>
          {providers.map((name) => (
            <li key={name}>
              <CheckMark />
              {name}
            </li>
          ))}
        </ul>
        <p>{refused}</p>
      </div>
    </div>
  )
}

/** One sentence the user acts on in the browser's prompt, shown only where it applies. */
function StepsNote({ testId, children }: { testId: string; children: string }) {
  return (
    <p className="lcw-phone-steps__note" data-testid={testId}>
      <InfoMark />
      {children}
    </p>
  )
}

/** The gold box on the security-key sheet: what the key means for the wallet. Announced when it appears. */
function PasskeyWarn({ children }: { children: ReactNode }) {
  return (
    <div className="lcw-passkey-warn" role="alert">
      <img src={iconAlert} alt="" width={16} height={16} />
      <div className="lcw-passkey-warn__body">{children}</div>
    </div>
  )
}

/**
 * What a laptop sign-up gets before its ceremony. The words and routes come from the package, so
 * both web fronts say the same thing. The phone variant: the button drawn over a blurred picture of
 * the browser's QR step, so the picture is not taken for the code to scan, a label whose tooltip
 * lists the passkeys that work, and a link that swaps the sheet to its key variant. The key variant: what a key
 * means for the wallet, the button that opens the browser's sheet on the key, and a way back. Only
 * the two buttons open the browser's sheet. Where the browser reports no phone route the key
 * variant is all there is, with no way back. `keyFirst` opens on the key variant: the help card's
 * key link lands here.
 */
export function PhoneSteps({
  reach,
  onChoose,
  keyFirst = false,
}: {
  reach: PhoneReach
  onChoose: (hints: readonly PasskeyHint[]) => void
  keyFirst?: boolean
}) {
  const [keyPicked, setKeyPicked] = useState(keyFirst)
  const root = useRef<HTMLDivElement>(null)
  const swapped = useRef(keyFirst)
  // A swap removes the control that had focus; the variant's primary button takes it.
  useEffect(() => {
    if (!swapped.current) return
    swapped.current = false
    root.current?.querySelector<HTMLElement>(".lcw-phone-steps__primary")?.focus()
  }, [keyPicked])
  const pick = (key: boolean) => {
    swapped.current = true
    setKeyPicked(key)
  }
  const reachCopy = stepsCopyFor(reach)
  const keyOnly = reachCopy === PHONE_STEPS_COPY.noPhone
  const copy = keyPicked ? PHONE_STEPS_COPY.noPhone : reachCopy
  const [route, alt] = copy.routes
  const phone = route.hint === "hybrid"
  const extension = extensionAnswersPasskeys("create")
  const windows = currentUserAgentInfoSync().osFamily === "windows"
  return (
    <div
      ref={root}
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
              className="lcw-phone-steps__show lcw-phone-steps__primary"
              onClick={() => onChoose([route.hint])}
            >
              <span className="lcw-phone-steps__pill">{route.label}</span>
            </button>
          </div>
          {windows && <StepsNote testId="phone-steps-windows">{PHONE_HELP_COPY.windows}</StepsNote>}
          {extension && (
            <StepsNote testId="phone-steps-extension">{PHONE_STEPS_COPY.extension}</StepsNote>
          )}
          <div className="lcw-phone-steps__facts">
            <SupportedPasskeys />
            <a
              className="lcw-phone-steps__docs"
              href={PASSKEYS_DOCS_URL}
              target="_blank"
              rel="noreferrer"
            >
              {PHONE_STEPS_COPY.docsLink}
            </a>
          </div>
        </div>
      ) : (
        <>
          <PasskeyWarn>
            <p>{PHONE_STEPS_COPY.noPhone.note}</p>
            <p>{PHONE_STEPS_COPY.noPhone.models}</p>
          </PasskeyWarn>
          {extension && (
            <StepsNote testId="phone-steps-extension">{PHONE_STEPS_COPY.extension}</StepsNote>
          )}
          <GradientButton
            onClick={() => onChoose([route.hint])}
            className="lcw-phone-steps__continue lcw-phone-steps__primary"
          >
            {route.label}
          </GradientButton>
        </>
      )}
      {alt && (
        <button type="button" className="lcw-phone-steps__alt" onClick={() => pick(true)}>
          {alt.label}
        </button>
      )}
      {keyPicked && !keyOnly && (
        <button type="button" className="lcw-phone-steps__alt" onClick={() => pick(false)}>
          {PHONE_STEPS_COPY.noPhone.back}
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
