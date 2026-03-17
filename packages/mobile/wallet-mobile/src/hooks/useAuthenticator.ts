import { useEffect, useState } from "react"
import { AlphaAuthService } from "@obsidion/sdk"
import { useAztecContext, useContractServiceContext } from "@obsidion/front-core"
import { MobileAlphaAuthService } from "../backend"

export const useAuthenticator = () => {
  const { obsidionWallet } = useAztecContext()
  const { contractService } = useContractServiceContext()
  const [authService, setAuthService] = useState<AlphaAuthService | undefined>(undefined)
  const [showUnlockModal] = useState<boolean>(false)

  useEffect(() => {
    if (!obsidionWallet || !contractService || authService) return
    setAuthService(new MobileAlphaAuthService())
  }, [obsidionWallet, contractService, authService])

  return {
    showUnlockModal,
    authService,
  }
}
