import { useCallback } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { WALLET_PATH } from "../../shell/navPaths"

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
