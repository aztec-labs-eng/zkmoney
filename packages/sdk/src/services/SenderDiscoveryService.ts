/**
 * SenderDiscoveryService — Receiver-side polling for sender discovery.
 *
 * Polls the sender-discovery backend for new transfer announcements,
 * then registers discovered senders with the local PXE so their notes
 * become discoverable on the next contract sync.
 *
 * Cross-platform: works on both mobile and web.
 */

import { sha256 } from "@noble/hashes/sha256"
import { bytesToHex } from "@noble/hashes/utils"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

/**
 * Minimal PXE interface — only what this service needs.
 * Avoids coupling to the full PXE type or requiring @aztec/pxe as a dependency.
 */
interface PXELike {
  registerSender(sender: AztecAddress): Promise<AztecAddress>
}

interface TransferEvent {
  id: number
  senderAddress: string
  createdAt: number
}

interface PollResponse {
  transfers: TransferEvent[]
  nextCursor: number | null
}

export class SenderDiscoveryService {
  private cursor: number | null = null
  private pollTimer: ReturnType<typeof setInterval> | null = null

  constructor(
    private pxe: PXELike,
    private myAddress: string,
    private serviceUrl: string,
  ) {}

  /**
   * Compute the blinded recipient hash for an address.
   * SHA256(address lowercase), returned as 64-char hex (no 0x prefix).
   */
  static computeRecipientHash(address: string): string {
    const hash = sha256(new TextEncoder().encode(address.toLowerCase()))
    return bytesToHex(hash)
  }

  /**
   * Poll once for new senders. Registers each with PXE.
   * Returns the list of newly discovered sender addresses.
   */
  async pollOnce(): Promise<string[]> {
    const recipientHash = SenderDiscoveryService.computeRecipientHash(this.myAddress)
    const url = this.cursor !== null
      ? `${this.serviceUrl}/transfers/${recipientHash}?cursor=${this.cursor}`
      : `${this.serviceUrl}/transfers/${recipientHash}`

    let data: PollResponse
    try {
      const res = await fetch(url)
      if (!res.ok) {
        console.warn(`[SenderDiscovery] Poll failed: ${res.status}`)
        return []
      }
      data = await res.json() as PollResponse
    } catch (err) {
      console.warn("[SenderDiscovery] Poll error:", err)
      return []
    }

    if (data.nextCursor !== null) {
      this.cursor = data.nextCursor
    }

    const newSenders: string[] = []
    for (const transfer of data.transfers) {
      try {
        await this.pxe.registerSender(AztecAddress.fromString(transfer.senderAddress))
        newSenders.push(transfer.senderAddress)
        console.log(
          `[SenderDiscovery] Registered sender: ${transfer.senderAddress.slice(0, 10)}...`,
        )
      } catch (err) {
        console.warn(
          `[SenderDiscovery] Failed to register sender ${transfer.senderAddress.slice(0, 10)}...:`,
          err,
        )
      }
    }

    return newSenders
  }

  /**
   * Start periodic polling.
   * @param intervalMs — polling interval in milliseconds (default: 30s)
   */
  startPolling(intervalMs: number = 30_000): void {
    if (this.pollTimer) return
    // Poll immediately on start, then on interval
    this.pollOnce().catch(console.warn)
    this.pollTimer = setInterval(() => this.pollOnce().catch(console.warn), intervalMs)
    console.log(`[SenderDiscovery] Polling started (every ${intervalMs / 1000}s)`)
  }

  /**
   * Stop periodic polling.
   */
  stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
      console.log("[SenderDiscovery] Polling stopped")
    }
  }
}
