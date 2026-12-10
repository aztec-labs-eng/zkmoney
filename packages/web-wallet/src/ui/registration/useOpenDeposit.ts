import { useCallback } from "react"
import { useNavigate } from "react-router-dom"
import { selectDepositRoute } from "@obsidion/wallet-features/flows/registration/owedRegistration"
import { useSession } from "../../session/session"

/**
 * Opens the deposit where `selectDepositRoute` sends it: Home's deposit sheet, the pending step that
 * resolves an owed registration, or the deposit page, which alone takes `state`.
 */
export function useOpenDeposit(): (options?: { replace?: boolean; state?: unknown }) => void {
  const session = useSession()
  const navigate = useNavigate()
  return useCallback(
    ({ replace = false, state }: { replace?: boolean; state?: unknown } = {}) => {
      const to = selectDepositRoute(session.owedRegistration.get())
      if (to === "/") session.page.depositSheet.set(true)
      navigate(to, { replace, state: to === "/deposit" ? state : undefined })
    },
    [session, navigate],
  )
}
