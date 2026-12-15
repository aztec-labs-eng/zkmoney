import type { ReactNode } from "react"
import { fmtNodes } from "../../lib/fmt"
import { GradientInitialAvatar, TopNavIconButton, avatarColors } from "@obsidion/web-ds"

/** Back + close + avatar header shared by the pay modal and the activity tx detail sheet. */
export function PayModalChrome({
  title,
  subtitle,
  onClose,
  onBack,
  avatar,
  name,
  colorKey,
  onAvatar,
  avatarLabel,
}: {
  title: ReactNode
  subtitle: ReactNode
  onClose: () => void
  onBack?: () => void
  avatar?: ReactNode
  name?: string
  /** What the avatar's colors are drawn from, such as a contact's tag; the name by default. */
  colorKey?: string
  /** Makes the avatar a button, named `avatarLabel`. */
  onAvatar?: () => void
  avatarLabel?: string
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
            <GradientInitialAvatar name={name} colors={avatarColors(colorKey ?? name)} size={52} />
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

/** A pay sheet's title, its payee's name a button that opens their chat. */
export function PayeeTitle({
  template,
  name,
  onOpen,
}: {
  /** The title, with `{name}` where the payee's name goes. */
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

/** A sheet's avatar, title and handle, centered; the avatar is a button when `onAvatar` is set. */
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
