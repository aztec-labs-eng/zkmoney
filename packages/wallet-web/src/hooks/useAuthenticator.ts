import { useEffect, useState, useRef } from "react"
import { useNetworkContext, useContractServiceContext } from "src/contexts"
import {
  AccountStorage,
  WebAuthnAuthenticatorService,
  ObsidionAuthenticatorService,
  DevModeAuthenticatorService,
  createWebAuthnAuthenticatorService,
  createDevModeAuthenticatorService,
  DevModeAuthenticatorServiceStorageBrowser,
  WebAuthnAPIBrowser,
  WebAuthnAuthenticatorServiceStorageWeb,
  AUTH_TYPE,
  getObsidionDeployerFPCWallet,
} from "src/backend"
import { AccountWallet, AztecNode, PXE } from "@aztec/aztec.js"

export const useAuthenticator = () => {
  const { pxe, aztecNode } = useNetworkContext()
  const { obsidionDeployer } = useContractServiceContext()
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
      if (!pxe || !aztecNode || !obsidionDeployer) return

      const service = createWebAuthnAuthenticatorService(
        {
          browserStorage: new WebAuthnAuthenticatorServiceStorageWeb(),
          webauthnAPI: new WebAuthnAPIBrowser(),
        },
        obsidionDeployer,
      )
      setWebAuthnService(service)
    }

    const initDevModeAuthenticatorService = async () => {
      if (!pxe || !aztecNode || !obsidionDeployer) return

      const service = createDevModeAuthenticatorService({
        deployer: obsidionDeployer,
        browserStorage: new DevModeAuthenticatorServiceStorageBrowser(),
      })
      setDevModeAuthenticatorService(service)
    }

    initWebAuthnService()
    initDevModeAuthenticatorService()
  }, [pxe, aztecNode, obsidionDeployer])

  useEffect(() => {
    if (
      !pxe ||
      !aztecNode ||
      !obsidionDeployer ||
      !webAuthnAuthenticatorService ||
      !devModeAuthenticatorService
    )
      return
    const currentAccount = AccountStorage.getCurrentAccount()
    if (!currentAccount) return

    getAuthenticatorService(currentAccount.signKeyConfig.type, pxe, aztecNode, obsidionDeployer)
  }, [webAuthnAuthenticatorService, devModeAuthenticatorService, pxe, aztecNode, obsidionDeployer])

  async function getAuthenticatorService(
    authType: AUTH_TYPE,
    pxe: PXE,
    aztecNode: AztecNode,
    obsidionDeployer?: AccountWallet,
  ) {
    let service
    if (!obsidionDeployer) {
      obsidionDeployer = await getObsidionDeployerFPCWallet(pxe, aztecNode)
    }
    if (!obsidionDeployer) {
      throw new Error("Obsidion deployer not found")
    }

    if (authType === AUTH_TYPE.WEB_AUTHN) {
      service =
        webAuthnAuthenticatorService ??
        createWebAuthnAuthenticatorService(
          {
            browserStorage: new WebAuthnAuthenticatorServiceStorageWeb(),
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
    // Handle WebAuthn modal visibility events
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
