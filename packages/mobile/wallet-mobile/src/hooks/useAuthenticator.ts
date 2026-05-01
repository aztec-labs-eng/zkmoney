import { useState } from "react"
import { AlphaAuthService } from "@obsidion/sdk"
import { TestAlphaAuthService } from "@obsidion/front-core"
import { MobileAlphaAuthService, AsyncStorageAdapter } from "../platform"
import { IS_TEST_ACCOUNT } from "../config"

/**
 * Returns the process-wide auth-service singleton.
 *
 * FIX-CRIT1 (cancel-tx review round-2): previously this hook gated
 * construction on `obsidionWallet !== undefined`, but PXEInitializer
 * had been changed to gate on `authService !== undefined` to wire the
 * mobile MasterKeyProvider. That made boot circular and bricked the
 * cold-launch path. The auth services don't actually depend on the
 * wallet, so we now eagerly resolve via the static `.get()` accessors
 * — both PXEInitializer and React-tree consumers share the same
 * instance.
 */
export const useAuthenticator = () => {
  const [showUnlockModal] = useState<boolean>(false)
  const authService: AlphaAuthService = IS_TEST_ACCOUNT
    ? TestAlphaAuthService.get(new AsyncStorageAdapter())
    : MobileAlphaAuthService.get()

  return {
    showUnlockModal,
    authService,
  }
}
