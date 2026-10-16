import type { ReactNode } from "react"
import { GradientInitialAvatar, TopNavIconButton, avatarColors } from "@obsidion/web-ds"

/** Shared payment-sheet header with configurable title and subtitle emphasis. */
export function PayModalChrome({
  title,
  subtitle,
  note,
  onClose,
  onBack,
  avatar,
  name,
  emphasis = "title",
}: {
  title: string
  subtitle: ReactNode
  note?: ReactNode
  onClose: () => void
  onBack?: () => void
  avatar?: ReactNode
  name?: string
  emphasis?: "title" | "subtitle" | "none"
}) {
  return (
    <>
      {onBack && (
        <div className="ww-pay__back">
          <TopNavIconButton icon="chevron-left" ariaLabel="Back" onClick={onBack} />
        </div>
      )}
      <div className="ww-pay__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      <div className="ww-pay__head">
        {avatar ??
          (name ? (
            <GradientInitialAvatar name={name} colors={avatarColors(name)} size={52} />
          ) : null)}
        <span className={emphasis === "title" ? "ww-pay__title" : "ww-pay__handle"}>{title}</span>
        <span className={emphasis === "subtitle" ? "ww-pay__title" : "ww-pay__handle"}>
          {subtitle}
        </span>
        {note && <span className="ww-pay__note zkm-type-body">{note}</span>}
      </div>
    </>
  )
}
