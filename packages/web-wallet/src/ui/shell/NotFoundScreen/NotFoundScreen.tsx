import { useNavigate } from "react-router-dom"
import { InvitationChrome } from "../../onboarding/InvitationChrome"
import { useSession } from "../../../session/session"
import copy from "./NotFoundScreen.copy"
import "../../../../../design-system/src/notFound/notFound.css"

/** Catch-all for unknown routes. Mounted outside AccountGate so it never waits on PXE boot. */
export function NotFoundScreen() {
  const navigate = useNavigate()
  return (
    <InvitationChrome pill={false} page={useSession().page}>
      <div className="zkm-not-found" data-testid="not-found">
        <p className="zkm-not-found__code" aria-hidden="true">
          {copy.code}
        </p>
        <h1 className="zkm-not-found__title">{copy.heading}</h1>
        <p className="zkm-not-found__lede">{copy.lede}</p>
        <button
          type="button"
          className="ww-invite__unlock zkm-not-found__action"
          onClick={() => navigate("/", { replace: true })}
        >
          {copy.goToWallet}
        </button>
      </div>
    </InvitationChrome>
  )
}
