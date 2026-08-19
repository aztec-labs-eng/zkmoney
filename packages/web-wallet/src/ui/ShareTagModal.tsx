import { useMemo } from "react"
import { Icon, TopNavIconButton } from "@obsidion/web-ds"
import { renderSVG } from "uqr"
import { fullTag, payMeUrl } from "../lib/payTag"
import { useCopy } from "./hooks"

/**
 * Share @tag: the QR another user scans to pay this account. `onScan` is passed on mobile only and
 * renders the "Scan instead" entry into the scanner.
 */
export function ShareTagModal({
  handle,
  onClose,
  onScan,
}: {
  handle: string
  onClose: () => void
  onScan?: () => void
}) {
  const url = payMeUrl(handle)
  const qr = useMemo(() => renderSVG(url), [url])
  // Two independent confirmations: the strip's copy icon and the "Copy @tag" button copy the same value.
  const stripCopy = useCopy()
  const buttonCopy = useCopy()

  const share = async () => {
    try {
      if (navigator.share) await navigator.share({ url })
      else await buttonCopy.copy(url)
    } catch {
      /* user dismissed the share sheet */
    }
  }

  return (
    <div className="ww-modal-overlay" onClick={onClose}>
      <div
        className="ww-modal wws-share"
        role="dialog"
        aria-label="Share @tag"
        data-testid="share-tag-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="wws-share__head">
          <div className="wws-share__titles">
            <span className="zkm-type-title-sm" style={{ fontFamily: "var(--font-display)" }}>
              Share @tag
            </span>
            <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
              Let your friend find you directly.
            </span>
          </div>
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>

        <div className="wws-share__card">
          <div
            className="wws-share__qr"
            aria-label="Your tag QR code"
            data-qr-payload={url}
            dangerouslySetInnerHTML={{ __html: qr }}
          />
          <div className="wws-share__strip">
            <span>{fullTag(handle)}</span>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable"
              aria-label="Copy tag link"
              onClick={() => void stripCopy.copy(url)}
            >
              <Icon name={stripCopy.copied ? "check" : "copy"} size={16} color="#fff" />
            </button>
          </div>
        </div>
        {stripCopy.copied && (
          <span className="wws-share__copied" role="status">
            Copied!
          </span>
        )}

        <div className="wws-share__actions">
          <button type="button" className="zkm-btn-reset zkm-pressable wws-pillbtn" onClick={share}>
            <Icon name="share" size={16} color="#fff" />
            Share
          </button>
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable wws-pillbtn"
            onClick={() => void buttonCopy.copy(url)}
          >
            {buttonCopy.copied ? "Copied!" : "Copy @tag"}
          </button>
        </div>

        {onScan && (
          <p className="wws-share__scanline">
            Searching someone?{" "}
            <button type="button" className="zkm-btn-reset" onClick={onScan}>
              <b>Scan instead</b>
            </button>
          </p>
        )}
      </div>
    </div>
  )
}
