import {
  POPUP_MESSAGE_TYPES,
  PopupMessage,
  PopupMessageSecretKey,
  useBroadCastChannel,
} from "src/hooks/useBroadCastChannel"
import { AccountStorage, WebAuthnService } from "../services"
import { useRef, useState } from "react"
import { getKernelAccountWalletWithKey, KernelAccountWalletWithKey } from "../kernel"
import { ACCOUNT_ADDRESS_SALT, getWebAuthnModule } from "src/utils"
import { useConfigContext } from "src/contexts"
import { Fr } from "@aztec/circuits.js"
import { getSecretKeyFromLocalStorage, isStoreSecretKeyToLocalStorage } from "src/hooks"
import { PXE } from "@aztec/circuit-types"

// TODO: when VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE = true and user tiggers popup
// even though the main site is not opened, the secret key should be restored calling webauthn.
// but lets postpone this for now, as priority is not that high.

export const popupAccountManager = () => {
  const { pxe } = useConfigContext()

  const { channelRef, sendMessage, validateEvent } = useBroadCastChannel()
  const accountStorageRef = useRef<AccountStorage>(new AccountStorage())
  const accountStorage = accountStorageRef.current

  const [kernelAccount, setKernelAccount] = useState<KernelAccountWalletWithKey | undefined>()

  const recoverKernelAccount = async (secretKey: string) => {
    if (!pxe) {
      throw new Error("PXE not found")
    }

    const webAuthnAuthenticator = await recoverWebAuthnAuthenticator(pxe)

    const currentAccount = accountStorage.getCurrentAccount()
    console.log("currentAccount: ", currentAccount)

    if (!currentAccount) {
      throw new Error("No accounts found")
    }

    if (!secretKey) {
      throw new Error("Secret key not found")
    }

    const account = await getKernelAccountWalletWithKey(
      pxe,
      Fr.fromString(secretKey),
      webAuthnAuthenticator,
      ACCOUNT_ADDRESS_SALT,
    )

    setKernelAccount(account)
  }

  const recoverWebAuthnAuthenticator = async (pxe: PXE) => {
    const webAuthnModule = await getWebAuthnModule(pxe)

    if (!webAuthnModule) {
      throw new Error("WebAuthn module not found")
    }

    const webAuthnService = new WebAuthnService(webAuthnModule, accountStorage)
    const webAuthnAuthenticator = await webAuthnService.getWebAuthnAuthenticator()
    if (!webAuthnAuthenticator) {
      throw new Error("WebAuthn authenticator not found")
    }

    return webAuthnAuthenticator
  }

  const handleSendSecretKey = async (secretKey: string) => {
    console.log("handleLogin...")
    if (secretKey === "") {
      console.error("secret key is empty")
      return
    }

    // Prepare the message
    const message = {
      from: "popup",
      type: POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP,
      payload: { secretKey },
    } as PopupMessageSecretKey

    console.log("message in handleLogin: ", message)
    sendMessage(message)

    await accountStorage.reloadAccountStorage()
  }

  const handleFetchSecretKey = async () => {
    console.log("handleFetchSecretKey...")

    // In test where VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE = true,
    // just fetch it from local storage
    if (isStoreSecretKeyToLocalStorage()) {
      if (!pxe) {
        throw new Error("PXE not found")
      }

      const webauthnAuthenticator = await recoverWebAuthnAuthenticator(pxe)
      const credentialId = webauthnAuthenticator.getCredentialId()
      const secretKey = getSecretKeyFromLocalStorage(credentialId)
      if (secretKey) {
        await recoverKernelAccount(secretKey)
        return
      } else {
        console.warn("secret key not found in local storage")
        return
      }
    }

    // Send the FETCH_KEY_REQ_POPUP message
    const message = {
      from: "popup",
      type: POPUP_MESSAGE_TYPES.FETCH_KEY_REQ_POPUP,
      payload: "",
    } as PopupMessage

    sendMessage(message)
    console.log("Sent FETCH_KEY_REQ_POPUP request")
  }

  const handleMessage = async (event: MessageEvent) => {
    console.log("Received event in WalletPopup: ", event)
    const isValid = await validateEvent(event)
    if (!isValid) {
      console.warn("Invalid message event in WalletPopup")
      return
    }

    const message: PopupMessageSecretKey = event.data
    console.log("message in handleMessage: ", message)
    switch (message.type) {
      case POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP:
        const payload = message.payload
        console.log("message.payload in WalletPopup: ", payload)
        if (payload && payload.secretKey !== "") {
          console.log("Received masterSecretKey:", payload.secretKey)
          // setSecretKey(payload.secretKey)
          await recoverKernelAccount(payload.secretKey)
        } else {
          console.warn("secret key is invalid", payload)
        }
        break
      default:
        console.warn("Unhandled message type in BroadcastChannel:", message.type)
        break
    }

    channelRef.current?.removeEventListener("message", handleMessage)
  }

  // Add event listener
  channelRef.current?.addEventListener("message", handleMessage)

  return {
    pxe,
    accountStorage,
    kernelAccount,
    handleSendSecretKey,
    handleFetchSecretKey,
    recoverKernelAccount,
  }
}
