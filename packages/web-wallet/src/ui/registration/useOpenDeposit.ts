import { useCallback } from "react"
import { useNavigate } from "react-router-dom"
import { selectDepositRoute } from "@obsidion/wallet-features/flows/registration/owedRegistration"
import { useActionVerdict } from "@obsidion/wallet-features/flows/useActionGate"
import { useSession } from "../../session/session"
import { useDemoMode } from "../../dev/demoFlag"

/**
 * Opens the deposit where `selectDepositRoute` sends it: Home's deposit sheet, the pending step that
 * resolves an owed registration, or the deposit modal over the page that is showing. While a deposit
 * waits on something first, `/deposit`'s gate says what.
 */
export function useOpenDeposit(): (options?: { replace?: boolean }) => void {
  const session = useSession()
  const navigate = useNavigate()
  const open = useActionVerdict(session, "deposit", useDemoMode().active()) === "open"
  return useCallback(
    ({ replace = false }: { replace?: boolean } = {}) => {
      const to = selectDepositRoute(session.owedRegistration.get())
      if (to === "modal") {
        if (open) return session.page.depositModal.set(true)
        return navigate("/deposit", { replace })
      }
      if (to === "/") session.page.depositSheet.set(true)
      navigate(to, { replace })
    },
    [session, navigate, open],
  )
}
