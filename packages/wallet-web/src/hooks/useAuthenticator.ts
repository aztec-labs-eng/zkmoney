import { useEffect, useState } from "react"
import { AccountWallet, AztecNode, PXE } from "@aztec/aztec.js"
import {
  ObsidionAuthenticatorService,
  DevModeAuthenticatorService,
  WebAuthnAuthenticatorService,
  createWebAuthnAuthenticatorService,
  createDevModeAuthenticatorService,
  AUTH_TYPE,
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

const storeSecretKeyToLocalStorage =
  import.meta.env.VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE === "true"

export const useAuthenticator = () => {
  const { pxe, aztecNode, currentNetwork } = useAztecContext()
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
        obsidionDeployer,
      )
      setWebAuthnService(service)
    }
    const initDevModeAuthenticatorService = async () => {
      if (devModeAuthenticatorService) return
      if (currentNetwork?.type === NETWORK.SANDBOX) {
        if (!obsidionDeployer) return
      } else {
        if (!contractService) return
      }
      const service = createDevModeAuthenticatorService({
        deployer: obsidionDeployer,
        browserStorage: new DevModeAuthenticatorServiceStorageBrowser(),
      })
      setDevModeAuthenticatorService(service)
    }

    initWebAuthnService()
    initDevModeAuthenticatorService()
  }, [
    obsidionDeployer,
    contractService,
    currentNetwork,
    webAuthnAuthenticatorService,
    devModeAuthenticatorService,
  ])

  useEffect(() => {
    const initAuthenticatorService = async () => {
      if (!pxe || !aztecNode || !webAuthnAuthenticatorService || !devModeAuthenticatorService)
        return

      if (currentNetwork?.type === NETWORK.SANDBOX) {
        if (!obsidionDeployer) return
      } else {
        if (!contractService) return
      }
      const currentAccount = await AccountStorage.get().getCurrentAccount()
      if (!currentAccount) return
      getAuthenticatorService(currentAccount.signKeyConfig.type, pxe, aztecNode, obsidionDeployer)
    }
    initAuthenticatorService()
  }, [
    webAuthnAuthenticatorService,
    devModeAuthenticatorService,
    pxe,
    aztecNode,
    currentNetwork,
    obsidionDeployer,
    contractService,
  ])

  async function getAuthenticatorService(
    authType: AUTH_TYPE,
    pxe: PXE,
    aztecNode: AztecNode,
    obsidionDeployer?: AccountWallet,
  ) {
    let service

    const network = await NetworkStorage.get().getNetwork()
    if (network?.type === NETWORK.SANDBOX && !obsidionDeployer) {
      obsidionDeployer = await getObsidionDeployer(pxe, aztecNode)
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
          obsidionDeployer,
        )
    } else if (authType === AUTH_TYPE.DEV) {
      service =
        devModeAuthenticatorService ??
        createDevModeAuthenticatorService({
          deployer: obsidionDeployer,
          browserStorage: new DevModeAuthenticatorServiceStorageBrowser(),
        })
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
