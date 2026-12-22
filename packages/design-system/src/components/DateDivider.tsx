export interface DateDividerProps {
  label: string
}

export function DateDivider({ label }: DateDividerProps) {
  return (
    <div className="zkm-date-divider" role="separator" aria-label={label}>
      {label}
    </div>
  )
}
