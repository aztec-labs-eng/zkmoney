import { Navigate } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import { selectDepositRoute } from "@obsidion/wallet-features/flows/registration/owedRegistration"
import { useOpenRegistration } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useSession } from "../../../session/session"
import { Opened } from "../../parts/useScreenFlow"
import { BootSplash } from "../../shell/PxeBoot/PxeBoot"
import { DepositScreen } from "../DepositScreen/DepositScreen"

/**
 * The deposit page, which never shows an owed registration: its way in leads where
 * `selectDepositRoute` sends it once the open registration's stage is known.
 */
export function DepositRoute() {
  const session = useSession()
  const open = useOpenRegistration(session)
  const to = useStore(session.owedRegistration, selectDepositRoute)
  if (open?.record && open.stage === undefined) return <BootSplash inShell />
  if (to === "/")
    return (
      <>
        <Navigate to="/" replace />
        <Opened key="deposit-sheet" fire={() => session.page.depositSheet.set(true)} />
      </>
    )
  if (to !== "/deposit") return <Navigate to={to} replace />
  return <DepositScreen />
}
