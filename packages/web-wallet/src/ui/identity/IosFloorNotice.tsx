import { useOptionalStore } from "@zkmoney/wallet-features/flows/useOptionalStore"
import { iosFloor } from "@zkmoney/wallet-features/errorCatalog.copy"
import {
  IOS_PASSKEY_FLOOR,
  currentDevicePosture,
  iosBelowFloor,
  type UserAgentInfo,
} from "@zkmoney/passkey-web"
import { Icon } from "@zkmoney/design-system"
import { fmt } from "../../lib/fmt"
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
      <Icon name="alert-triangle" size={14} color="var(--accent-pink)" />{" "}
      {fmt(iosFloor, { iosFloor: IOS_PASSKEY_FLOOR })}
    </p>
  )
}
