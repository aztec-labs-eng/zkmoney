import { AVATAR_PAIRS } from "../avatarPalette"
import { GradientInitialAvatar } from "./Avatars"
import { Icon } from "./Icon"

/** The brand gradient, the one pair every zk.money friend shares. */
const BRAND = AVATAR_PAIRS[1]

export interface ContactAvatarProps {
  /** "friend": a person on zk.money; "wallet": an external wallet with no saved logo; "logo": a
   *  wallet or app with one. */
  kind: "friend" | "wallet" | "logo"
  /** The @tag or name; a friend shows its first letter. */
  name: string
  /** The logo, for `kind="logo"`. */
  src?: string
  /** Diameter. Default 44. */
  size?: number
}

/** A contact's avatar: the brand gradient with an initial, a neutral wallet tile, or a logo. */
export function ContactAvatar({ kind, name, src, size = 44 }: ContactAvatarProps) {
  if (kind === "friend") return <GradientInitialAvatar name={name} colors={BRAND} size={size} />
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
      <Icon name="wallet-line" size={Math.round(size * 0.45)} />
    </span>
  )
}
