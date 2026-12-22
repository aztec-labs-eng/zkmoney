import { Icon, type IconName } from "./Icon"

export interface ClearButtonProps {
  label: string
  onClick: () => void
  size?: number
  icon?: IconName
  className?: string
}

export function ClearButton({
  label,
  onClick,
  size = 16,
  icon = "x",
  className,
}: ClearButtonProps) {
  return (
    <button
      type="button"
      className={["zkm-btn-reset zkm-clear-button", className].filter(Boolean).join(" ")}
      aria-label={label}
      onClick={onClick}
    >
      <Icon name={icon} size={size} />
    </button>
  )
}
