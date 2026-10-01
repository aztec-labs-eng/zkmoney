import { useMemo } from "react"
import { PHONE_HELP_COPY } from "@obsidion/passkey-web"
import { renderSVG } from "uqr"
import { GlassPill } from "./Chrome"
import { useCopyLink } from "./useCopyLink"

const COPY = PHONE_HELP_COPY.link

/**
 * This page handed to the visitor's phone: a QR code its camera opens in the phone's own browser,
 * and the link to copy. The address and Copy link stand even when the code can't be drawn.
 */
export function PhoneLink({
  url,
  onCopy,
  onBack,
}: {
  url: string
  onCopy: () => void
  onBack: () => void
}) {
  const copied = useCopyLink(url)
  const qr = useMemo(() => {
    try {
      return renderSVG(url, { border: 2, whiteColor: "#ffffff", blackColor: "#111111" })
    } catch {
      return undefined
    }
  }, [url])
  const inviteKept = new URL(url).searchParams.has("invite")
  return (
    <div className="lcw-result lcw-result--refusal" data-testid="phone-link">
      <h2>{COPY.title}</h2>
      <p>
        {COPY.body}
        {inviteKept && ` ${COPY.inviteKept}`}
      </p>
      {qr && (
        <div
          className="lcw-phone-link__qr"
          role="img"
          aria-label={COPY.qrLabel}
          dangerouslySetInnerHTML={{ __html: qr }}
        />
      )}
      <div className="lcw-escape">
        <div className="lcw-escape__field">
          <p className="lcw-escape__url">{url}</p>
          <GlassPill
            onClick={() => {
              onCopy()
              void copied.copyLink()
            }}
          >
            {copied.label}
          </GlassPill>
        </div>
        <p className="lcw-escape__status" aria-live="polite">
          {copied.status}
        </p>
      </div>
      <GlassPill onClick={onBack}>Back</GlassPill>
    </div>
  )
}
