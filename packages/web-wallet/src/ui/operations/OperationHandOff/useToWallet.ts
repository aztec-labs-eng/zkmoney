import { useCallback } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { WALLET_PATH } from "../../shell/navPaths"

/**
 * Goes to the Wallet page once a transaction is handed off, where its running row tops the
 * activity. `replace` drops the flow's own route from history, so back does not reopen it.
 */
export function useToWallet(): (replace?: boolean) => void {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  return useCallback(
    (replace = false) => {
      if (pathname !== WALLET_PATH) navigate(WALLET_PATH, { replace })
    },
    [navigate, pathname],
  )
}
