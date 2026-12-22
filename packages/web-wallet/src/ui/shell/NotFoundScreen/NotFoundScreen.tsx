import { NotFound } from "@obsidion/web-ds"
import { useNavigate } from "react-router-dom"
import { InvitationChrome } from "../../onboarding/InvitationChrome"
import { useSession } from "../../../session/session"
import copy from "./NotFoundScreen.copy"
import "../../../../../design-system/src/notFound/notFound.css"

export function NotFoundScreen() {
  const navigate = useNavigate()
  return (
    <InvitationChrome pill={false} page={useSession().page}>
      <NotFound
        action={
          <button
            type="button"
            className="ww-invite__unlock"
            onClick={() => navigate("/", { replace: true })}
          >
            {copy.goToWallet}
          </button>
        }
      />
    </InvitationChrome>
  )
}
