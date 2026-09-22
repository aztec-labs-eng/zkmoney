import { BootSplash } from "./components/BootSplash"
import { DevPanel } from "./dev/DevPanel"
import { DevWindow } from "./dev/DevWindow"
import { DEV_TOOLS_ENABLED } from "./mocks"
import { InviteFlow } from "./flows/InviteFlow"
import { NotificationsFlow } from "./flows/NotificationsFlow"
import { VerifyFlow } from "./flows/VerifyFlow"
import { FRIENDS_FOR_FREE_TAG } from "../lib/rewards/constants"
import { Granted } from "./screens/Granted"
import { Landing, SigningIn } from "./screens/Landing"
import { TagClaimed } from "./screens/TagClaimed"
import { Verified } from "./screens/Verified"
import { Waitlist } from "./screens/Waitlist"
import { AppProvider, useApp } from "./state/app"

function Shell() {
  const { screen, flow, admissionStatus, devWindowOpen, completingSignIn, booting, user, friendsReserved } =
    useApp()
  // A restored session paints nothing until get-session answers, so no screen shows placeholder
  // identity.
  if (booting) return <BootSplash />
  // The third friend earns the tag: that user never sees Tag Reserved again. Friends count from
  // the moment they reserve, the same ledger the invite sheet quotes.
  const tagClaimed = user !== null && friendsReserved >= FRIENDS_FOR_FREE_TAG
  return (
    <>
      {screen === "landing" && (completingSignIn ? <SigningIn /> : <Landing />)}
      {screen === "queue" &&
        (admissionStatus === "granted" ? <Granted /> : tagClaimed ? <TagClaimed /> : <Waitlist />)}
      {screen === "verified" && <Verified />}
      {flow === "verify-zk" && <VerifyFlow />}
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
