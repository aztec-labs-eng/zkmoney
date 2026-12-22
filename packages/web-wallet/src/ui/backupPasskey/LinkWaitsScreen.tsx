import { useNavigate } from "react-router-dom"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { ActionWaitScreen } from "../parts/ActionWaitScreen"
import { errorCatalog } from "@obsidion/wallet-features/errorCatalog"

const { title, words } = errorCatalog["backupPasskey.linkWaits"]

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
