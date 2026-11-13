import { useState, type ReactNode } from "react"
import { Icon } from "./Icon"

/** How well an account survives losing a passkey. */
export type ProtectionLevel = "poor" | "good" | "excellent"

const FILLED: Record<ProtectionLevel, number> = { poor: 1, good: 2, excellent: 3 }

export interface ProtectionCardProps {
  level: ProtectionLevel
  /** e.g. "Account protection". */
  title: string
  /** The level's name, e.g. "Good". */
  levelLabel: string
  /** One sentence on what the level means for this account. */
  children: ReactNode
  defaultOpen?: boolean
  testId?: string
}

/**
 * The account's protection: a header row with the level that opens a three-part bar, red, gold or
 * green, and one sentence.
 */
export function ProtectionCard({
  level,
  title,
  levelLabel,
  children,
  defaultOpen = false,
  testId,
}: ProtectionCardProps) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section
      className={`zkm-protection zkm-protection--${level}`}
      aria-label={title}
      data-testid={testId}
      data-level={level}
    >
      <button
        type="button"
        className="zkm-btn-reset zkm-protection__head"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="zkm-protection__title">{title}</span>
        <ProtectionLevelText level={level}>{levelLabel}</ProtectionLevelText>
        <Icon
          name="chevron-down"
          size={16}
          className={
            open
              ? "zkm-protection__chevron zkm-protection__chevron--open"
              : "zkm-protection__chevron"
          }
        />
      </button>
      {open && (
        <div className="zkm-protection__body">
          <div className="zkm-protection__bar" role="img" aria-label={`${title}: ${levelLabel}`}>
            {[1, 2, 3].map((part) => (
              <i
                key={part}
                className={part <= FILLED[level] ? "zkm-protection__part--on" : undefined}
              />
            ))}
          </div>
          <p className="zkm-protection__text">{children}</p>
        </div>
      )}
    </section>
  )
}

/** A protection level's name in its color, as on a settings row. */
export function ProtectionLevelText({
  level,
  children,
}: {
  level: ProtectionLevel
  children: ReactNode
}) {
  return <span className={`zkm-protection-level zkm-protection-level--${level}`}>{children}</span>
}
