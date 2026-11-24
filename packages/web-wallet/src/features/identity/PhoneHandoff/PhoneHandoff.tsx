import { useId, useRef, useState } from "react"
import {
  OPEN_IN_BROWSER_COPY as COPY,
  PHONE_HELP_COPY,
  type PhoneReach,
} from "@obsidion/passkey-web"
import { Icon } from "@obsidion/web-ds"
import words from "@obsidion/wallet-features/identity/PhoneHandoff/PhoneHandoff.copy"
import { phoneLinkUrl } from "../../../lib/trafficSource"
import { useCopy } from "../../../ui/hooks"
import { StyledQr } from "../../../ui/StyledQr"
import { useDomEffect } from "../../../ui/useDomEffect"
import { inboundInvite } from "../../invite/inboundInvite"
import { phoneHandoffTapped } from "../phoneHandoffTelemetry"
import styles from "./PhoneHandoff.module.css"

const { noPhone, link } = PHONE_HELP_COPY

/**
 * The card that leads the sign-up sheet a closed prompt re-opens: sign up on the phone instead, and
 * what that means for this computer, which `reach` says can or can't reach a phone. Show QR code
 * opens a code the phone's camera reads, and the link to copy, both marked `via=phone_link` and
 * carrying the invite the visit landed with, then moves focus to Copy link, described by the lines
 * above it.
 */
export function PhoneHandoff({ reach }: { reach: PhoneReach }) {
  const [invite] = useState(() => inboundInvite())
  const [url] = useState(() => phoneLinkUrl(invite))
  const [open, setOpen] = useState(false)
  const id = useId()
  const copyButton = useRef<HTMLButtonElement>(null)
  const { copied, failed: copyFailed, copy } = useCopy()
  useDomEffect(() => {
    if (open) copyButton.current?.focus()
  }, [open])

  const copyLink = () => {
    phoneHandoffTapped("copy_link")
    void copy(url)
  }

  return (
    <section className={styles.card} data-testid="phone-handoff" aria-label={noPhone.title}>
      <div className={styles.head}>
        <span className={styles.icon}>
          <Icon name="qr-code" size={18} />
        </span>
        <div className={styles.text}>
          <b>{noPhone.title}</b>
          <small>{reach === "no-hybrid" ? words.noHybridBody : words.body}</small>
        </div>
      </div>
      {open ? (
        <div className={styles.link} data-testid="phone-handoff-link">
          <span className={styles.qr}>
            <StyledQr value={url} size={168} label={words.qrLabel} />
          </span>
          <p id={`${id}-hint`} className={styles.hint}>
            {link.body}
          </p>
          {invite && (
            <p id={`${id}-invite`} className={styles.hint}>
              {link.inviteKept}
            </p>
          )}
          <p className={styles.url} data-testid="phone-handoff-url">
            {url}
          </p>
          <button
            ref={copyButton}
            type="button"
            aria-describedby={invite ? `${id}-hint ${id}-invite` : `${id}-hint`}
            className="zkm-btn-reset zkm-pressable ww-invite-pill"
            data-testid="phone-handoff-copy"
            onClick={copyLink}
          >
            {copied ? COPY.copied : COPY.copyLink}
          </button>
          <p className={styles.hint} aria-live="polite">
            {copied ? COPY.copiedStatus : copyFailed ? words.copyFailed : ""}
          </p>
        </div>
      ) : (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-pill"
          data-testid="phone-handoff-show"
          onClick={() => {
            phoneHandoffTapped("phone_link")
            setOpen(true)
          }}
        >
          {words.show}
        </button>
      )}
    </section>
  )
}
