/**
 * SenderDiscoveryService — Receiver-side polling for sender discovery (v2).
 *
 * Polls the sender-discovery backend at `/v2/transfers/:recipientHash`,
 * decrypts each encryptedSender using the recipient's tagging secret key
 * (Grumpkin ECDH), and registers the resulting address with the local PXE
 * so future notes from that sender are discoverable.
 *
 * **Posture: hint service, not authentication service.** Per
 * PRIVACY_REFACTOR_PLAN_V2.md §11.1, sender-discovery announcements are
 * untrusted hints — the server (or anyone who can write to it) can
 * fabricate rows, so the receiver does NOT check `hash(decrypted) ===
 * senderHash` (there is no server-supplied senderHash anymore). PXE's
 * on-chain note sync is the integrity oracle: a spoofed sender registers
 * harmlessly and produces no notes. `pxe.registerSender` is idempotent, so
 * duplicate rows for the same sender are absorbed there. DO NOT re-introduce
 * a server-side dedup key here — that would reintroduce a sender-identity
 * leak on the server side (§13 item 3).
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
      ? `${this.serviceUrl}/v2/transfers/${recipientHash}?cursor=${this.cursor}`
      : `${this.serviceUrl}/v2/transfers/${recipientHash}`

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

        // No integrity check here — sender-discovery is a hint service
        // (§11.1). PXE registration is idempotent and a spoofed sender
        // syncs no notes, so we accept the decrypted address at face value.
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
