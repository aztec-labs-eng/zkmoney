import type { ReactNode } from "react"
import { fmtNodes } from "../../lib/fmt"
import { GradientInitialAvatar, TopNavIconButton } from "@obsidion/web-ds"

export function PayModalChrome({
  title,
  subtitle,
  onClose,
  onBack,
  avatar,
  name,
  onAvatar,
  avatarLabel,
  saved = true,
}: {
  title: ReactNode
  subtitle: ReactNode
  onClose: () => void
  onBack?: () => void
  avatar?: ReactNode
  name?: string
  onAvatar?: () => void
  avatarLabel?: string
  saved?: boolean
}) {
  return (
    <>
      {onBack && (
        <div className="ww-pay__back">
          <TopNavIconButton variant="sheet" icon="arrow-left" ariaLabel="Back" onClick={onBack} />
        </div>
      )}
      <div className="ww-pay__close">
        <TopNavIconButton variant="sheet" icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      <PayHead
        avatar={
          avatar ??
          (name ? (
            <GradientInitialAvatar name={name} size={52} tone={saved ? "friend" : "other"} />
          ) : null)
        }
        title={title}
        subtitle={subtitle}
        onAvatar={onAvatar}
        avatarLabel={avatarLabel}
      />
    </>
  )
}

export function PayeeTitle({
  template,
  name,
  onOpen,
}: {
  template: "Pay {name}"
  name: string
  onOpen: () => void
}) {
  return fmtNodes(template, {
    name: (
      <button type="button" className="zkm-btn-reset ww-pay__name" onClick={onOpen}>
        {name}
      </button>
    ),
  })
}

function PayHead({
  avatar,
  title,
  subtitle,
  onAvatar,
  avatarLabel,
}: {
  avatar: ReactNode
  title: ReactNode
  subtitle: ReactNode
  onAvatar?: () => void
  avatarLabel?: string
}) {
  return (
    <div className="ww-pay__head">
      {avatar &&
        (onAvatar ? (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-pay__avatar"
            aria-label={avatarLabel}
            onClick={onAvatar}
          >
            {avatar}
          </button>
        ) : (
          avatar
        ))}
      <span className="ww-pay__title">{title}</span>
      <span className="ww-pay__handle">{subtitle}</span>
    </div>
  )
}
