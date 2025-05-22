import { useEffect, useState, useRef } from "react"
import { useNetworkContext, useObsidionDeployerContext } from "src/contexts"
import {
  AccountStorage,
  WebAuthnAuthenticatorService,
  KernelAuthenticatorService,
  DevModeAuthenticatorService,
  createWebAuthnAuthenticatorService,
  FeePaymentService,
  createDevModeAuthenticatorService,
  DevModeAuthenticatorServiceStorageBrowser,
  WebAuthnAPIBrowser,
  WebAuthnAuthenticatorServiceStorageWeb,
  AUTH_TYPE,
} from "src/backend"
import { AccountWallet, AztecNode, PXE } from "@aztec/aztec.js"
import { getObsidionDeployer } from "src/utils/obsidionDeployer"

export const useAuthenticator = () => {
  const { pxe, aztecNode, currentNetwork } = useNetworkContext()
  const { obsidionDeployer } = useObsidionDeployerContext()
  const [webAuthnAuthenticatorService, setWebAuthnService] =
    useState<WebAuthnAuthenticatorService | null>(null)
  const [devModeAuthenticatorService, setDevModeAuthenticatorService] =
    useState<DevModeAuthenticatorService | null>(null)
  const [showUnlockModal, setShowUnlockModal] = useState<boolean>(false)

  const [authenticatorService, setAuthenticatorService] = useState<
    KernelAuthenticatorService | undefined
  >(undefined)
  const authenticatorServiceRef = useRef<KernelAuthenticatorService | undefined>(undefined)

  useEffect(() => {
    console.log("currentNetwork in useAuthenticator", currentNetwork)
    if (!currentNetwork?.isInitialized) return
    const initWebAuthnService = async () => {
      console.log("initWebAuthnService in useAuthenticator]: ", obsidionDeployer)
      if (!pxe || !aztecNode || !obsidionDeployer) return

      const feeService = new FeePaymentService(pxe, obsidionDeployer.getAddress())
      const service = createWebAuthnAuthenticatorService(
        feeService,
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

      const feeService = new FeePaymentService(pxe, obsidionDeployer.getAddress())
      const service = createDevModeAuthenticatorService(feeService, {
        deployer: obsidionDeployer,
        browserStorage: new DevModeAuthenticatorServiceStorageBrowser(),
      })
      setDevModeAuthenticatorService(service)
    }

    initWebAuthnService()
    initDevModeAuthenticatorService()
  }, [pxe, aztecNode, currentNetwork, obsidionDeployer])

  useEffect(() => {
    if (!pxe || !aztecNode || !obsidionDeployer) return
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
    console.log("getAuthenticatorService in useAuthenticator", authType)
    let service

    if (!obsidionDeployer) {
      obsidionDeployer = await getObsidionDeployer(pxe, aztecNode)
    }
    if (!obsidionDeployer) {
      throw new Error("Obsidion deployer not found")
    }
    const feeService = new FeePaymentService(pxe, obsidionDeployer.getAddress())

    if (authType === AUTH_TYPE.WEB_AUTHN) {
      service =
        webAuthnAuthenticatorService ??
        createWebAuthnAuthenticatorService(
          feeService,
          {
            browserStorage: new WebAuthnAuthenticatorServiceStorageWeb(),
            webauthnAPI: new WebAuthnAPIBrowser(),
          },
          obsidionDeployer,
        )
    } else if (authType === AUTH_TYPE.DEV) {
      service =
        devModeAuthenticatorService ??
        createDevModeAuthenticatorService(feeService, {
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
    showUnlockModal,
    authenticatorService,
    authenticatorServiceRef,
    getAuthenticatorService,
  }
}
