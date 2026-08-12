import { DevPanel } from "./dev/DevPanel"
import { DevWindow } from "./dev/DevWindow"
import { DEV_TOOLS_ENABLED } from "./mocks"
import { InviteFlow } from "./flows/InviteFlow"
import { NotificationsFlow } from "./flows/NotificationsFlow"
import { ShareTagFlow } from "./flows/ShareTagFlow"
import { VerifyFlow } from "./flows/VerifyFlow"
import { Granted } from "./screens/Granted"
import { Landing, SigningIn } from "./screens/Landing"
import { QueueActions } from "./screens/QueueActions"
import { Verified } from "./screens/Verified"
import { AppProvider, useApp } from "./state/app"

function Shell() {
  const { screen, flow, queueStatus, devWindowOpen, completingSignIn } = useApp()
  return (
    <>
      {screen === "landing" && (completingSignIn ? <SigningIn /> : <Landing />)}
      {screen === "verified" && <Verified />}
      {/* "denied" has no designed state yet; it keeps the queue hub. */}
      {screen === "queue" && (queueStatus === "granted" ? <Granted /> : <QueueActions />)}
      {flow === "verify-zk" && <VerifyFlow flavor="zk" />}
      {flow === "verify-aztec" && <VerifyFlow flavor="aztec" />}
      {flow === "share-tag" && <ShareTagFlow />}
      {flow === "invite" && <InviteFlow />}
      {flow === "notifications" && <NotificationsFlow />}
      {DEV_TOOLS_ENABLED && <DevPanel />}
      {DEV_TOOLS_ENABLED && devWindowOpen && <DevWindow />}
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
