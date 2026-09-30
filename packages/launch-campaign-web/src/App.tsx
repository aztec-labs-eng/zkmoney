import { useEffect, useRef } from "react"
import { Backdrop } from "./components/Chrome"
import { Spinner } from "./components/Modal"
import { DevPanel } from "./dev/DevPanel"
import { DevWindow } from "./dev/DevWindow"
import { DEV_TOOLS_ENABLED } from "./mocks"
import { InviteFlow } from "./flows/InviteFlow"
import { NotificationsFlow } from "./flows/NotificationsFlow"
import { VerifyFlow } from "./flows/VerifyFlow"
import { FRIENDS_FOR_FREE_TAG } from "../lib/rewards/constants"
import type { ClaimHandoffScreen } from "./lib/metrics"
import { Granted } from "./screens/Granted"
import { Landing } from "./screens/Landing"
import { TagClaimed } from "./screens/TagClaimed"
import { Verified } from "./screens/Verified"
import { Waitlist } from "./screens/Waitlist"
import { readTagRegistration } from "./registration/registryOwner"
import { openWalletHandoff } from "./registration/walletHandoff"
import { AppProvider, useApp } from "./state/app"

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
  const {
    screen,
    flow,
    admissionStatus,
    devWindowOpen,
    booting,
    user,
    friendsReserved,
    tagEarned,
  } = useApp()
  // The friend count the free tag asks for earns it: that user never sees Tag Reserved again.
  // Friends count from the moment they reserve, the same ledger the invite sheet quotes.
  const tagClaimed = user !== null && friendsReserved >= FRIENDS_FOR_FREE_TAG
  const shownQueueScreen: ClaimHandoffScreen =
    admissionStatus === "granted" ? "granted" : tagClaimed ? "tag_claimed" : "tag_reserved"
  /** The queue screen showing now: what an automatic hand-off reports leaving from. */
  const queueScreen = useRef(shownQueueScreen)
  useEffect(() => {
    queueScreen.current = shownQueueScreen
  })
  // A signed-in user whose tag is registered to their own account is the wallet's: the campaign
  // hands them straight over, key material included when this page derived it, and the wallet asks
  // for the passkey otherwise. Until the tag registers, the queue page stays: its invite link and
  // deposit route are still the way forward. The tag can register elsewhere while this tab waits,
  // so returning to it asks again; a page hands over once.
  const handle = user?.handle ?? null
  const handedOver = useRef(false)
  useEffect(() => {
    if (booting || screen !== "queue" || flow !== null || !handle) return
    let current = true
    let asking = false
    const ask = () => {
      if (asking || handedOver.current) return
      asking = true
      void readTagRegistration(handle).then(
        (registration) => {
          asking = false
          if (!current || handedOver.current || registration !== "registered") return
          handedOver.current = true
          openWalletHandoff(handle, tagEarned, {
            trigger: "auto",
            account: "existing",
            screen: queueScreen.current,
          })
        },
        (err: unknown) => {
          asking = false
          console.error("[queue] registered-tag check failed", err)
        },
      )
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") ask()
    }
    ask()
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => {
      current = false
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }, [booting, screen, flow, handle, tagEarned])
  if (booting) return <BootSplash />
  return (
    <>
      {screen === "landing" && <Landing />}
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
