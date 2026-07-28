export interface CountdownPillProps {
  /** Whole days until launch. 0 renders "today". */
  days: number
}

/** Header status capsule: live dot + "Starts in <n> days". */
export function CountdownPill({ days }: CountdownPillProps) {
  const value = days === 0 ? "today" : `${days} ${days === 1 ? "day" : "days"}`
  return (
    <span className="lc-countdown">
      <span className="lc-countdown__dot" aria-hidden="true" />
      <span className="lc-countdown__label">Starts in</span>
      <span className="lc-countdown__value">{value}</span>
    </span>
  )
}
