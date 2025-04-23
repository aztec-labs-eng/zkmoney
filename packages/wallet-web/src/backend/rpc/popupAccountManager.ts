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
import { CompleteAddress, Fr } from "@aztec/aztec.js"
import { useState } from "react"

// TODO: when VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE = true and user tiggers popup
// even though the main site is not opened, the secret key should be restored calling webauthn.
// but lets postpone this for now, as priority is not that high.

export const popupAccountManager = () => {
  const { pxe } = useNetworkContext()
  const { channelRef, sendMessage, validateEvent } = useBroadCastChannel()
  const { getAuthenticatorService } = useAuthenticator()
  const [fetchSecretKeyTimeout, setFetchSecretKeyTimeout] = useState<boolean>(false)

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
        {
          completeAddress: await CompleteAddress.fromString(accountState.completeAddress),
        },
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

    // Create a timeout that will trigger after 10 seconds
    let timeoutId: NodeJS.Timeout

    return new Promise<KernelAccountWalletWithKey>((resolve, reject) => {
      // Set 10 second timeout
      timeoutId = setTimeout(() => {
        // If this executes, the secret key fetch is taking too long
        setFetchSecretKeyTimeout(true)
        // Note: We don't reject the promise here as we still want to wait for the response
        console.log("Secret key fetch timeout reached (10s)")
      }, 10000)

      // In test where VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE = true,
      // just fetch it from local storage
      // Set up message handler for the response
      const messageHandler = async (event: MessageEvent) => {
        const isValid = await validateEvent(event)
        if (!isValid) return

        const message: PopupMessageSecretKey = event.data
        if (message.type === POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP) {
          channelRef.current?.removeEventListener("message", messageHandler)

          // Clear the timeout since we got a response
          clearTimeout(timeoutId)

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
    }).finally(() => {
      // Ensure timeout is cleared if promise resolves or rejects quickly
      clearTimeout(timeoutId)
    })
  }

  return {
    fetchSecretKeyTimeout,
    handleSendSecretKey,
    handleGetAccount,
  }
}
