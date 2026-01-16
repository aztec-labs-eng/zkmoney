import { useEffect, useState } from "react"
import {
  ObsidionAuthenticatorService,
  DevModeAuthenticatorService,
  WebAuthnAuthenticatorService,
  createWebAuthnAuthenticatorService,
  createDevModeAuthenticatorService,
  AUTH_TYPE,
  ObsidionWallet,
  ContractService,
  DEFAULT_CONTRACTS,
} from "@obsidion/sdk"
import {
  useAztecContext,
  useContractServiceContext,
  AccountStorage,
  DevModeAuthenticatorServiceStorageBrowser,
  NETWORK,
  NetworkStorage,
} from "@obsidion/front-core"
import { WebAuthnAPIBrowser, WebAuthnAuthenticatorServiceStorageWeb } from "src/backend"
import { BaseAccount } from "@aztec/aztec.js/account"

const storeSecretKeyToLocalStorage =
  import.meta.env.VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE === "true"

export const useAuthenticator = () => {
  const { obsidionWallet, currentNetwork } = useAztecContext()
  const { contractService, obsidionDeployer, getObsidionDeployer } = useContractServiceContext()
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
      if (currentNetwork?.type === NETWORK.SANDBOX) {
        if (!obsidionDeployer) return
      } else {
        if (!contractService) return
      }

      const service = createWebAuthnAuthenticatorService(
        {
          browserStorage: new WebAuthnAuthenticatorServiceStorageWeb(storeSecretKeyToLocalStorage),
          webauthnAPI: new WebAuthnAPIBrowser(),
        },
        obsidionWallet,
        obsidionDeployer,
      )
      setWebAuthnService(service)

      obsidionWallet.registerAuthenticatorService(AUTH_TYPE.WEB_AUTHN, service)
    }
    const initDevModeAuthenticatorService = async () => {
      if (devModeAuthenticatorService) return
      if (currentNetwork?.type === NETWORK.SANDBOX) {
        if (!obsidionDeployer) return
      } else {
        if (!contractService) return
      }
      const service = createDevModeAuthenticatorService(
        obsidionWallet,
        obsidionDeployer,
        new DevModeAuthenticatorServiceStorageBrowser(),
      )
      setDevModeAuthenticatorService(service)
      obsidionWallet.registerAuthenticatorService(AUTH_TYPE.DEV, service)
    }

    initWebAuthnService()
    initDevModeAuthenticatorService()
  }, [
    obsidionWallet,
    obsidionDeployer,
    contractService,
    currentNetwork,
    webAuthnAuthenticatorService,
    devModeAuthenticatorService,
  ])

  useEffect(() => {
    const initAuthenticatorService = async () => {
      if (!obsidionWallet || !webAuthnAuthenticatorService || !devModeAuthenticatorService) return

      if (currentNetwork?.type === NETWORK.SANDBOX) {
        if (!obsidionDeployer) return
      } else {
        if (!contractService) return
      }
      const currentAccount = await AccountStorage.get().getCurrentAccount()
      if (!currentAccount) return
      getAuthenticatorService(currentAccount.signKeyConfig.type, obsidionWallet, obsidionDeployer)
    }
    initAuthenticatorService()
  }, [
    webAuthnAuthenticatorService,
    devModeAuthenticatorService,
    obsidionWallet,
    currentNetwork,
    obsidionDeployer,
    contractService,
  ])

  async function getAuthenticatorService(
    authType: AUTH_TYPE,
    obsidionWallet: ObsidionWallet,
    obsidionDeployer?: BaseAccount,
  ) {
    let service

    const network = await NetworkStorage.get().getNetwork()
    if (network?.type === NETWORK.SANDBOX && !obsidionDeployer) {
      obsidionDeployer = await getObsidionDeployer(obsidionWallet)
    }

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
          obsidionDeployer,
        )
    } else if (authType === AUTH_TYPE.DEV) {
      service =
        devModeAuthenticatorService ??
        // createDevModeAuthenticatorService({
        //   wallet: obsidionWallet,
        //   deployer: obsidionDeployer,
        //   browserStorage: new DevModeAuthenticatorServiceStorageBrowser(),
        // })
        createDevModeAuthenticatorService(
          obsidionWallet,
          obsidionDeployer,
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
