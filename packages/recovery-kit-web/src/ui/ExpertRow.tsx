import { ConfirmationSheetDetailRow } from "@obsidion/web-ds"
import { usePrefs } from "../state/PrefsProvider"

/** Label/value row (mono value) that only renders with expert mode on. */
export function ExpertRow({ label, value }: { label: string; value: string }) {
  const { expertMode } = usePrefs()
  if (!expertMode) return null
  return (
    <ConfirmationSheetDetailRow label={label} value={<span className="rk-mono">{value}</span>} />
  )
}
