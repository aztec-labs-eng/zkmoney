import type { ReactNode } from "react"
import { verify } from "../copy"
import shieldCheck from "../assets/icons/shield-check.svg"

/** Dimmed overlay + centered #212121 sheet, the shared chrome for every campaign modal. */
export function ModalShell({
  children,
  onClose,
  banner = false,
  onBannerClose,
  className,
}: {
  children: ReactNode
  /** Close (X) top-right; omit for blocking modals (already-claimed). */
  onClose?: () => void
  /** Show the dismissible privacy banner strip (verify flows). */
  banner?: boolean
  onBannerClose?: () => void
  className?: string
}) {
  return (
    <div className="lc-overlay" role="dialog" aria-modal="true">
      <div className={["lc-sheet", banner ? "lc-sheet--banner" : "", className].filter(Boolean).join(" ")}>
        {banner && (
          <div className="lc-privacy-banner">
            <img src={shieldCheck} alt="" width={24} height={24} />
            <p>
              {verify.privacyBanner.split("\n").map((line, i) => (
                <span key={i}>
                  {line}
                  <br />
                </span>
              ))}
            </p>
            {onBannerClose && <CircleButton label="Dismiss privacy note" onClick={onBannerClose} glyph="×" />}
          </div>
        )}
        {onClose && <CircleButton className="lc-sheet__close" label="Close" onClick={onClose} glyph="×" />}
        {children}
      </div>
    </div>
  )
}

export function CircleButton({
  label,
  onClick,
  glyph,
  className,
}: {
  label: string
  onClick: () => void
  glyph: ReactNode
  className?: string
}) {
  return (
    <button type="button" className={["lc-circle-btn", className].filter(Boolean).join(" ")} aria-label={label} onClick={onClick}>
      {glyph}
    </button>
  )
}

/** Back chevron (‹) used by the wallet picker and the email sub-view. */
export function BackButton({ onClick, className }: { onClick: () => void; className?: string }) {
  return <CircleButton className={className} label="Back" onClick={onClick} glyph="‹" />
}
