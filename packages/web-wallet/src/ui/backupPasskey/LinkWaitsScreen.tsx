import { useNavigate } from "react-router-dom"
import { PrimaryGradientButton } from "@zkmoney/design-system"
import { ActionWaitScreen } from "../parts/ActionWaitScreen"
import { errorCatalog } from "@zkmoney/wallet-features/errorCatalog"

const { title, words } = errorCatalog["backupPasskey.linkWaits"]

/** Shown in place of a new paylink while a backup passkey add has yet to switch the account. */
export function LinkWaitsScreen() {
  const navigate = useNavigate()
  return (
    <ActionWaitScreen
      testId="link-waits"
      title={title}
      message={words}
      action={<PrimaryGradientButton title="Open Settings" onClick={() => navigate("/settings")} />}
    />
  )
}
