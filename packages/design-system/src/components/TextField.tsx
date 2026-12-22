import { ClearButton } from "./ClearButton"
import type { CSSProperties, ReactNode } from "react"
import { useId } from "react"

export interface TextFieldProps {
  value: string
  onChange: (value: string) => void
  label?: string
  placeholder?: string
  type?: string
  inputMode?: "text" | "email" | "decimal" | "numeric" | "search" | "tel" | "url"
  autoComplete?: string
  autoCapitalize?: "none" | "sentences" | "words" | "characters"
  spellCheck?: boolean
  autoFocus?: boolean
  disabled?: boolean
  error?: string
  trailing?: ReactNode
  suffix?: string
  valid?: boolean
  onClear?: () => void
  clearLabel?: string
  onSubmit?: () => void
  onBlur?: () => void
  className?: string
  style?: CSSProperties
}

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
