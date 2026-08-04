import { useMemo } from "react"
import { ZkMoneyRoot } from "@obsidion/web-ds"
import { readDevOverrides } from "./campaign/devHarness"
import { useCampaign } from "./campaign/useCampaign"
import { DevPanel } from "./components/DevPanel"
import { X_OAUTH_URL } from "./config"
import { InviteFriendsModal } from "./modals/InviteFriendsModal"
import { NotificationsModal } from "./modals/NotificationsModal"
import { ShareTagModal } from "./modals/ShareTagModal"
import { VerifyModal } from "./modals/VerifyModal"
import { MOCK_USER } from "./mocks"
import { LandingScreen } from "./screens/LandingScreen"
import { OnTheListScreen } from "./screens/OnTheListScreen"
import { QueueActionsScreen } from "./screens/QueueActionsScreen"

export function App() {
  const dev = useMemo(() => readDevOverrides(), [])
  const campaign = useCampaign(dev)
  const handle = MOCK_USER.handle
  const { overlay, closeOverlay } = campaign

  const join = () => {
    // Real X OAuth is a full-page redirect, not a modal. Until the client id and callback exist,
    // the mock hop straight to the post-verification screen stands in for it.
    if (X_OAUTH_URL) window.location.assign(X_OAUTH_URL)
    else campaign.joinWithX()
  }

  return (
    <ZkMoneyRoot flush className="lc-page">
      <div className="lc-page__glow" aria-hidden="true" />
      <div className="lc-page__content">
        {campaign.screen === "landing" && <LandingScreen onJoin={join} />}
        {campaign.screen === "onTheList" && (
          <OnTheListScreen handle={handle} onLeave={campaign.leaveOnTheList} />
        )}
        {campaign.screen === "queue" && <QueueActionsScreen handle={handle} campaign={campaign} />}
      </div>

      {overlay.kind === "notifications" && (
        <NotificationsModal
          pushEnabled={campaign.pushEnabled}
          email={campaign.email}
          onEnablePush={() => campaign.setPushEnabled(true)}
          onAddEmail={campaign.setEmail}
          onClose={closeOverlay}
        />
      )}
      {overlay.kind === "shareTag" && (
        <ShareTagModal handle={handle} onShared={campaign.markTagShared} onClose={closeOverlay} />
      )}
      {overlay.kind === "invite" && <InviteFriendsModal handle={handle} onClose={closeOverlay} />}
      {overlay.kind === "verify" && (
        <VerifyModal
          flow={overlay.flow}
          onVerified={campaign.markVerified}
          onClose={closeOverlay}
        />
      )}

      {dev.showPanel && <DevPanel />}
    </ZkMoneyRoot>
  )
}
