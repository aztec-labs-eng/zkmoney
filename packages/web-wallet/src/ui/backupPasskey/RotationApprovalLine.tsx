import { useState } from "react"
import { approvalWaiting } from "@obsidion/front-core"
import { PasskeysSheet } from "./PasskeysSheet/PasskeysSheet"
import { moveCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import { useRotationDrives } from "@obsidion/wallet-features/flows/backupPasskey/useRotationDrive"
import { useSession } from "../../session/session"
import { TextLink } from "@obsidion/web-ds"

/** Home's line while a rotation's move waits for the user's tap; the tap itself is in Settings. */
export function RotationApprovalLine() {
  const waiting = approvalWaiting(useRotationDrives(useSession().backupRotation))
  const [sheet, setSheet] = useState(false)
  return (
    <>
      {waiting && (
        <div
          className="ww-banner ww-banner--static"
          data-testid="rotation-approval-line"
          aria-live="polite"
        >
          <span className="ww-banner__text">
            <span className="ww-banner__title">{moveCopy.home}</span>
            <span className="ww-banner__body">{moveCopy.homeDetail}</span>
          </span>
          <TextLink onClick={() => setSheet(true)} inline>
            {moveCopy.resume}
          </TextLink>
        </div>
      )}
      {sheet && <PasskeysSheet from="home_card" onClose={() => setSheet(false)} />}
    </>
  )
}
