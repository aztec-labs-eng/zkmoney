import { useState } from "react"
import { useApp } from "../state/AppContext"
import { shareTag as copy } from "../copy"
import { openXCompose } from "../share"
import { ModalShell } from "../components/Modal"
import { ShareCard } from "../components/ShareCard"
import { ConfettiBurst } from "../components/ConfettiBurst"
import badgeVerified from "../assets/badge-verified.webp"
import xLogo from "../assets/icons/x-logo.svg"

/** ULT-565 entry point B — the Queue Actions "Share your @tag" row. Compose fires from inside the
 *  modal and the flow ends on the Success screen (no Notifications modal in this path). */
export function ShareTagModal() {
  const app = useApp()
  const [view, setView] = useState<"entry" | "success">("entry")

  const share = () => {
    openXCompose(app.user.handle)
    app.markShareCompleted()
    setView("success")
  }

  if (view === "success") {
    return (
      <ModalShell onClose={app.closeModal} className="lc-result">
        <ConfettiBurst />
        <p className="lc-mono-green">{copy.successCaption}</p>
        <img className="lc-result__badge" src={badgeVerified} alt="" />
        <h2 className="lc-modal-title">{copy.successTitle}</h2>
        <p className="lc-modal-body">{copy.successBody}</p>
        <button type="button" className="lc-glass-btn" onClick={app.closeModal}>
          {copy.backToDashboard} →
        </button>
      </ModalShell>
    )
  }

  return (
    <ModalShell onClose={app.closeModal} className="lc-share-modal">
      <p className="lc-badge-mono">{copy.badge}</p>
      <h2 className="lc-modal-title">{copy.title}</h2>
      <p className="lc-modal-body">{copy.subtext}</p>
      <ShareCard />
      <button type="button" className="lc-cta lc-cta--gradient" onClick={share}>
        {copy.cta}
        <img src={xLogo} alt="X" width={24} height={24} />
      </button>
      <p className="lc-helper">
        <span className="lc-helper__icon">i</span>
        {copy.helper}
      </p>
    </ModalShell>
  )
}
