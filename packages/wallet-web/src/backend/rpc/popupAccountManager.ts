import { Fr } from "@aztec/circuits.js"
import { useEffect } from "react"
import {
  POPUP_MESSAGE_TYPES,
  PopupMessage,
  PopupMessageSecretKey,
  useAuthenticator,
  useBroadCastChannel,
} from "src/hooks"
import { getKernelAccountWallet, KernelAccountWalletWithKey, AccountStorage } from "src/backend"
import { ACCOUNT_ADDRESS_SALT } from "src/utils"
import { useNetworkContext } from "src/contexts"
import { assert } from "ts-essentials"

// TODO: when VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE = true and user tiggers popup
// even though the main site is not opened, the secret key should be restored calling webauthn.
// but lets postpone this for now, as priority is not that high.

export const popupAccountManager = () => {
  const { pxe } = useNetworkContext()
  const { channelRef, sendMessage, validateEvent } = useBroadCastChannel()
  const { getAuthenticatorService } = useAuthenticator()

  const recoverKernelAccount = async (secretKey: string) => {
    try {
      assert(pxe, "PXE not found")
      assert(secretKey, "Secret key not found")

      const accountState = AccountStorage.getCurrentAccount()
      assert(accountState, "Current account not found")

      const authenticatorService = await getAuthenticatorService(
        accountState.signKeyConfig.type,
        pxe,
      )
      assert(authenticatorService, "Authenticator service not found")

      const kernelAuthenticator = await authenticatorService.getAuthenticator()
      assert(kernelAuthenticator, "kernelAuthenticator not found")

      const account = await getKernelAccountWallet(
        pxe,
        Fr.fromString(secretKey),
        kernelAuthenticator,
        ACCOUNT_ADDRESS_SALT,
      )

      console.log("kernel account recovered: ", account.getAddress().toString())
      return account
    } catch (e) {
      console.error("Error in recoverKernelAccount: ", e)
      throw e
    }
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
              if (!account) {
                console.log("account not found")
                return
              }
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
    // authenticatorService,
    handleSendSecretKey,
    handleGetAccount,
  }
}
