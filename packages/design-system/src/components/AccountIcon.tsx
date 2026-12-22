import { Icon } from "./Icon"

export interface AccountIconProps {
  icon: string
}

export function AccountIcon({ icon }: AccountIconProps) {
  return (
    <span className="zkm-account-icon zkm-on-brand" aria-hidden>
      <Icon name={icon} size={20} color="var(--ink)" />
    </span>
  )
}
