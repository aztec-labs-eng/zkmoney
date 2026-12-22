import { useNavigate } from "react-router-dom"
import { accountActivated } from "@obsidion/wallet-features/flows/registration/openRegistration"
import { openAfterActivationFlow } from "@obsidion/wallet-features/flows/onboarding/afterActivation"
import { tabStash } from "../../../platform/storage/tabStash"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../parts/useScreenFlow"

export function AfterActivation() {
  const navigate = useNavigate()
  const session = useSession()
  useScreenFlow({ navigate }, (latest) =>
    openAfterActivationFlow({ activated: accountActivated(session), stash: tabStash }, latest),
  )
  return null
}
