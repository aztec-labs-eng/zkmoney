import {
  POPUP_MESSAGE_TYPES,
  PopupMessage,
  PopupMessageSecretKey,
  useBroadCastChannel,
  getSecretKeyFromLocalStorage,
  isStoreSecretKeyToLocalStorage,
} from "src/hooks"
import { AccountStorage, WebAuthnService } from "../services"
import { useEffect } from "react"
import { getKernelAccountWallet, KernelAccountWalletWithKey } from "src/backend"
import { ACCOUNT_ADDRESS_SALT, getWebAuthnModule } from "src/utils"
import { useNetworkContext } from "src/contexts"
import { Fr } from "@aztec/circuits.js"
import { assert } from "ts-essentials"

// TODO: when VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE = true and user tiggers popup
// even though the main site is not opened, the secret key should be restored calling webauthn.
// but lets postpone this for now, as priority is not that high.

export const popupAccountManager = () => {
  const { pxe } = useNetworkContext()
  const { channelRef, sendMessage, validateEvent } = useBroadCastChannel()

  const recoverKernelAccount = async (secretKey: string) => {
    assert(pxe, "PXE not found")
    assert(secretKey, "Secret key not found")

    const webAuthnModule = await getWebAuthnModule(pxe)
    assert(webAuthnModule, "WebAuthn module not found")

    const webAuthnService = new WebAuthnService(webAuthnModule)
    const webAuthnAuthenticator = await webAuthnService.getWebAuthnAuthenticator()
    assert(webAuthnAuthenticator, "webAuthnAuthenticator not found")

    const account = await getKernelAccountWallet(
      pxe,
      Fr.fromString(secretKey),
      webAuthnAuthenticator,
      ACCOUNT_ADDRESS_SALT,
    )

    console.log("kernel account recovered: ", account.getAddress().toString())
    return account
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

    AccountStorage.refreshAccounts()
  }

  const handleGetAccount = async () => {
    console.log("handleFetchSecretKey...")

    return new Promise<KernelAccountWalletWithKey>((resolve, reject) => {
      // In test where VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE = true,
      // just fetch it from local storage
      if (isStoreSecretKeyToLocalStorage()) {
        try {
          assert(pxe, "PXE not found")

          const currentAccount = AccountStorage.getCurrentAccount()
          assert(currentAccount, "No current account found")

          const credentialId = currentAccount.signKeyConfig.webauthnData.credentialId
          console.log("credentialId: ", credentialId)
          assert(credentialId, "No credential id found")

          const secretKey = getSecretKeyFromLocalStorage(credentialId)
          console.log("secretKey: ", secretKey)
          if (secretKey) {
            recoverKernelAccount(secretKey)
              .then((account) => resolve(account))
              .catch(reject)
            return
          } else {
            console.warn("secret key not found in local storage")
            reject(new Error("Secret key not found in local storage"))
            return
          }
        } catch (error) {
          reject(error)
          return
        }
      }

      // Set up message handler for the response
      const messageHandler = async (event: MessageEvent) => {
        const isValid = await validateEvent(event)
        if (!isValid) return

        const message: PopupMessageSecretKey = event.data
        if (message.type === POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP) {
          channelRef.current?.removeEventListener("message", messageHandler)

          const payload = message.payload
          if (payload && payload.secretKey !== "") {
            try {
              const account = await recoverKernelAccount(payload.secretKey)
              resolve(account)
            } catch (error) {
              reject(error)
            }
          } else {
            reject(new Error("Invalid secret key received"))
          }
        }
      }

      // Add temporary message handler
      channelRef.current?.addEventListener("message", messageHandler)

      // Send the FETCH_KEY_REQ_POPUP message
      const message = {
        from: "popup",
        type: POPUP_MESSAGE_TYPES.FETCH_KEY_REQ_POPUP,
        payload: "",
      } as PopupMessage

      sendMessage(message)
      console.log("Sent FETCH_KEY_REQ_POPUP request")
    })
  }

  useEffect(() => {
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
        case POPUP_MESSAGE_TYPES.WC_LOAD_REQ:
          console.log("WC_LOAD_REQ received and ignored")
          break
        default:
          console.warn("Unhandled message type in BroadcastChannel:", message.type)
          break
      }
    }

    channelRef.current?.addEventListener("message", handleMessage)
    return () => {
      channelRef.current?.removeEventListener("message", handleMessage)
    }
  }, [channelRef])

  return {
    pxe,
    handleSendSecretKey,
    handleGetAccount,
  }
}
