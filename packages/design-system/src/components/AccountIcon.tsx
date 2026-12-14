import { Icon } from "./Icon"

export interface AccountIconProps {
  /** The account's icon, drawn white on the brand gradient. */
  icon: string
}

/** An account's 40px tile on the brand gradient, as Wallet's where a move picks its side. */
export function AccountIcon({ icon }: AccountIconProps) {
  return (
    <span className="zkm-account-icon zkm-on-brand" aria-hidden>
      <Icon name={icon} size={20} color="var(--ink)" />
    </span>
  )
}
