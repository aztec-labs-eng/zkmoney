import { useEffect, useRef } from "react"
import { WebAuthnData } from "src/backend/services/AccountStorage"
import { getWalletURL } from "src/utils/constants"

export const CHANNEL_NAME = "obsidion_wallet_channel"

export const ORIGIN_URL = "http://localhost:5173" // https://wallet.obsidion.xyz in prod.

export type MessageType =
  | "FETCH_KEY_REQ_POPUP"
  | "FETCH_KEY_RES_POPUP"
  | "FETCH_KEY_AND_WEBAUTHN_CREDENTIAL_REQ_IFRAME"
  | "FETCH_KEY_AND_WEBAUTHN_CREDENTIAL_RES_IFRAME"

export const MESSAGE_TYPES: Record<MessageType, MessageType> = {
  FETCH_KEY_REQ_POPUP: "FETCH_KEY_REQ_POPUP",
  FETCH_KEY_RES_POPUP: "FETCH_KEY_RES_POPUP",
  FETCH_KEY_AND_WEBAUTHN_CREDENTIAL_REQ_IFRAME: "FETCH_KEY_AND_WEBAUTHN_CREDENTIAL_REQ_IFRAME",
  FETCH_KEY_AND_WEBAUTHN_CREDENTIAL_RES_IFRAME: "FETCH_KEY_AND_WEBAUTHN_CREDENTIAL_RES_IFRAME",
}

export type RemoteWindow = "popup" | "iframe"
export type MessageFrom = RemoteWindow | "main"

export interface MessageSecretKey {
  secretKey: string
}

export interface MessageSecretKeyAndWebAuthnData {
  secretKey: string
  webauthnData: WebAuthnData
}

export type MessagePayload = MessageSecretKey | MessageSecretKeyAndWebAuthnData | null

export interface Message {
  from: MessageFrom
  type: MessageType
  payload: MessagePayload
}

export function useBroadCastChannel() {
  const channelRef = useRef<BroadcastChannel | null>(null)

  useEffect(() => {
    // Create a BroadcastChannel named 'popup_channel'
    channelRef.current = new BroadcastChannel(CHANNEL_NAME)

    return () => {
      // Clean up the channel when the component unmounts
      channelRef.current?.close()
    }
  }, [])

  const sendMessage = (message: Message) => {
    try {
      if (!channelRef.current) {
        console.error("channelRef not found")
        return
      }
      // Add a unique id to the message
      // message.id = crypto.randomUUID()

      // Send the message through BroadcastChannel
      channelRef.current.postMessage(message)
      console.log("BroadcastChannel message sent:", message)
    } catch (error) {
      console.error("Failed to send BroadcastChannel message:", error)
    }
  }

  const isValidOrigin = (origin: string) => {
    return origin === ORIGIN_URL
  }

  const isValidWindow = async (from: MessageFrom) => {
    console.log("isValidWindow: ", from)
    const origin = await getWalletURL()
    if (from === "popup" || from === "iframe") {
      return window.location.origin === origin
    } else if (from === "main") {
      return (
        window.location.origin === origin &&
        (window.location.pathname === "/sign" || window.location.pathname === "/data")
      )
    }
    return false
  }

  // TODO: make this conditional on origin
  // e.g. origin == main -> data null is not allowed
  const isValidMessageData = (data: Message) => {
    console.log("isValidMessageData: ", data)
    return data && typeof data === "object" && isValidType(data.type)
  }

  const isValidType = (type: MessageType) => {
    return (
      type === MESSAGE_TYPES.FETCH_KEY_REQ_POPUP ||
      type === MESSAGE_TYPES.FETCH_KEY_RES_POPUP ||
      type === MESSAGE_TYPES.FETCH_KEY_AND_WEBAUTHN_CREDENTIAL_REQ_IFRAME ||
      type === MESSAGE_TYPES.FETCH_KEY_AND_WEBAUTHN_CREDENTIAL_RES_IFRAME
    )
  }

  const validateEvent = async (event: MessageEvent): Promise<boolean> => {
    if (!isValidOrigin(event.origin)) {
      console.warn(`Unauthorized message origin: ${event.origin}`)
      return false
    }

    if (!isValidWindow(event.data.from)) {
      console.warn("Received message from invalid origin:", event.data.from)
      return false
    }

    if (!isValidMessageData(event.data)) {
      console.warn("Received malformed data via BroadcastChannel:", event.data)
      return false
    }

    return true
  }

  return { channelRef, sendMessage, validateEvent }
}
