import { GradientInitialAvatar } from "./Avatars"
import { Icon } from "./Icon"

export interface ContactAvatarProps {
  /** "friend": a person on zk.money; "wallet": an external wallet with no saved logo; "logo": a
   *  wallet or app with one. */
  kind: "friend" | "wallet" | "logo"
  /** The @tag or name; a friend shows its first letter. */
  name: string
  /** The logo, for `kind="logo"`. */
  src?: string
  /** Diameter. Default 40. */
  size?: number
  /** A friend in the contact book shows on indigo, anyone not saved on grey. Default true. */
  saved?: boolean
}

/** A contact's avatar: a disc with an initial (indigo when saved, grey when not), a grey wallet
 *  tile, or a logo. */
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
