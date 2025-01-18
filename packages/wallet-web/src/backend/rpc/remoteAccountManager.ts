import {
  MESSAGE_TYPES,
  Message,
  MessagePayload,
  MessageSecretKey,
  MessageSecretKeyAndWebAuthnData,
  RemoteWindow,
  useBroadCastChannel,
} from "src/hooks/useBroadCastChannel"
import { AccountStorage, WebAuthnData, WebAuthnService } from "../services"
import { useEffect, useRef, useState } from "react"
import { getKernelAccountWalletWithKey, KernelAccountWalletWithKey } from "../kernel"
import { ACCOUNT_ADDRESS_SALT, getWebAuthnModule } from "src/utils"
import { usePXEContext } from "src/contexts"
import { Fr } from "@aztec/circuits.js"
import { getSecretKeyFromLocalStorage, isStoreSecretKeyToLocalStorage } from "src/hooks"

// TODO: when VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE = true and user tiggers popup
// even though the main site is not opened, the secret key should be restored calling webauthn.
// but lets postpone this for now, as priority is not that high.

export const remoteAccountManager = () => {
  const { pxe } = usePXEContext()

  const { channelRef, sendMessage, validateEvent } = useBroadCastChannel()
  const accountStorageRef = useRef<AccountStorage>(new AccountStorage())
  const accountStorage = accountStorageRef.current

  const [kernelAccount, setKernelAccount] = useState<KernelAccountWalletWithKey | undefined>()
  const [iframeStorage, setIframeStorage] = useState<IFrameStorage | undefined>()
  const iframeStorageRef = useRef<IFrameStorage | undefined>(undefined)

  useEffect(() => {
    iframeStorageRef.current = iframeStorage
    console.log("iframeStorage updated: ", iframeStorage)
  }, [iframeStorage])

  const recoverKernelAccount = async (secretKey: string, webauthnData?: WebAuthnData) => {
    if (!pxe) {
      throw new Error("PXE not found")
    }

    if (!secretKey) {
      throw new Error("Secret key not found")
    }

    const webAuthnModule = await getWebAuthnModule(pxe)

    if (!webAuthnModule) {
      throw new Error("WebAuthn module not found")
    }

    const webAuthnService = new WebAuthnService(webAuthnModule, accountStorage)
    const webAuthnAuthenticator = await webAuthnService.getWebAuthnAuthenticator(webauthnData)
    if (!webAuthnAuthenticator) {
      throw new Error("WebAuthn authenticator not found")
    }

    const account = await getKernelAccountWalletWithKey(
      pxe,
      Fr.fromString(secretKey),
      webAuthnAuthenticator,
      ACCOUNT_ADDRESS_SALT,
    )

    if (!account) {
      throw new Error("Account not found")
    }

    setKernelAccount(account)

    // webauthnData exists meaning it's iframe op
    if (webauthnData) {
      const iframeStorage = new IFrameStorage()
      iframeStorage.set(account.getAddress().toString(), {
        secretKey: secretKey,
        webauthnData: webauthnData,
      })
      setIframeStorage(iframeStorage)
    }
  }

  const handleFetchSecretKey = async (from: RemoteWindow, sender?: string) => {
    console.log("handleFetchSecretKey...")

    // In test where VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE = true,
    // just fetch it from local storage
    if (from === "popup") {
      if (isStoreSecretKeyToLocalStorage()) {
        if (!pxe) {
          throw new Error("PXE not found")
        }

        const credentialId =
          accountStorage.getCurrentAccount()?.signKeyConfig.webauthnData.credentialId
        console.log("credentialId: ", credentialId)
        if (!credentialId) {
          throw new Error("No credential id found")
        }

        const secretKey = getSecretKeyFromLocalStorage(credentialId)
        if (secretKey) {
          await recoverKernelAccount(secretKey)
          return
        } else {
          console.warn("secret key not found in local storage")
          return
        }
      } else {
        // Send the FETCH_KEY_REQ_POPUP/IFRAME message
        const message = {
          from,
          type: MESSAGE_TYPES.FETCH_KEY_REQ_POPUP,
          payload: null,
        } as Message
        sendMessage(message)
        console.log("Sent POPUP message")
      }
    } else if (from === "iframe" && sender) {
      console.log("handleFetchSecretKey iframe: ", iframeStorageRef.current, sender)
      const _iframeStorage = iframeStorageRef.current || new IFrameStorage()
      const storage = _iframeStorage.get(sender)
      if (storage) {
        console.log("storage found in iframe: ", storage)
        await recoverKernelAccount(storage.secretKey, storage.webauthnData)
        return
      } else {
        console.log("storage not found in iframe")
        // Send the FETCH_KEY_REQ_POPUP/IFRAME message
        const message = {
          from,
          type: MESSAGE_TYPES.FETCH_KEY_AND_WEBAUTHN_CREDENTIAL_REQ_IFRAME,
          payload: null,
        } as Message

        sendMessage(message)
        console.log("Sent IFRAME message")
      }
    } else {
      console.warn("Unhandled message type in BroadcastChannel:", from)
    }
  }

  const handleSendSecretKey = async (secretKey: string) => {
    console.log("handleSendSecretKey...")
    if (secretKey === "") {
      console.error("secret key is empty")
      return
    }

    // Prepare the message
    const message = {
      from: "popup",
      type: MESSAGE_TYPES.FETCH_KEY_RES_POPUP,
      payload: { secretKey },
    } as Message

    console.log("message in handleLogin: ", message)
    sendMessage(message)

    await accountStorage.reloadAccountStorage()
  }

  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      console.log("Received event in WalletPopup/Iframe: ", event)
      const isValid = await validateEvent(event)
      if (!isValid) {
        console.warn("Invalid message event in WalletPopup/Iframe")
        return
      }
      const type = event.data.type
      console.log("type: ", type)
      const payload: MessagePayload = event.data.payload
      if (!payload) {
        console.warn("payload is null")
        return
      }

      switch (type) {
        case MESSAGE_TYPES.FETCH_KEY_RES_POPUP:
          console.log("payload in WalletPopup: ", payload)
          const popupPayload = payload as MessageSecretKey
          if (popupPayload && popupPayload.secretKey !== "") {
            console.log("Received masterSecretKey:", popupPayload.secretKey)
            await recoverKernelAccount(popupPayload.secretKey)
          } else {
            console.warn("secret key is invalid", popupPayload)
          }

          break

        case MESSAGE_TYPES.FETCH_KEY_AND_WEBAUTHN_CREDENTIAL_RES_IFRAME:
          console.log("payload in WalletIframe: ", payload)
          const iframePayload = payload as MessageSecretKeyAndWebAuthnData
          if (iframePayload && iframePayload.secretKey !== "" && iframePayload.webauthnData) {
            console.log("Received masterSecretKey:", iframePayload.secretKey)
            await recoverKernelAccount(iframePayload.secretKey, iframePayload.webauthnData)
          } else {
            console.warn("secret key and webauthn data is invalid", iframePayload)
          }
          break

        default:
          console.warn("Unhandled message type in BroadcastChannel:", event.data.type)
          break
      }
    }

    channelRef.current?.addEventListener("message", handleMessage)

    // Cleanup function to remove the event listener
    return () => {
      channelRef.current?.removeEventListener("message", handleMessage)
    }
  }, [pxe, accountStorage, channelRef])

  return {
    pxe,
    accountStorage,
    kernelAccount,
    handleSendSecretKey,
    handleFetchSecretKey,
    recoverKernelAccount,
  }
}

type IFrameStorageType = {
  secretKey: string
  webauthnData: WebAuthnData
}

class IFrameStorage {
  private storage: Map<string, IFrameStorageType> = new Map()

  constructor() {
    this.storage = new Map()
  }

  public set(account: string, value: IFrameStorageType) {
    this.storage.set(account, value)
  }

  public get(account: string) {
    if (this.storage.has(account)) {
      return this.storage.get(account)
    }

    return null
  }
}
