/**
 * The window messages the wallet-sdk's iframe handler may see. The handler binds each session to the
 * origin the user approved at discovery, but it does not check that a later message comes from that
 * origin, or from the page that embeds the wallet. Its key exchange answers whichever origin asks,
 * and anyone may send a disconnect. This gate checks both before the handler sees a message.
 */
import { WalletMessageType } from "@aztec-labs/wallet-sdk/types"

export interface DappMessage {
  origin: string
  /** The message came from the window that embeds this one. */
  fromEmbedder: boolean
  data: unknown
}

export class DappMessageGate {
  /** The origin of each discovery, by its request id, which is also its session's id. */
  private readonly origins = new Map<string, string>()

  admits({ origin, fromEmbedder, data }: DappMessage): boolean {
    if (!fromEmbedder || !data || typeof data !== "object") return false
    const { type, requestId, sessionId } = data as Record<string, unknown>
    switch (type) {
      case WalletMessageType.DISCOVERY:
        // A repeated id could move an approved discovery to another origin.
        if (typeof requestId !== "string" || this.origins.has(requestId)) return false
        this.origins.set(requestId, origin)
        return true
      case WalletMessageType.KEY_EXCHANGE_REQUEST:
        return typeof requestId === "string" && this.origins.get(requestId) === origin
      case WalletMessageType.SECURE_MESSAGE:
      case WalletMessageType.PING:
      case WalletMessageType.DISCONNECT:
        return typeof sessionId === "string" && this.origins.get(sessionId) === origin
      default:
        return false
    }
  }

  /** A discovery or session that ended: its id admits nothing more. */
  forget(id: string) {
    this.origins.delete(id)
  }
}

/**
 * Runs `gate` before every other message listener on `target`, and stops each message it refuses.
 * A capture listener on the window runs before the non-capture listeners the handler adds there.
 */
export function guardDappMessages(target: Window, gate: DappMessageGate): () => void {
  const listener = (e: MessageEvent) => {
    const fromEmbedder = target.parent !== target && e.source === target.parent
    if (!gate.admits({ origin: e.origin, fromEmbedder, data: e.data })) e.stopImmediatePropagation()
  }
  target.addEventListener("message", listener, { capture: true })
  return () => target.removeEventListener("message", listener, { capture: true })
}
