import { Navigate } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import { selectDepositRoute } from "@obsidion/wallet-features/flows/registration/owedRegistration"
import { useOpenRegistration } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useSession } from "../../../session/session"
import { Opened } from "../../parts/useScreenFlow"
import { BootSplash } from "../../shell/PxeBoot/PxeBoot"

/**
 * `/deposit` behind its gate: there is no deposit page, so it opens Home with the deposit where
 * `selectDepositRoute` sends it once the open registration's stage is known.
 */
export function DepositRoute() {
  const session = useSession()
  const open = useOpenRegistration(session)
  const to = useStore(session.owedRegistration, selectDepositRoute)
  if (open?.record && open.stage === undefined) return <BootSplash inShell />
  if (to !== "/" && to !== "modal") return <Navigate to={to} replace />
  const opened = to === "/" ? session.page.depositSheet : session.page.depositModal
  return (
    <>
      <Navigate to="/" replace />
      <Opened key="deposit-sheet" fire={() => opened.set(true)} />
    </>
  )
}
