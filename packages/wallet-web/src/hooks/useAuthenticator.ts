import { useEffect, useState } from "react"
import { useNetworkContext } from "src/contexts"
import {
  AccountStorage,
  KernelAuthenticatorInterface,
  WebAuthnServiceService,
  KernelAuthenticatorService,
  DevModeAuthenticatorService,
} from "src/backend"
import { SIGN_KEY_TYPE } from "src/types"

export const useAuthenticator = () => {
  const { pxe } = useNetworkContext()
  const [webAuthnAuthenticatorService, setWebAuthnService] =
    useState<WebAuthnServiceService | null>(null)
  const [devModeAuthenticatorService, setDevModeAuthenticatorService] =
    useState<DevModeAuthenticatorService | null>(null)
  const [showUnlockModal, setShowUnlockModal] = useState<boolean>(false)
  const [kernelAuthenticator, setKernelAuthenticator] =
    useState<KernelAuthenticatorInterface | null>(null)
  const [authenticatorService, setAuthenticatorService] = useState<
    KernelAuthenticatorService | undefined
  >(undefined)

  useEffect(() => {
    const initiWebAuthnService = () => {
      if (!pxe) return
      console.log("initializeWebAuthnService...")

      const service = new WebAuthnServiceService(pxe)
      setWebAuthnService(service)
      console.log("WebAuthnService initialized.")
    }

    initiWebAuthnService()
  }, [pxe])

  useEffect(() => {
    const initDevModeAuthenticatorService = () => {
      if (!pxe) return
      const service = new DevModeAuthenticatorService(pxe)
      setDevModeAuthenticatorService(service)
    }

    initDevModeAuthenticatorService()
  }, [pxe])

  useEffect(() => {
    const initAuthenticatorService = () => {
      const currentAccount = AccountStorage.getCurrentAccount()
      if (!currentAccount) return
      if (currentAccount.signKeyConfig.type === SIGN_KEY_TYPE.WEB_AUTHN) {
        if (!webAuthnAuthenticatorService) return
        setAuthenticatorService(webAuthnAuthenticatorService)
      } else if (currentAccount.signKeyConfig.type === SIGN_KEY_TYPE.DEV) {
        if (!devModeAuthenticatorService) return
        setAuthenticatorService(devModeAuthenticatorService)
      }
    }

    initAuthenticatorService()
  }, [webAuthnAuthenticatorService, devModeAuthenticatorService])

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

  async function getAuthenticatorService(signKeyType: SIGN_KEY_TYPE) {
    console.log("getAuthenticator...")

    if (signKeyType === SIGN_KEY_TYPE.WEB_AUTHN) {
      if (!webAuthnAuthenticatorService) return null
      setAuthenticatorService(webAuthnAuthenticatorService)
      return webAuthnAuthenticatorService
    } else if (signKeyType === SIGN_KEY_TYPE.DEV) {
      if (!devModeAuthenticatorService) return null
      setAuthenticatorService(devModeAuthenticatorService)
      return devModeAuthenticatorService
    }
  }

  return {
    showUnlockModal,
    authenticatorService,
    kernelAuthenticator,
    getAuthenticatorService,
    setKernelAuthenticator,
  }
}
