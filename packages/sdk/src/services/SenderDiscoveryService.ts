/**
 * SenderDiscoveryService — Receiver-side polling for sender discovery.
 *
 * Polls the sender-discovery backend for new transfer announcements,
 * decrypts sender addresses using the recipient's tagging secret key,
 * verifies integrity (hash check), then registers discovered senders
 * with the local PXE so their notes become discoverable.
 *
 * Cross-platform: works on both mobile and web.
 */

import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { Fr } from "@aztec/foundation/curves/bn254"
import { computeSenderHash, grumpkinDecrypt, deriveTaggingSecretKey } from "../utils/senderDiscoveryCrypto.js"

/**
 * Minimal PXE interface — only what this service needs.
 * Avoids coupling to the full PXE type or requiring @aztec/pxe as a dependency.
 */
interface PXELike {
  registerSender(sender: AztecAddress): Promise<AztecAddress>
}

interface TransferEvent {
  id: number
  senderHash: string
  encryptedSender: string
  createdAt: number
}

interface PollResponse {
  transfers: TransferEvent[]
  nextCursor: number | null
}

export class SenderDiscoveryService {
  private cursor: number | null = null
  private pollTimer: ReturnType<typeof setInterval> | null = null

  private taggingSecretKey?: ReturnType<typeof deriveTaggingSecretKey>

  /**
   * @param secretKey — The account's master secret key (Fr). Used to derive the tagging
   *   secret key for decrypting sender-discovery payloads. If omitted, decryption is skipped.
   */
  constructor(
    private pxe: PXELike,
    private myAddress: string,
    private serviceUrl: string,
    secretKey?: Fr,
  ) {
    this.taggingSecretKey = secretKey ? deriveTaggingSecretKey(secretKey) : undefined
  }

  /**
   * Poll once for new senders. Decrypts, verifies, and registers each with PXE.
   * Returns the list of newly discovered sender addresses.
   */
  async pollOnce(): Promise<string[]> {
    const recipientHash = computeSenderHash(this.myAddress)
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
        // Decrypt sender address
        if (!this.taggingSecretKey) {
          console.warn("[SenderDiscovery] No tagging secret key — cannot decrypt sender")
          continue
        }

        const decryptedAddress = await grumpkinDecrypt(
          transfer.encryptedSender,
          this.taggingSecretKey,
        )

        // Integrity check: verify hash(decrypted) === senderHash
        const expectedHash = computeSenderHash(decryptedAddress)
        if (expectedHash !== transfer.senderHash) {
          console.warn(
            `[SenderDiscovery] Integrity check failed for transfer ${transfer.id}: ` +
              `hash mismatch (expected ${transfer.senderHash.slice(0, 10)}..., ` +
              `got ${expectedHash.slice(0, 10)}...)`,
          )
          continue
        }

        await this.pxe.registerSender(AztecAddress.fromString(decryptedAddress))
        newSenders.push(decryptedAddress)
        console.log(
          `[SenderDiscovery] Registered sender: ${decryptedAddress.slice(0, 10)}...`,
        )
      } catch (err) {
        console.warn(
          `[SenderDiscovery] Failed to process transfer ${transfer.id}:`,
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
