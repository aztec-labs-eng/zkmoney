import { useId, useRef } from "react"
import { OPEN_IN_BROWSER_COPY as COPY, PHONE_HELP_COPY } from "@obsidion/passkey-web"
import words from "@obsidion/wallet-features/identity/PhoneLink/PhoneLink.copy"
import { useAnalytics } from "../../../lib/analytics"
import { useSession } from "../../../session/session"
import { phoneHandoffTapped } from "../../../telemetry/phoneHandoffTelemetry"
import { useCopy } from "../../parts/hooks"
import { StyledQr } from "../../parts/StyledQr"
import { useDomEffect } from "../../parts/useDomEffect"
import type { PhoneLinkTarget } from "./phoneLinkFor"
import styles from "./PhoneLink.module.css"

const { link } = PHONE_HELP_COPY

/**
 * What the sign-up sheet's phone option opens where this computer can't reach a phone: a code the
 * phone's camera reads and the address to copy, both opening `target` there, with a line for what
 * it carries. Copy link takes the focus as the panel opens, described by the lines above it. Back
 * returns to the sheet's options.
 */
export function PhoneLink({ target, onBack }: { target: PhoneLinkTarget; onBack: () => void }) {
  const { url, keeps } = target
  const id = useId()
  const analytics = useAnalytics()
  const copyButton = useRef<HTMLButtonElement>(null)
  const { copied, failed, copy } = useCopy(useSession().page)
  useDomEffect(() => {
    copyButton.current?.focus()
  }, [])

  return (
    <section className={styles.panel} data-testid="phone-link" aria-labelledby={`${id}-title`}>
      <b id={`${id}-title`} className={styles.title}>
        {link.title}
      </b>
      <span className={styles.qr}>
        <StyledQr value={url} size={168} label={link.qrLabel} />
      </span>
      <p id={`${id}-hint`} className={styles.hint}>
        {link.body}
      </p>
      {keeps && (
        <p id={`${id}-keeps`} className={styles.hint} data-testid="phone-link-keeps">
          {keeps === "invite" ? link.inviteKept : words.paylinkKept}
        </p>
      )}
      <p className={styles.url} data-testid="phone-link-url">
        {url}
      </p>
      <button
        ref={copyButton}
        type="button"
        aria-describedby={keeps ? `${id}-hint ${id}-keeps` : `${id}-hint`}
        className="zkm-btn-reset zkm-pressable ww-invite-pill"
        data-testid="phone-link-copy"
        onClick={() => {
          phoneHandoffTapped(analytics, "copy_link")
          void copy(url)
        }}
      >
        {copied ? COPY.copied : COPY.copyLink}
      </button>
      <p className={styles.hint} aria-live="polite">
        {copied ? COPY.copiedStatus : failed ? words.copyFailed : ""}
      </p>
      <button
        type="button"
        className="zkm-btn-reset ww-invite__link"
        data-testid="phone-link-back"
        onClick={() => {
          phoneHandoffTapped(analytics, "back")
          onBack()
        }}
      >
        {words.back}
      </button>
    </section>
  )
}
