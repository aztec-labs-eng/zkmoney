// copied and adapted from CoinbaseWalletSdk: https://github.com/coinbase/coinbase-wallet-sdk/blob/bb531e34133fde40f53229966812b77a6e5a2626/packages/wallet-sdk/src/core/communicator/Communicator.ts

import { AztecProviderRPC, AztecWalletRPCMethodMap } from "./walletmesh/aztec-rpc"
import { JSONRPCResponse } from "./walletmesh/aztec"

/**
 * Communicates with a wallet popup window for to send and receive messages.
 *
 * This class is responsible for opening a popup window, posting messages to it,
 * and listening for responses.
 *
 * It also handles cleanup of event listeners and the popup window itself when necessary.
 */
export class Communicator {
  readonly url: URL
  private popup: Window | null = null
  private listeners = new Map<(_: MessageEvent) => void, { reject: (_: Error) => void }>()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private popupCloseInterval: any

  private fallbackOpenPopup: FallbackOpenPopup | undefined

  constructor(params: { url: string | URL; fallbackOpenPopup?: FallbackOpenPopup }) {
    console.log("Communicator constructor...")
    this.url = new URL(params.url)
    console.log("this.url: ", this.url)
    this.fallbackOpenPopup = params.fallbackOpenPopup
  }

  /**
   * Listens for messages from the popup window that match a given predicate.
   */
  onMessage = async <M extends Message>(predicate: (_: Partial<M>) => boolean): Promise<M> => {
    console.log("onMessage...")
    return new Promise((resolve, reject) => {
      const listener = (event: MessageEvent<M>) => {
        console.log("event in listener: ", event)
        if (event.origin !== this.url.origin) return // origin validation

        const message = event.data
        if (predicate(message)) {
          resolve(message)
          window.removeEventListener("message", listener)
          this.listeners.delete(listener)
        }
      }

      window.addEventListener("message", listener)
      this.listeners.set(listener, { reject })
    })
  }

  /**
   * Closes the popup, rejects all requests and clears the listeners
   */
  public disconnect = () => {
    // Note: keys popup handles closing itself. this is a fallback.
    closePopup(this.popup)
    this.popup = null

    if (this.popupCloseInterval != null) {
      clearInterval(this.popupCloseInterval)
      this.popupCloseInterval = undefined
    }

    this.listeners.forEach(({ reject }, listener) => {
      reject(new Error("Request rejected"))
      window.removeEventListener("message", listener)
    })
    this.listeners.clear()
  }

  /**
   * Waits for the popup window to fully load and then sends a version message.
   */
  waitForPopupLoaded = async (): Promise<Window> => {
    console.log("waitForPopupLoaded...")
    if (this.popup && !this.popup.closed) {
      // In case the user un-focused the popup between requests, focus it again
      this.popup.focus()
      return this.popup
    }
    console.log("waitForPopupLoaded: 1")
    this.popup = openPopup(this.url)
    if (!this.popup && this.fallbackOpenPopup) {
      console.log("failed to open, trying fallback")
      this.popup = await this.fallbackOpenPopup(() => openPopup(this.url))
    }
    console.log("waitForPopupLoaded: 2")
    if (!this.popup) {
      throw new Error("Failed to open popup: failed to load")
    }
    console.log("waitForPopupLoaded: 3")

    this.onMessage<ConfigMessage>(({ event }) => event === "PopupUnload")
      .then(this.disconnect)
      .catch(() => {})

    console.log("waitForPopupLoaded: 4")
    this.popupCloseInterval = setInterval(() => {
      if (!this.popup || this.popup.closed) {
        this.disconnect()
      }
    }, 1000)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pingInterval: any = setInterval(() => {
      if (!this.popup || this.popup.closed) {
        clearInterval(pingInterval)
        return
      }
      this.popup.postMessage({ event: "PopupLoadedRequest" }, this.url.origin)
    }, 100)
    try {
      console.log("waitForPopupLoaded: 5")
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const message = await this.onMessage<ConfigMessage>(({ event }) => {
        return event === "PopupLoaded"
      })
      console.log("message in waitForPopupLoaded: ", message)
      console.log("waitForPopupLoaded: 6")
    } finally {
      clearInterval(pingInterval)
    }

    return this.popup
  }

  /**
   * Forwards any JSON-RPC 2.0 responses from the popup to the provided client.
   * This lets the client match them to pending requests.
   */
  public forwardJSONRPCResponsesTo(provider: AztecProviderRPC) {
    // We attach a listener for *all* messages from the popup
    window.addEventListener("message", (event: MessageEvent) => {
      // Only handle messages from the popup's origin
      if (event.origin !== this.url.origin && event.data?.type !== "wallet_response") return

      // Is this data a JSON-RPC 2.0 response?
      const maybeRpc = event.data
      if (
        maybeRpc &&
        typeof maybeRpc === "object" &&
        maybeRpc.jsonrpc === "2.0" &&
        (maybeRpc.result !== undefined || maybeRpc.error !== undefined) &&
        maybeRpc.id !== undefined
      ) {
        // It's a JSON-RPC response object, so pass it to the client
        provider.receiveResponse(
          maybeRpc as JSONRPCResponse<AztecWalletRPCMethodMap, keyof AztecWalletRPCMethodMap>,
        )
      }
    })
  }
}

const POPUP_WIDTH = 420
const POPUP_HEIGHT = 540

// Window Management

export function openPopup(url: URL): Window | null {
  console.log("openPopup...")
  const left = (window.innerWidth - POPUP_WIDTH) / 2 + window.screenX
  const top = (window.innerHeight - POPUP_HEIGHT) / 2 + window.screenY
  console.log("left: ", left)
  console.log("top: ", top)

  const popup = window.open(
    url,
    "Aztec Wallet",
    `width=${POPUP_WIDTH}, height=${POPUP_HEIGHT}, left=${left}, top=${top}`,
  )

  popup?.focus()

  return popup
}

export function closePopup(popup: Window | null) {
  if (popup && !popup.closed) {
    popup.close()
  }
}

type Message = {
  requestId: string
  data: unknown
}

export interface ConfigMessage extends Message {
  event: ConfigEvent
}

export type ConfigEvent = "PopupLoaded" | "PopupUnload"

export type FallbackOpenPopup = (openPopup: () => Window | null) => Promise<Window | null>
