import { useNavigate } from "react-router-dom"
import { InvitationChrome } from "../onboarding/InvitationChrome"
import { useSession } from "../../session/session"
import copy from "./NotFoundScreen.copy"

/** Catch-all for unknown routes. Mounted outside AccountGate so it never waits on PXE boot. */
export function NotFoundScreen() {
  const navigate = useNavigate()
  return (
    <InvitationChrome pill={false} page={useSession().page}>
      <div className="ww-invite__content" data-testid="not-found">
        <span className="ww-invite__pill">{copy.pill}</span>
        <h1 className="ww-invite__title" style={{ marginTop: 20 }}>
          {copy.title}
        </h1>
        <p className="ww-invite__subtitle">{copy.body}</p>
        <button
          type="button"
          className="ww-invite__unlock"
          onClick={() => navigate("/", { replace: true })}
        >
          {copy.goToWallet}
        </button>
      </div>
    </InvitationChrome>
  )
}
