import { useEffect, useState } from "react"
import { useNetworkContext } from "src/contexts"
import {
  AccountStorage,
  WebAuthnServiceService,
  KernelAuthenticatorService,
  DevModeAuthenticatorService,
} from "src/backend"
import { SIGN_KEY_TYPE } from "src/types"
import { AztecNode, PXE } from "@aztec/aztec.js"
import { useRef } from "react"

export const useAuthenticator = () => {
  const { pxe, aztecNode } = useNetworkContext()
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
      if (!pxe || !aztecNode) return

      const service = new WebAuthnServiceService(pxe, aztecNode)
      setWebAuthnService(service)
    }

    const initDevModeAuthenticatorService = () => {
      if (!pxe || !aztecNode) return
      const service = new DevModeAuthenticatorService(pxe, aztecNode)
      setDevModeAuthenticatorService(service)
    }

    initiWebAuthnService()
    initDevModeAuthenticatorService()
  }, [pxe, aztecNode])

  useEffect(() => {
    if (!pxe || !aztecNode) return
    const currentAccount = AccountStorage.getCurrentAccount()
    if (!currentAccount) return

    getAuthenticatorService(currentAccount.signKeyConfig.type, pxe, aztecNode)
  }, [webAuthnAuthenticatorService, devModeAuthenticatorService, pxe, aztecNode])

  async function getAuthenticatorService(
    signKeyType: SIGN_KEY_TYPE,
    pxe: PXE,
    aztecNode: AztecNode,
  ) {
    let service
    if (signKeyType === SIGN_KEY_TYPE.WEB_AUTHN) {
      service = webAuthnAuthenticatorService ?? new WebAuthnServiceService(pxe, aztecNode)
    } else if (signKeyType === SIGN_KEY_TYPE.DEV) {
      service = devModeAuthenticatorService ?? new DevModeAuthenticatorService(pxe, aztecNode)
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
