import { Icon } from "./Icon"

export interface CheckboxProps {
  checked: boolean
  onChange: (checked: boolean) => void
  /** Names the box for assistive tech, such as the option it turns on. */
  label: string
}

/** A box that turns one option on or off: a rounded check on the indigo gradient when on. */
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
