import { useState } from "react"
import styles from "./PayeeName.module.css"

/**
 * A payee's name, edited in place: it reads as the row's title until clicked. Leaving the field or
 * Enter keeps the typed name, and Escape puts the saved one back.
 */
export function PayeeName({
  value,
  placeholder,
  label,
  own = false,
  onCommit,
}: {
  value: string
  placeholder: string
  label: string
  /** The user's own name, which the browser may fill. */
  own?: boolean
  onCommit: (name: string) => void
}) {
  const [draft, setDraft] = useState(value)
  const [shown, setShown] = useState(value)
  if (value !== shown) {
    setShown(value)
    setDraft(value)
  }
  return (
    <input
      className={styles.name}
      aria-label={label}
      placeholder={placeholder}
      autoComplete={own ? "name" : "off"}
      autoCorrect="off"
      autoCapitalize="words"
      spellCheck={false}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onCommit(draft)}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur()
        if (e.key === "Escape") {
          e.preventDefault()
          e.stopPropagation()
          setDraft(value)
        }
      }}
    />
  )
}
