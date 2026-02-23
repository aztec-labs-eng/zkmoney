import { useEffect, useState } from "react"
import {
  ObsidionAuthenticatorService,
  DevModeAuthenticatorService,
  WebAuthnAuthenticatorService,
  createWebAuthnAuthenticatorService,
  createDevModeAuthenticatorService,
  AUTH_TYPE,
  ObsidionWallet,
} from "@obsidion/sdk"
import {
  useAztecContext,
  useContractServiceContext,
  AccountStorage,
  DevModeAuthenticatorServiceStorageBrowser,
  NETWORK,
} from "@obsidion/front-core"
import { WebAuthnAPIBrowser, WebAuthnAuthenticatorServiceStorageWeb } from "src/backend"

const storeSecretKeyToLocalStorage =
  import.meta.env.VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE === "true"

export const useAuthenticator = () => {
  const { obsidionWallet, currentNetwork } = useAztecContext()
  const { contractService } = useContractServiceContext()
  const [webAuthnAuthenticatorService, setWebAuthnService] =
    useState<WebAuthnAuthenticatorService | null>(null)
  const [devModeAuthenticatorService, setDevModeAuthenticatorService] =
    useState<DevModeAuthenticatorService | null>(null)
  const [showUnlockModal, setShowUnlockModal] = useState<boolean>(false)

  const [authenticatorService, setAuthenticatorService] = useState<
    ObsidionAuthenticatorService | undefined
  >(undefined)

  useEffect(() => {
    if (!obsidionWallet) return
    const initWebAuthnService = async () => {
      if (webAuthnAuthenticatorService) return
      if (currentNetwork?.type !== NETWORK.SANDBOX && !contractService) return

      const service = createWebAuthnAuthenticatorService(
        {
          browserStorage: new WebAuthnAuthenticatorServiceStorageWeb(storeSecretKeyToLocalStorage),
          webauthnAPI: new WebAuthnAPIBrowser(),
        },
        obsidionWallet,
        undefined, // No deployer in frontend - deployment happens in backend
      )
      setWebAuthnService(service)

      obsidionWallet.registerAuthenticatorService(AUTH_TYPE.WEB_AUTHN, service)
    }
    const initDevModeAuthenticatorService = async () => {
      if (devModeAuthenticatorService) return
      if (currentNetwork?.type !== NETWORK.SANDBOX && !contractService) return

      const service = createDevModeAuthenticatorService(
        obsidionWallet,
        undefined, // No deployer in frontend - deployment happens in backend
        new DevModeAuthenticatorServiceStorageBrowser(),
      )
      setDevModeAuthenticatorService(service)
      obsidionWallet.registerAuthenticatorService(AUTH_TYPE.DEV, service)
    }

    initWebAuthnService()
    initDevModeAuthenticatorService()
  }, [
    obsidionWallet,
    contractService,
    currentNetwork,
    webAuthnAuthenticatorService,
    devModeAuthenticatorService,
  ])

  useEffect(() => {
    const initAuthenticatorService = async () => {
      if (!obsidionWallet || !webAuthnAuthenticatorService || !devModeAuthenticatorService) return

      if (currentNetwork?.type !== NETWORK.SANDBOX && !contractService) return

      const currentAccount = await AccountStorage.get().getCurrentAccount()
      if (!currentAccount) return
      getAuthenticatorService(currentAccount.signKeyConfig.type, obsidionWallet)
    }
    initAuthenticatorService()
  }, [
    webAuthnAuthenticatorService,
    devModeAuthenticatorService,
    obsidionWallet,
    currentNetwork,
    contractService,
  ])

  async function getAuthenticatorService(authType: AUTH_TYPE, obsidionWallet: ObsidionWallet) {
    let service

    if (authType === AUTH_TYPE.WEB_AUTHN) {
      service =
        webAuthnAuthenticatorService ??
        createWebAuthnAuthenticatorService(
          {
            browserStorage: new WebAuthnAuthenticatorServiceStorageWeb(
              storeSecretKeyToLocalStorage,
            ),
            webauthnAPI: new WebAuthnAPIBrowser(),
          },
          obsidionWallet,
          undefined, // No deployer in frontend - deployment happens in backend
        )
    } else if (authType === AUTH_TYPE.DEV) {
      service =
        devModeAuthenticatorService ??
        createDevModeAuthenticatorService(
          obsidionWallet,
          undefined, // No deployer in frontend - deployment happens in backend
          new DevModeAuthenticatorServiceStorageBrowser(),
        )
    }
    setAuthenticatorService(service)
    return service
  }

  useEffect(() => {
    /// Handle WebAuthn modal visibility events
    const handleUnlockModalEvent = (event: CustomEvent) => {
      setShowUnlockModal(event.detail)
    }
    window.addEventListener("webauthn:showModal", handleUnlockModalEvent as EventListener)
    return () => {
      window.removeEventListener("webauthn:showModal", handleUnlockModalEvent as EventListener)
    }
  }, [])

  return {
    webAuthnAuthenticatorService,
    devModeAuthenticatorService,
    showUnlockModal,
    authenticatorService,
    getAuthenticatorService,
  }
}
