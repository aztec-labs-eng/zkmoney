import { useNavigate } from "react-router-dom"
import { accountActivated } from "@obsidion/wallet-features/flows/registration/openRegistration"
import { openAfterActivationFlow } from "@obsidion/wallet-features/flows/onboarding/afterActivation"
import { tabStash } from "../../../platform/storage/tabStash"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../parts/useScreenFlow"

/**
 * Takes Home back to the page a signup started on, such as a request to pay, once the account it
 * made is activated. Until then Home shows the activation.
 */
export function AfterActivation() {
  const navigate = useNavigate()
  const session = useSession()
  useScreenFlow({ navigate }, (latest) =>
    openAfterActivationFlow({ activated: accountActivated(session), stash: tabStash }, latest),
  )
  return null
}
