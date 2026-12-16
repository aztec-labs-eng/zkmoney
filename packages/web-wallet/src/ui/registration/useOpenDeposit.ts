import { useCallback } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { selectDepositRoute } from "@obsidion/wallet-features/flows/registration/owedRegistration"
import { useSession } from "../../session/session"

/** Router state that opens Add money over the page that holds it; the shell draws it. */
export interface AddMoneyState {
  addMoney: true
}

/** Whether router `state` asks for Add money over its page. */
export const asksAddMoney = (state: unknown): boolean =>
  (state as Partial<AddMoneyState> | null)?.addMoney === true

/**
 * Opens the deposit where `selectDepositRoute` sends it: Home's deposit sheet, the pending step that
 * resolves an owed registration, or Add money over the current page. The deposit page alone takes
 * `state`, so a call with `state` opens the page.
 */
export function useOpenDeposit(): (options?: { replace?: boolean; state?: unknown }) => void {
  const session = useSession()
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  return useCallback(
    ({ replace = false, state }: { replace?: boolean; state?: unknown } = {}) => {
      const to = selectDepositRoute(session.owedRegistration.get())
      if (to === "/") session.page.depositSheet.set(true)
      if (to === "/deposit" && state === undefined) {
        const over: AddMoneyState = { addMoney: true }
        return navigate(`${pathname}${search}`, { replace, state: over })
      }
      navigate(to, { replace, state: to === "/deposit" ? state : undefined })
    },
    [session, navigate, pathname, search],
  )
}
