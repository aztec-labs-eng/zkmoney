import {
  POPUP_MESSAGE_TYPES,
  PopupMessage,
  PopupMessageSecretKey,
  useBroadCastChannel,
} from "src/hooks/useBroadCastChannel"
import { AccountStorage, AccountTokenService, WebAuthnService } from "../services"
import { useEffect, useRef, useState } from "react"
import { getKernelAccountWallet, KernelAccountWalletWithKey } from "src/backend"
import { ACCOUNT_ADDRESS_SALT, getWebAuthnModule } from "src/utils"
import { usePXEContext } from "src/contexts"
import { Fr } from "@aztec/circuits.js"
import { getSecretKeyFromLocalStorage, isStoreSecretKeyToLocalStorage } from "src/hooks"
import { assert } from "ts-essentials"

// TODO: when VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE = true and user tiggers popup
// even though the main site is not opened, the secret key should be restored calling webauthn.
// but lets postpone this for now, as priority is not that high.

export const popupAccountManager = () => {
  const { pxe } = usePXEContext()

  const { channelRef, sendMessage, validateEvent } = useBroadCastChannel()
  const accountStorageRef = useRef<AccountStorage>(new AccountStorage())
  const accountStorage = accountStorageRef.current

  const [kernelAccount, setKernelAccount] = useState<KernelAccountWalletWithKey | undefined>()
  const [accountTokenService, setAccountTokenService] = useState<AccountTokenService | undefined>()
  useEffect(() => {
    if (pxe && kernelAccount) {
      const accountTokenService = new AccountTokenService(pxe, kernelAccount)
      console.log("accountTokenService: ", accountTokenService)
      setAccountTokenService(accountTokenService)
    }
  }, [pxe, kernelAccount])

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

    setKernelAccount(account)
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

  const handleFetchSecretKey = async () => {
    console.log("handleFetchSecretKey...")

    // In test where VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE = true,
    // just fetch it from local storage
    if (isStoreSecretKeyToLocalStorage()) {
      assert(pxe, "PXE not found")

      const credentialId =
        AccountStorage.getCurrentAccount()?.signKeyConfig.webauthnData.credentialId
      console.log("credentialId: ", credentialId)
      assert(credentialId, "No credential id found")

      const secretKey = getSecretKeyFromLocalStorage(credentialId)
      console.log("secretKey: ", secretKey)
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
        case POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP:
          const payload = message.payload
          console.log("message.payload in WalletPopup: ", payload)
          if (payload && payload.secretKey !== "") {
            console.log("Received masterSecretKey:", payload.secretKey)
            await recoverKernelAccount(payload.secretKey)
          } else {
            console.warn("secret key is invalid", payload)
          }
          break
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
  }, [pxe, accountStorage, channelRef])

  return {
    pxe,
    accountStorage,
    kernelAccount,
    accountTokenService,
    handleSendSecretKey,
    handleFetchSecretKey,
    recoverKernelAccount,
  }
}
