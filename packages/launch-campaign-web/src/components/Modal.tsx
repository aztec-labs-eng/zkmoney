import { useEffect, useRef, type ReactNode } from "react"

export function CloseButton({ onClick, className }: { onClick: () => void; className?: string }) {
  return (
    <button
      className={"lcw-close" + (className ? ` ${className}` : "")}
      onClick={onClick}
      aria-label="Close"
    >
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
        <path
          d="M1 1l10 10M11 1L1 11"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
    </button>
  )
}

export function BackButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button className="lcw-close lcw-back" onClick={onClick} disabled={disabled} aria-label="Back">
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
        <path
          d="M7.5 2 4 6l3.5 4"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          fill="none"
        />
      </svg>
    </button>
  )
}

/**
 * Centered 500px sheet over a dimming overlay; every sub-flow renders inside one of these.
 * With onClose set, Escape and clicking the overlay also dismiss; without it the sheet is
 * uncloseable (signing, error, claimed steps steer through their own buttons).
 */
export function Modal({
  onClose,
  children,
  className,
}: {
  onClose?: () => void
  children: ReactNode
  className?: string
}) {
  // A click only counts as an overlay click if the press also started there; otherwise
  // dragging out of an input (text selection) would dismiss the sheet.
  const pressedOverlay = useRef(false)

  useEffect(() => {
    if (!onClose) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [onClose])

  // The screen scrolls now, so hold it still while a sheet is over it.
  useEffect(() => {
    const root = document.documentElement
    const previous = root.style.overflow
    root.style.overflow = "hidden"
    return () => {
      root.style.overflow = previous
    }
  }, [])

  return (
    <div
      className="lcw-overlay"
      role="dialog"
      aria-modal="true"
      onPointerDown={(e) => {
        pressedOverlay.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (onClose && pressedOverlay.current && e.target === e.currentTarget) onClose()
      }}
    >
      <div className={"lcw-sheet" + (className ? ` ${className}` : "")}>
        {children}
        {onClose && <CloseButton onClick={onClose} className="lcw-sheet__close" />}
      </div>
    </div>
  )
}

/** Informational privacy banner pinned to the top of the verify sheets. */
export function PrivacyBanner() {
  return (
    <div className="lcw-privacy">
      <svg
        className="lcw-privacy__shield"
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="#56e79d"
        aria-hidden
      >
        <path d="M12 1l8.22 1.83a1 1 0 0 1 .78.97v9.99a6 6 0 0 1-2.67 4.99L12 23l-6.33-4.22A6 6 0 0 1 3 13.79V3.8a1 1 0 0 1 .78-.97L12 1Zm4.45 7.4-5.36 5.36-2.83-2.83-1.41 1.41 4.24 4.25 6.78-6.78-1.42-1.41Z" />
      </svg>
      <p className="lcw-privacy__text">
        Your wallet address remains only on your device.
        <br />
        We cannot access it or connect it to your tag.
      </p>
    </div>
  )
}

export function Spinner({ size = 40 }: { size?: number }) {
  return <span className="lcw-spinner" style={{ width: size, height: size }} aria-label="Loading" />
}
