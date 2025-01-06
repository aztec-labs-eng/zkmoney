import { useEffect, useRef } from "react"

export const POPUP_CHANNEL_NAME = "popup_channel"

export const ORIGIN_URL = "http://localhost:5173" // https://wallet.obsidion.xyz in prod.

export const POPUP_MESSAGE_TYPES = {
  FETCH_KEY_REQ_POPUP: "FETCH_KEY_REQ_POPUP",
  FETCH_KEY_RES_POPUP: "FETCH_KEY_RES_POPUP",
}

export type PopupMessageFrom = "popup" | "original"

export type PopupMessageType = "FETCH_KEY_REQ_POPUP" | "FETCH_KEY_RES_POPUP"

export interface PopupMessage {
  from: PopupMessageFrom
  type: PopupMessageType
  payload: any
}

export interface PopupMessageSecretKey extends PopupMessage {
  payload: { secretKey: string } | null
}

export function useBroadCastChannel() {
  const channelRef = useRef<BroadcastChannel | null>(null)

  useEffect(() => {
    // Create a BroadcastChannel named 'popup_channel'
    channelRef.current = new BroadcastChannel(POPUP_CHANNEL_NAME)

    return () => {
      // Clean up the channel when the component unmounts
      channelRef.current?.close()
    }
  }, [])

  const sendMessage = (message: PopupMessage) => {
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

  const isValidWindow = (from: PopupMessageFrom) => {
    if (from === "popup") {
      return window.location.origin === ORIGIN_URL
    } else if (from === "original") {
      return window.location.origin === ORIGIN_URL && window.location.pathname === "/sign"
    }
    return false
  }

  const isValidMessageData = (data: PopupMessage) => {
    console.log("isValidMessageData: ", data)
    return data && typeof data === "object" && isValidType(data.type) && data.payload !== null
  }

  const isValidType = (type: PopupMessageType) => {
    return (
      type === POPUP_MESSAGE_TYPES.FETCH_KEY_REQ_POPUP ||
      type === POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP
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
