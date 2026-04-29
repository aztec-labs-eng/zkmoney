import { useEffect, useState } from "react"
import { AlphaAuthService } from "@obsidion/sdk"
import { useAztecContext, useContractServiceContext, TestAlphaAuthService } from "@obsidion/front-core"
import { MobileAlphaAuthService, AsyncStorageAdapter } from "../platform"
import { IS_TEST_ACCOUNT } from "../config"

export const useAuthenticator = () => {
  const { obsidionWallet } = useAztecContext()
  const { contractService } = useContractServiceContext()
  const [authService, setAuthService] = useState<AlphaAuthService | undefined>(undefined)
  const [showUnlockModal] = useState<boolean>(false)

  useEffect(() => {
    if (!obsidionWallet || !contractService || authService) return
    if (IS_TEST_ACCOUNT) {
      setAuthService(new TestAlphaAuthService(new AsyncStorageAdapter()))
    } else {
      setAuthService(new MobileAlphaAuthService())
    }
  }, [obsidionWallet, contractService, authService])

  return {
    showUnlockModal,
    authService,
  }
}
