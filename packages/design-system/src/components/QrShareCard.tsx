import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface QrShareCardProps {
  /** The code, drawn by the caller on the white tile, such as a QR with a mark in its middle. */
  code?: ReactNode
  title: string
  body: string
  /** The link under the text that shows the code full screen, as "Full screen". */
  expandLabel: string
  /** The code tile's accessible name; tapping the tile also expands it. */
  codeLabel: string
  onExpand: () => void
  /** No code yet: the tile breathes and neither control works. */
  pending?: boolean
}

/** A code beside what it is for, as New request's "Scan or share": tap the code to fill the screen. */
export function QrShareCard({
  code,
  title,
  body,
  expandLabel,
  codeLabel,
  onExpand,
  pending = false,
}: QrShareCardProps) {
  return (
    <div className="zkm-qr-card">
      <button
        type="button"
        className={`zkm-btn-reset zkm-qr-card__code${pending ? " zkm-qr-card__code--pending" : ""}`}
        aria-label={codeLabel}
        disabled={pending}
        onClick={onExpand}
      >
        {code}
      </button>
      <span className="zkm-qr-card__text">
        <span className="zkm-qr-card__title">{title}</span>
        <span className="zkm-qr-card__body">{body}</span>
        <button
          type="button"
          className="zkm-btn-reset zkm-qr-card__expand"
          disabled={pending}
          onClick={onExpand}
        >
          <Icon name="qr-code" size={14} />
          {expandLabel}
        </button>
      </span>
    </div>
  )
}
