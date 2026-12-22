import { GradientInitialAvatar } from "./Avatars"
import { Icon } from "./Icon"

export interface ContactAvatarProps {
  kind: "friend" | "wallet" | "logo"
  name: string
  src?: string
  size?: number
  saved?: boolean
}

export function ContactAvatar({ kind, name, src, size = 40, saved = true }: ContactAvatarProps) {
  if (kind === "friend")
    return <GradientInitialAvatar name={name} size={size} tone={saved ? "friend" : "other"} />
  if (kind === "logo" && src)
    return (
      <img
        className="zkm-contact-avatar zkm-contact-avatar--logo"
        src={src}
        alt=""
        width={size}
        height={size}
      />
    )
  return (
    <span
      className="zkm-contact-avatar zkm-contact-avatar--wallet"
      style={{ width: size, height: size }}
      aria-hidden
    >
      <Icon name="wallet" size={Math.round(size * 0.45)} />
    </span>
  )
}
