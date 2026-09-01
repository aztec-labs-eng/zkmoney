import type { AdmissionStatus } from "../../lib/rewards/constants"
import { setQueuePositionOverride } from "../mocks"
import { useApp } from "../state/app"
import { useQueueStats } from "../state/useQueueStats"

/**
 * Dev-tools-only window toggled by clicking the header avatar. Overrides the mock queue position,
 * the joined user's handle, and the admission status, so every joined-user state is previewable.
 */
export function DevWindow() {
  const { user, admissionStatus, setAdmissionStatus, devSetHandle, toggleDevWindow } = useApp()
  const stats = useQueueStats()
  if (!user) return null

  const onPosition = (raw: string) => {
    const position = Number.parseInt(raw, 10)
    setQueuePositionOverride(Number.isFinite(position) && position >= 1 ? position : null)
  }

  const onHandle = (raw: string) => {
    const handle = raw.trim().replace(/^@/, "")
    if (handle) devSetHandle(handle)
  }

  return (
    <div className="lcw-dev lcw-dev--window">
      <div className="lcw-dev__head">
        <b>Dev window</b>
        <button onClick={toggleDevWindow}>×</button>
      </div>

      <label>Queue position (blank = live)</label>
      <input
        type="number"
        min={1}
        defaultValue={stats.position}
        onInput={(e) => onPosition(e.currentTarget.value)}
      />

      <label>Handle</label>
      <input type="text" defaultValue={user.handle} onInput={(e) => onHandle(e.currentTarget.value)} />

      <label>Admission status</label>
      <select
        value={admissionStatus}
        onChange={(e) => setAdmissionStatus(e.currentTarget.value as AdmissionStatus)}
      >
        <option value="queued">queued</option>
        <option value="granted">granted</option>
      </select>
    </div>
  )
}
