import { useCallback } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { selectDepositRoute } from "@obsidion/wallet-features/flows/registration/owedRegistration"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { useSession } from "../../session/session"
import { useDemoMode } from "../../dev/demoFlag"
import { useScreenFlow } from "../parts/useScreenFlow"

/**
 * Router state that opens Add money over the page that holds it; the shell draws it. `pushed`
 * when opening it added a history entry, which closing it then leaves.
 */
export interface AddMoneyState {
  addMoney: "pushed" | "replaced"
}

/** Whether router `state` asks for Add money over its page. */
export const asksAddMoney = (state: unknown): boolean =>
  typeof (state as Partial<AddMoneyState> | null)?.addMoney === "string"

const pageState = (state: unknown): Record<string, unknown> =>
  state !== null && typeof state === "object" ? (state as Record<string, unknown>) : {}

/** The page's router `state` with Add money over it, the page's own fields kept. */
export const withAddMoney = (state: unknown, replace: boolean): AddMoneyState =>
  ({ ...pageState(state), addMoney: replace ? "replaced" : "pushed" } as AddMoneyState)

/** The page's router `state` with Add money closed; null when the page had none of its own. */
export function withoutAddMoney(state: unknown): Record<string, unknown> | null {
  const { addMoney: _, ...page } = pageState(state)
  return Object.keys(page).length > 0 ? page : null
}

/**
 * Opens the deposit where `selectDepositRoute` sends it, once the deposit's guard lets it: Home's
 * deposit sheet, the pending step that resolves an owed registration, or Add money over the
 * current page, which keeps the page's router state and hash. The deposit page alone takes
 * `state`, so a call with `state` opens the page.
 */
export function useOpenDeposit(): (options?: { replace?: boolean; state?: unknown }) => void {
  const session = useSession()
  const navigate = useNavigate()
  const location = useLocation()
  const guard = useScreenFlow(
    {
      state: useActionState(session, useDemoMode().active()),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press
  return useCallback(
    ({ replace = false, state }: { replace?: boolean; state?: unknown } = {}) =>
      guard("deposit", () => {
        const to = selectDepositRoute(session.owedRegistration.get())
        if (to === "/") session.page.depositSheet.set(true)
        if (to === "/deposit" && state === undefined) {
          const { pathname, search, hash } = location
          return navigate(
            { pathname, search, hash },
            { replace, state: withAddMoney(location.state, replace) },
          )
        }
        navigate(to, { replace, state: to === "/deposit" ? state : undefined })
      }),
    [guard, session, navigate, location],
  )
}

/** Closes Add money: back past the entry it pushed, else in place with the page's state. */
export function useCloseAddMoney(): () => void {
  const navigate = useNavigate()
  const location = useLocation()
  return useCallback(() => {
    if ((location.state as AddMoneyState | null)?.addMoney === "pushed") return navigate(-1)
    const { pathname, search, hash } = location
    navigate({ pathname, search, hash }, { replace: true, state: withoutAddMoney(location.state) })
  }, [navigate, location])
}
