import { Warning } from "./Warning"

// ponytail: hard-coded window; delete this notice once it has passed.
const MAINTENANCE_ENDS = Date.UTC(2026, 9, 26, 10)

/** Warns ahead of planned downtime; gone once the window ends. */
export function MaintenanceNotice() {
  if (Date.now() >= MAINTENANCE_ENDS) return null
  return (
    <Warning title="Planned maintenance" style={{ marginTop: -16, marginBottom: -16 }}>
      The wallet will be down for planned maintenance on 2026-10-26 at 8:00 UTC for about 2 hours.
    </Warning>
  )
}
