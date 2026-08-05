import { DevPanel } from "./dev/DevPanel"
import { DEV_TOOLS_ENABLED } from "./mocks"
import { InviteFlow } from "./flows/InviteFlow"
import { NotificationsFlow } from "./flows/NotificationsFlow"
import { ShareTagFlow } from "./flows/ShareTagFlow"
import { VerifyFlow } from "./flows/VerifyFlow"
import { Landing } from "./screens/Landing"
import { QueueActions } from "./screens/QueueActions"
import { Verified } from "./screens/Verified"
import { AppProvider, useApp } from "./state/app"

function Shell() {
  const { screen, flow } = useApp()
  return (
    <>
      {screen === "landing" && <Landing />}
      {screen === "verified" && <Verified />}
      {screen === "queue" && <QueueActions />}
      {flow === "verify-zk" && <VerifyFlow flavor="zk" />}
      {flow === "verify-aztec" && <VerifyFlow flavor="aztec" />}
      {flow === "share-tag" && <ShareTagFlow />}
      {flow === "invite" && <InviteFlow />}
      {flow === "notifications" && <NotificationsFlow />}
      {DEV_TOOLS_ENABLED && <DevPanel />}
    </>
  )
}

export function App() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  )
}
