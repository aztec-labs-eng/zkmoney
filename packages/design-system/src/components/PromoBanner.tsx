import { Icon } from "./Icon"

export interface PromoBannerProps {
  icon?: string
  title: string
  ctaLabel: string
  onCta?: () => void
  onDismiss?: () => void
  className?: string
}

export function PromoBanner({
  icon = "gift",
  title,
  ctaLabel,
  onCta,
  onDismiss,
  className,
}: PromoBannerProps) {
  return (
    <div className={["zkm-promo", className].filter(Boolean).join(" ")}>
      <div className="zkm-promo__body">
        <span className="zkm-promo__icon">
          <Icon name={icon} size={16} color="#fff" />
        </span>
        <span className="zkm-promo__title">{title}</span>
        {onDismiss && (
          <button
            type="button"
            className="zkm-btn-reset zkm-promo__dismiss"
            onClick={onDismiss}
            aria-label="Dismiss"
          >
            <Icon name="x" size={12} strokeWidth={2.5} />
          </button>
        )}
      </div>
      <button type="button" className="zkm-btn-reset zkm-promo__cta" onClick={onCta}>
        <span>{ctaLabel}</span>
        <Icon name="chevron-right" size={12} />
      </button>
    </div>
  )
}
