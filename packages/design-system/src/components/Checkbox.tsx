import { Icon } from "./Icon"

export interface CheckboxProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
}

export function Checkbox({ checked, onChange, label }: CheckboxProps) {
  return (
    <label className="zkm-checkbox">
      <input
        type="checkbox"
        className="zkm-checkbox__input"
        aria-label={label}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="zkm-checkbox__box" aria-hidden>
        <Icon name="check" size={12} strokeWidth={3} />
      </span>
    </label>
  )
}
