import { useNavigate } from "react-router-dom"
import { InvitationChrome } from "../../onboarding/InvitationChrome"
import { useSession } from "../../../session/session"
import copy from "./NotFoundScreen.copy"
import styles from "./NotFoundScreen.module.css"

/** Catch-all for unknown routes. Mounted outside AccountGate so it never waits on PXE boot. */
export function NotFoundScreen() {
  const navigate = useNavigate()
  return (
    <InvitationChrome pill={false} page={useSession().page}>
      <div className={styles.content} data-testid="not-found">
        <p className={styles.code} aria-hidden="true">
          {copy.code}
        </p>
        <h1 className={styles.title}>{copy.title}</h1>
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
