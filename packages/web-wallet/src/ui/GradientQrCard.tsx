import { Icon } from "@obsidion/web-ds"
import { renderSVG } from "uqr"

/** White-on-gradient QR over a copyable label band — the app's standard share card. */
export function GradientQrCard({
  payload,
  label,
  ariaLabel,
  copied,
  onCopy,
}: {
  payload: string
  label: string
  ariaLabel: string
  copied: boolean
  onCopy: () => void
}) {
  return (
    <div className="ww-qr-card">
      <div
        aria-label={ariaLabel}
        className="ww-qr-card__code"
        dangerouslySetInnerHTML={{
          __html: renderSVG(payload, { whiteColor: "transparent", blackColor: "#fff" }),
        }}
      />
      <button type="button" className="zkm-btn-reset ww-qr-card__label" onClick={onCopy}>
        <span>{label}</span>
        <Icon name={copied ? "check" : "copy"} size={16} />
      </button>
    </div>
  )
}
