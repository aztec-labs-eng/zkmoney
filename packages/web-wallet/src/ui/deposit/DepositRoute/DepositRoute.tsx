import { Navigate } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import { selectDepositRoute } from "@obsidion/wallet-features/flows/registration/owedRegistration"
import { useOpenRegistration } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useActionVerdict } from "@obsidion/wallet-features/flows/useActionGate"
import { useSession } from "../../../session/session"
import { useDemoMode } from "../../../dev/demoFlag"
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

/**
 * Add money over the current page, with the deposit page's gate and holds: nothing while the
 * deposit's verdict or the open registration's stage is unread, and the deposit page, which shows
 * what the deposit waits on, for any verdict but open or a route other than the deposit's.
 */
export function AddMoneyOver({ onClose }: { onClose: () => void }) {
  const session = useSession()
  const verdict = useActionVerdict(session, "deposit", useDemoMode().active())
  const open = useOpenRegistration(session)
  const to = useStore(session.owedRegistration, selectDepositRoute)
  if (verdict === "holding" || verdict === "checking") return null
  if (verdict !== "open" || to !== "/deposit") return <Navigate to="/deposit" replace />
  if (open?.record && open.stage === undefined) return null
  return <DepositScreen over={{ onClose }} />
}
