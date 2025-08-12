import { useEffect, useRef } from "react"
import { getWalletURL } from "src/utils/constants"

export const POPUP_CHANNEL_NAME = "popup_channel"

export const POPUP_MESSAGE_TYPES = {
  FETCH_KEY_REQ_POPUP: "FETCH_KEY_REQ_POPUP",
  FETCH_KEY_RES_POPUP: "FETCH_KEY_RES_POPUP",
  OBSIDION_LOAD_BRIDGE_REQ: "OBSIDION_LOAD_BRIDGE_REQ",
  OBSIDION_LOAD_ASSET_REQ: "OBSIDION_LOAD_ASSET_REQ",
  OBSIDION_LOAD_ACCOUNT_REQ: "OBSIDION_LOAD_ACCOUNT_REQ",
}

export type PopupMessageFrom = "popup" | "original"

export type PopupMessageType =
  | "FETCH_KEY_REQ_POPUP"
  | "FETCH_KEY_RES_POPUP"
  | "OBSIDION_LOAD_BRIDGE_REQ"
  | "OBSIDION_LOAD_ASSET_REQ"
  | "OBSIDION_LOAD_ACCOUNT_REQ"

export interface PopupMessage {
  from: PopupMessageFrom
  type: PopupMessageType
  payload: PopupMessageSecretKey | PopupMessageIndex | string | null
}

export interface PopupMessageSecretKey {
  secretKey: string
}

export interface PopupMessageIndex {
  index: number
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

      // Send the message through BroadcastChannel
      channelRef.current.postMessage(message)
      console.log("BroadcastChannel message sent:", message)
    } catch (error) {
      console.error("Failed to send BroadcastChannel message:", error)
    }
  }

  const isValidOrigin = (origin: string) => {
    return origin === getWalletURL()
  }

  const isValidWindow = (data: PopupMessage) => {
    const from = data.from
    const type = data.type

    // special case: load asset request is allowed from any origin
    if (type === POPUP_MESSAGE_TYPES.OBSIDION_LOAD_ASSET_REQ) return true

    const walletURL = getWalletURL()
    if (from === "popup") {
      return window.location.origin === walletURL
    } else if (from === "original") {
      return window.location.origin === walletURL && window.location.pathname === "/sign"
    }
    return false
  }

  const isValidMessageData = (data: PopupMessage) => {
    console.log("isValidMessageData: ", data)
    return data && typeof data === "object" && isValidType(data.type)
  }

  const isValidType = (type: PopupMessageType) => {
    return (
      type === POPUP_MESSAGE_TYPES.FETCH_KEY_REQ_POPUP ||
      type === POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP ||
      type === POPUP_MESSAGE_TYPES.OBSIDION_LOAD_BRIDGE_REQ ||
      type === POPUP_MESSAGE_TYPES.OBSIDION_LOAD_ASSET_REQ ||
      type === POPUP_MESSAGE_TYPES.OBSIDION_LOAD_ACCOUNT_REQ
    )
  }

  const validateEvent = async (event: MessageEvent): Promise<boolean> => {
    if (!isValidOrigin(event.origin)) {
      console.warn(`Unauthorized message origin: ${event.origin}`)
      return false
    }

    if (!isValidWindow(event.data)) {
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
