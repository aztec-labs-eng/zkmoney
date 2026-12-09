export interface DateDividerProps {
  label: string
}

/** A day's label centered between a thread's messages, as "Today" or "27 November". */
export function DateDivider({ label }: DateDividerProps) {
  return (
    <div className="zkm-date-divider" role="separator" aria-label={label}>
      {label}
    </div>
  )
}
