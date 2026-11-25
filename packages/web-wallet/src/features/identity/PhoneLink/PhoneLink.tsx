import { useId, useRef, useState } from "react"
import { OPEN_IN_BROWSER_COPY as COPY, PHONE_HELP_COPY } from "@obsidion/passkey-web"
import words from "@obsidion/wallet-features/identity/PhoneLink/PhoneLink.copy"
import { withLandingSource } from "../../../lib/trafficSource"
import { useCopy } from "../../../ui/hooks"
import { StyledQr } from "../../../ui/StyledQr"
import { useDomEffect } from "../../../ui/useDomEffect"
import styles from "./PhoneLink.module.css"

const { link } = PHONE_HELP_COPY

/** The wallet's address for the phone, with the invite this visit landed with for its inviter. */
function phoneLinkUrl(invite?: string): string {
  const query = invite ? `?${new URLSearchParams({ invite })}` : ""
  return withLandingSource(`${window.location.origin}/${query}`)
}

/**
 * What the sign-up sheet's phone option opens where this computer can't reach a phone: a code the
 * phone's camera reads and the link to copy, both opening zk.money there with the invite this
 * visit landed with. Copy link takes the focus as the panel opens, described by the lines above
 * it. Back returns to the sheet's options.
 */
export function PhoneLink({ invite, onBack }: { invite?: string; onBack: () => void }) {
  const [url] = useState(() => phoneLinkUrl(invite))
  const id = useId()
  const copyButton = useRef<HTMLButtonElement>(null)
  const { copied, failed, copy } = useCopy()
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
      {invite && (
        <p id={`${id}-invite`} className={styles.hint}>
          {link.inviteKept}
        </p>
      )}
      <p className={styles.url} data-testid="phone-link-url">
        {url}
      </p>
      <button
        ref={copyButton}
        type="button"
        aria-describedby={invite ? `${id}-hint ${id}-invite` : `${id}-hint`}
        className="zkm-btn-reset zkm-pressable ww-invite-pill"
        data-testid="phone-link-copy"
        onClick={() => void copy(url)}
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
        onClick={onBack}
      >
        {words.back}
      </button>
    </section>
  )
}
