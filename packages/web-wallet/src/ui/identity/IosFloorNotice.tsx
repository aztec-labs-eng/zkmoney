import { useOptionalStore } from "@obsidion/wallet-features/flows/useOptionalStore"
import { iosFloor } from "@obsidion/wallet-features/errorCatalog.copy"
import {
  IOS_PASSKEY_FLOOR,
  currentDevicePosture,
  iosBelowFloor,
  type UserAgentInfo,
} from "@obsidion/passkey-web"
import { Icon } from "@obsidion/web-ds"
import { fmt } from "../../lib/fmt"
import { useSession } from "../../session/session"

export function IosFloorNotice() {
  const { userAgent } = useSession().page
  const info = useOptionalStore<UserAgentInfo | undefined>(
    currentDevicePosture() === "phone" ? userAgent : undefined,
    undefined,
  )
  if (!info || !iosBelowFloor(info)) return null
  return (
    <p className="ww-invite-modal-error" role="alert" data-testid="ios-floor-notice">
      <Icon name="alert-triangle" size={14} color="var(--accent-pink)" />{" "}
      {fmt(iosFloor, { iosFloor: IOS_PASSKEY_FLOOR })}
    </p>
  )
}
