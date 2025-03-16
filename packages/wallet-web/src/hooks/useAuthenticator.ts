import { useEffect, useState } from "react"
import { useNetworkContext } from "src/contexts"
import {
  AccountStorage,
  KernelAuthenticatorInterface,
  KernelAuthenticatorService,
  WebAuthnServiceService,
} from "src/backend"
import { SIGN_KEY_TYPE } from "src/types"

export const useAuthenticator = () => {
  const { pxe } = useNetworkContext()
  const [webAuthnService, setWebAuthnService] = useState<WebAuthnServiceService | null>(null)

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
    const initAuthenticatorService = () => {
      const currentAccount = AccountStorage.getCurrentAccount()
      if (!currentAccount) return
      if (currentAccount.signKeyConfig.type === SIGN_KEY_TYPE.WEB_AUTHN) {
        if (!webAuthnService) return
        setAuthenticatorService(webAuthnService)
      } else if (currentAccount.signKeyConfig.type === SIGN_KEY_TYPE.DEV) {
        // TODO: implement other auth types
      }
    }

    initAuthenticatorService()
  }, [webAuthnService])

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
      if (!webAuthnService) return null
      return webAuthnService
    } else if (signKeyType === SIGN_KEY_TYPE.DEV) {
      // TODO: implement other auth types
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

//// For testing purposes ////
// avoid invoking webAuthn at every update.
