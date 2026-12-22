import { useCallback } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { selectDepositRoute } from "@obsidion/wallet-features/flows/registration/owedRegistration"
import { useActionVerdict } from "@obsidion/wallet-features/flows/useActionGate"
import { useSession } from "../../session/session"
import { useDemoMode } from "../../dev/demoFlag"

export interface AddMoneyState {
  addMoney: "pushed" | "replaced"
}

export const asksAddMoney = (state: unknown): boolean =>
  typeof (state as Partial<AddMoneyState> | null)?.addMoney === "string"

const pageState = (state: unknown): Record<string, unknown> =>
  state !== null && typeof state === "object" ? (state as Record<string, unknown>) : {}

export const withAddMoney = (state: unknown, replace: boolean): AddMoneyState =>
  ({ ...pageState(state), addMoney: replace ? "replaced" : "pushed" } as AddMoneyState)

export function withoutAddMoney(state: unknown): Record<string, unknown> | null {
  const { addMoney: _, ...page } = pageState(state)
  return Object.keys(page).length > 0 ? page : null
}

export function useOpenDeposit(): (options?: { replace?: boolean }) => void {
  const session = useSession()
  const navigate = useNavigate()
  const location = useLocation()
  const verdict = useActionVerdict(session, "deposit", useDemoMode().active())
  return useCallback(
    ({ replace = false }: { replace?: boolean } = {}) => {
      if (verdict !== "open") return navigate("/deposit", { replace })
      const to = selectDepositRoute(session.owedRegistration.get())
      if (to === "/") session.page.depositSheet.set(true)
      if (to === "/deposit") {
        const { pathname, search, hash } = location
        return navigate(
          { pathname, search, hash },
          { replace, state: withAddMoney(location.state, replace) },
        )
      }
      navigate(to, { replace })
    },
    [verdict, session, navigate, location],
  )
}

export function useCloseAddMoney(): () => void {
  const navigate = useNavigate()
  const location = useLocation()
  return useCallback(() => {
    if ((location.state as AddMoneyState | null)?.addMoney === "pushed") return navigate(-1)
    const { pathname, search, hash } = location
    navigate({ pathname, search, hash }, { replace: true, state: withoutAddMoney(location.state) })
  }, [navigate, location])
}
