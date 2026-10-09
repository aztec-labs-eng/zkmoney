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

/** A label under the reason for the phone; its tooltip opens above the card while hovered or focused. */
function TipRow({
  mark,
  label,
  gold,
  testId,
  children,
}: {
  mark: ReactNode
  label: string
  /** A warning row: gold, as the warn box is. */
  gold?: boolean
  testId?: string
  children: ReactNode
}) {
  const id = useId()
  return (
    <div className="lcw-phone-steps__tiprow" data-testid={testId}>
      <button
        type="button"
        className={
          gold
            ? "lcw-phone-steps__tiprow-label lcw-phone-steps__tiprow-label--gold"
            : "lcw-phone-steps__tiprow-label"
        }
        aria-describedby={id}
      >
        {mark}
        {label}
      </button>
      <div className="lcw-phone-steps__tip" role="tooltip" id={id}>
        {children}
      </div>
    </div>
  )
}

/** The managers and keys that work. */
function SupportedPasskeys() {
  const { label, title, providers, refused } = PHONE_STEPS_COPY.supported
  return (
    <TipRow mark={<InfoMark />} label={label}>
      <strong>{title}</strong>
      <ul>
        {providers.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
      <p>{refused}</p>
    </TipRow>
  )
}

/** Why the passkey is the only way in, for a synced passkey and for a key. */
function PasskeyLoss() {
  const { label, title, body } = PHONE_STEPS_COPY.loss
  return (
    <TipRow gold mark={<img src={iconAlert} alt="" width={14} height={14} />} label={label}>
      <strong>{title}</strong>
      {body.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </TipRow>
  )
}

/** What to pick when this computer offers to save the passkey: an extension's pop-up, Windows Hello. */
function ThisComputer({ extension, windows }: { extension: boolean; windows: boolean }) {
  const { label, title, extension: lines, refused } = PHONE_STEPS_COPY.thisComputer
  return (
    <TipRow
      gold
      testId="phone-steps-this-computer"
      mark={<img src={iconAlert} alt="" width={14} height={14} />}
      label={label}
    >
      <strong>{title}</strong>
      {extension && lines.map((line) => <p key={line}>{line}</p>)}
      {windows && <p>{PHONE_HELP_COPY.windows}</p>}
      <p>{refused}</p>
    </TipRow>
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

/** The gold box on a sign-up step: what losing the passkey, or the key, means. */
export function PasskeyWarn({
  alert,
  testId,
  children,
}: {
  /** Announced to assistive technology when it appears. */
  alert?: boolean
  testId?: string
  children: ReactNode
}) {
  return (
    <div className="lcw-passkey-warn" role={alert ? "alert" : undefined} data-testid={testId}>
      <img src={iconAlert} alt="" width={16} height={16} />
      <div className="lcw-passkey-warn__body">{children}</div>
    </div>
  )
}

/**
 * What a laptop sign-up gets before its ceremony. The words and routes come from the package, so
 * both web fronts say the same thing. The phone variant: the button drawn over a blurred picture of
 * the browser's QR step, so the picture is not taken for the code to scan, and under the card a link
 * that swaps the sheet to its key variant. The key variant: what a key means for the wallet, the
 * button that opens the browser's sheet on the key, and a way back. Only the two buttons open the
 * browser's sheet. Where the browser reports no phone route the key variant is all there is, with
 * no way back. `keyFirst` opens on the key variant: the help card's key link lands here.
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
          {/* The Windows line shows twice: under the button here, and in the card's tooltip below. */}
          {windows && (
            <StepsNote testId="phone-steps-windows-under-button">
              {PHONE_HELP_COPY.windows}
            </StepsNote>
          )}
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
            <PasskeyLoss />
            {(extension || windows) && <ThisComputer extension={extension} windows={windows} />}
          </div>
        </div>
      ) : (
        <>
          <PasskeyWarn alert>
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
