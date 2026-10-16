import { Icon, type IconName } from "@obsidion/web-ds"
import type { ButtonHTMLAttributes, Ref } from "react"

export function PanelActionButton({
  icon,
  label,
  onClick,
  className,
  trailingIcon,
  ...props
}: {
  icon?: IconName
  trailingIcon?: IconName
  label: string
  ref?: Ref<HTMLButtonElement>
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">) {
  return (
    <button
      type="button"
      {...props}
      className={[
        "zkm-btn-reset",
        "zkm-pressable",
        "zkm-type-button-secondary",
        "ww-panel-action",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      onClick={onClick}
    >
      {icon && <Icon name={icon} size={16} />}
      <span className="zkm-type-button-secondary ww-panel-action__label">{label}</span>
      {trailingIcon && <Icon name={trailingIcon} size={12} />}
    </button>
  )
}
