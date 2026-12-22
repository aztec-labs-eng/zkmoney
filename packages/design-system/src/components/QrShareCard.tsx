import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface QrShareCardProps {
  code?: ReactNode
  title: string
  body: string
  expandLabel: string
  codeLabel: string
  onExpand: () => void
  shareLabel?: string
  onShare?: () => void
  pending?: boolean
}

export function QrShareCard({
  code,
  title,
  body,
  expandLabel,
  codeLabel,
  onExpand,
  shareLabel,
  onShare,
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
        <span className="zkm-qr-card__links">
          <button
            type="button"
            className="zkm-btn-reset zkm-qr-card__expand"
            disabled={pending}
            onClick={onExpand}
          >
            <Icon name="qr-code" size={14} />
            {expandLabel}
          </button>
          {shareLabel && onShare && (
            <button
              type="button"
              className="zkm-btn-reset zkm-qr-card__expand"
              disabled={pending}
              onClick={onShare}
            >
              <Icon name="arrow-square-out" size={14} />
              {shareLabel}
            </button>
          )}
        </span>
      </span>
    </div>
  )
}
