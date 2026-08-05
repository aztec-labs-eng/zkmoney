import { useEffect, useState } from "react"
import { useApp } from "../state/AppContext"
import { api } from "../mocks"
import { verified as copy } from "../copy"
import { openXCompose } from "../share"
import { Frame, GlowBackdrop, UserHeader } from "../components/Chrome"
import { ConfettiBurst } from "../components/ConfettiBurst"
import { ShareCard } from "../components/ShareCard"
import xLogo from "../assets/icons/x-logo.svg"

/** Screen 2 — one-time post-verification prompt. Share fires compose on click (not on post
 *  confirmation) and both Share and Skip land on Queue Actions with the Notifications modal open. */
export function Verified() {
  const app = useApp()
  const [queue, setQueue] = useState(api.getQueueStatus())
  useEffect(() => api.subscribeQueueStatus(setQueue), [])

  const share = () => {
    openXCompose(app.user.handle)
    app.markShareCompleted()
    app.goQueue({ autoNotifications: true })
  }
  const skip = () => app.goQueue({ autoNotifications: true })

  return (
    <Frame className="lc-verified">
      <GlowBackdrop />
      <ConfettiBurst scope="screen" />
      <UserHeader />
      <div className="lc-verified__content">
        <p className="lc-mono-green">{copy.position(queue.position.toLocaleString("en-US"))}</p>
        <h1 className="lc-verified__headline">{copy.headline}</h1>
        <p className="lc-verified__subhead">{copy.subhead(app.user.handle)}</p>
        <ShareCard />
        <p className="lc-verified__prompt">{copy.prompt}</p>
        <div className="lc-verified__actions">
          <button type="button" className="lc-cta lc-cta--gradient" onClick={share}>
            {copy.cta}
            <img src={xLogo} alt="X" width={24} height={24} />
          </button>
          <button type="button" className="lc-link-btn" onClick={skip}>
            {copy.skip}
          </button>
        </div>
      </div>
    </Frame>
  )
}
