import { useEffect } from "react"
import { Backdrop } from "./components/Chrome"
import { Spinner } from "./components/Modal"
import { DevPanel } from "./dev/DevPanel"
import { DevWindow } from "./dev/DevWindow"
import { DEV_TOOLS_ENABLED } from "./mocks"
import { InviteFlow } from "./flows/InviteFlow"
import { NotificationsFlow } from "./flows/NotificationsFlow"
import { ShareTagFlow } from "./flows/ShareTagFlow"
import { VerifyFlow } from "./flows/VerifyFlow"
import { Granted } from "./screens/Granted"
import { Landing, SigningIn } from "./screens/Landing"
import { Waitlist } from "./screens/Waitlist"
import { AppProvider, useApp } from "./state/app"
import { recordCampaignRumPage } from "./lib/rum"
import { campaignRumPage } from "./lib/rumPolicy"

/** Boot fallback for a restored session (this SPA's stand-in for a Suspense fallback): shown
 * until get-session answers, so no screen ever paints placeholder identity. */
function BootSplash() {
  return (
    <div className="lcw-screen">
      <Backdrop dim />
      <div className="lcw-signing-in">
        <Spinner size={40} />
      </div>
    </div>
  )
}

function Shell() {
  const { screen, flow, admissionStatus, devWindowOpen, completingSignIn, booting } = useApp()
  useEffect(() => {
    recordCampaignRumPage(campaignRumPage(screen, flow))
  }, [flow, screen])
  if (booting) return <BootSplash />
  return (
    <>
      {screen === "landing" && (completingSignIn ? <SigningIn /> : <Landing />)}
      {screen === "queue" && (admissionStatus === "granted" ? <Granted /> : <Waitlist />)}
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
