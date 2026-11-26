import { useOptionalStore } from "@obsidion/wallet-features/flows/useOptionalStore"
import { currentDevicePosture } from "../../platform/auth/passkey/browser/devicePosture"
import {
  iosBelowFloor,
  type UserAgentInfo,
} from "../../platform/auth/passkey/browser/userAgentInfo"
import { IOS_FLOOR_COPY } from "../../platform/auth/passkey/refusals/refusalCopy"
import { Icon } from "@obsidion/web-ds"
import { useSession } from "../../session/session"

/**
 * A warning, never a block, for a phone whose browser claims an iOS below the passkey floor. The
 * version is a claim (Safari freezes it), so the notice warns rather than disabling anything.
 */
export function IosFloorNotice() {
  const { userAgent } = useSession().page
  const info = useOptionalStore<UserAgentInfo | undefined>(
    currentDevicePosture() === "phone" ? userAgent : undefined,
    undefined,
  )
  if (!info || !iosBelowFloor(info)) return null
  return (
    <p className="ww-invite-modal-error" role="alert" data-testid="ios-floor-notice">
      <Icon name="alert-triangle" size={14} color="var(--accent-pink)" /> {IOS_FLOOR_COPY}
    </p>
  )
}
