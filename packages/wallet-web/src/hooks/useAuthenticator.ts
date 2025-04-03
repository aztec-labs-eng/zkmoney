import { useEffect, useState } from "react"
import { useNetworkContext } from "src/contexts"
import {
  AccountStorage,
  WebAuthnServiceService,
  KernelAuthenticatorService,
  DevModeAuthenticatorService,
} from "src/backend"
import { SIGN_KEY_TYPE } from "src/types"
import { PXE } from "@aztec/aztec.js"
import { useRef } from "react"

export const useAuthenticator = () => {
  const { pxe } = useNetworkContext()
  const [webAuthnAuthenticatorService, setWebAuthnService] =
    useState<WebAuthnServiceService | null>(null)
  const [devModeAuthenticatorService, setDevModeAuthenticatorService] =
    useState<DevModeAuthenticatorService | null>(null)
  const [showUnlockModal, setShowUnlockModal] = useState<boolean>(false)

  const [authenticatorService, setAuthenticatorService] = useState<
    KernelAuthenticatorService | undefined
  >(undefined)
  const authenticatorServiceRef = useRef<KernelAuthenticatorService | undefined>(undefined)

  useEffect(() => {
    const initiWebAuthnService = () => {
      if (!pxe) return
      console.log("initializeWebAuthnService...")

      const service = new WebAuthnServiceService(pxe)
      setWebAuthnService(service)
      console.log("WebAuthnService initialized.")
    }

    const initDevModeAuthenticatorService = () => {
      if (!pxe) return
      const service = new DevModeAuthenticatorService(pxe)
      setDevModeAuthenticatorService(service)
    }

    initiWebAuthnService()
    initDevModeAuthenticatorService()
  }, [pxe])

  useEffect(() => {
    if (!pxe) return
    const currentAccount = AccountStorage.getCurrentAccount()
    if (!currentAccount) return

    getAuthenticatorService(currentAccount.signKeyConfig.type, pxe)
  }, [webAuthnAuthenticatorService, devModeAuthenticatorService, pxe])

  async function getAuthenticatorService(signKeyType: SIGN_KEY_TYPE, pxe: PXE) {
    console.log("getAuthenticator...")

    let service
    if (signKeyType === SIGN_KEY_TYPE.WEB_AUTHN) {
      service = webAuthnAuthenticatorService ?? new WebAuthnServiceService(pxe)
    } else if (signKeyType === SIGN_KEY_TYPE.DEV) {
      service = devModeAuthenticatorService ?? new DevModeAuthenticatorService(pxe)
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
