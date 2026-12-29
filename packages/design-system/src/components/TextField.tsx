import { ClearButton } from "./ClearButton"
import type { CSSProperties, ReactNode } from "react"
import { useId } from "react"

export interface TextFieldProps {
  value: string
  onChange: (value: string) => void
  label?: string
  placeholder?: string
  /** HTML input type. Default "text". */
  type?: string
  inputMode?: "text" | "email" | "decimal" | "numeric" | "search" | "tel" | "url"
  /** Off unless a field asks for the browser's fill, such as "name". Autocorrect is always off. */
  autoComplete?: string
  /** "none" unless set, such as "words" for a name or "sentences" for a note. */
  autoCapitalize?: "none" | "sentences" | "words" | "characters"
  /** Off unless set, as for a note. */
  spellCheck?: boolean
  autoFocus?: boolean
  disabled?: boolean
  /** Message under the field; also paints the error ring. */
  error?: string
  /** Trailing slot inside the field box (e.g. a paste chip). */
  trailing?: ReactNode
  /** Fixed text after the value, such as ".zk.money" after a tag. */
  suffix?: string
  /** The value checked out: paints the green ring. */
  valid?: boolean
  /** Shows a clear button while the field holds a value. */
  onClear?: () => void
  clearLabel?: string
  /** Called on Enter. */
  onSubmit?: () => void
  onBlur?: () => void
  className?: string
  style?: CSSProperties
}

/** Labeled single-line text input on the translucent dark field surface. */
export function TextField({
  value,
  onChange,
  label,
  placeholder,
  type = "text",
  inputMode,
  autoComplete = "off",
  autoCapitalize = "none",
  spellCheck = false,
  autoFocus = false,
  disabled = false,
  error,
  trailing,
  suffix,
  valid = false,
  onClear,
  clearLabel = "Clear",
  onSubmit,
  onBlur,
  className,
  style,
}: TextFieldProps) {
  const id = useId()
  return (
    <div
      className={[
        "zkm-field",
        error ? "zkm-field--error" : valid ? "zkm-field--valid" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      style={style}
    >
      {label && (
        <span className="zkm-field__label" id={`${id}-label`}>
          {label}
        </span>
      )}
      <label className="zkm-field__box" htmlFor={id}>
        <input
          id={id}
          aria-labelledby={label ? `${id}-label` : undefined}
          className="zkm-field__input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          type={type}
          inputMode={inputMode}
          autoComplete={autoComplete}
          autoCorrect="off"
          autoCapitalize={autoCapitalize}
          spellCheck={spellCheck}
          autoFocus={autoFocus}
          disabled={disabled}
          onBlur={onBlur}
          onKeyDown={(e) => {
            if (e.key === "Enter") onSubmit?.()
          }}
        />
        {suffix && <span className="zkm-field__suffix">{suffix}</span>}
        {onClear && value && !disabled && (
          <ClearButton label={clearLabel} size={14} onClick={onClear} />
        )}
        {trailing}
      </label>
      {error && <span className="zkm-field__error">{error}</span>}
    </div>
  )
}
