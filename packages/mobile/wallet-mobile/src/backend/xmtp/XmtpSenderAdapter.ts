import type { IXmtpSender } from "@obsidion/front-core"

import { XmtpClientManager } from "./XmtpClientManager"

/**
 * Typed forwarder so `TransferBroadcaster` sees an `IXmtpSender` regardless
 * of whether `XmtpClientManager` later grows extra methods. Keeps the call
 * site decoupled from the singleton and gives unit tests a clean seam.
 *
 * The broadcaster handles both lower-cased and exact-key reachability map
 * lookups itself (see `TransferBroadcaster.isReachable`), so the adapter
 * does not normalize address casing.
 */
export function createXmtpSenderAdapter(manager: XmtpClientManager): IXmtpSender {
  return {
    canMessage: (addresses) => manager.canMessage(addresses),
    sendTransfer: (peerAddress, content) => manager.sendTransfer(peerAddress, content),
    sendRequest: (peerAddress, content) => manager.sendRequest(peerAddress, content),
  }
}
