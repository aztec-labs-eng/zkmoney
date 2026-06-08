import { PAYLINK_STORAGE_URL } from "@obsidion/core/constants"

/**
 * Thrown by `deleteBlob` on an HTTP 403 — the server rejected the deletion-key
 * proof (corrupted / wrong key, commitment mismatch). This is a PERMANENT
 * failure: re-presenting the same (handle, deletionKey) will 403 again, so
 * callers must NOT retry/loop on it. The blob can't be revoked programmatically
 * and is left to the server TTL. Distinct from a generic transient/network
 * throw (5xx, fetch error), which callers may retry.
 */
export class BlobDeleteForbiddenError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "BlobDeleteForbiddenError"
  }
}

/**
 * Client for interacting with the Paylink Storage Service backend
 * Handles HTTP communication for storing and retrieving encrypted paylink data
 */
export class PaylinkStorageClient {
  private baseUrl: string

  constructor(baseUrl?: string) {
    this.baseUrl = baseUrl || process.env.PAYLINK_STORAGE_URL || PAYLINK_STORAGE_URL
  }

  /**
   * Store encrypted paylink data on the backend
   * @param hash - The hash key for storing the data
   * @param encryptedData - Base64 encoded encrypted data
   * @throws Error if the storage request fails
   */
  async storePaylink(hash: string, encryptedData: string): Promise<void> {
    const response = await fetch(`${this.baseUrl}/paylink/store`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        hash,
        encryptedData,
      }),
    })

    if (!response.ok) {
      const body = await response.text().catch(() => "")
      throw new Error(`Failed to store paylink: ${response.status} ${response.statusText} ${body}`)
    }
  }

  /**
   * Fetch encrypted paylink data from the backend
   * @param hash - The hash key to retrieve
   * @returns Base64 encoded encrypted data
   * @throws Error if the fetch request fails
   */
  async fetchPaylink(hash: string): Promise<string> {
    const response = await fetch(`${this.baseUrl}/paylink/${hash}`)

    if (!response.ok) {
      throw new Error(`Failed to fetch paylink: ${response.statusText}`)
    }

    const { encryptedData } = await response.json()
    return encryptedData
  }

  /* ------------------------------------------------------------------------ */
  /*  Handshake-blob surface (QR / link contact handshake — Unit 1/4)         */
  /*                                                                          */
  /*  These mirror the legacy store/fetch methods above but target the        */
  /*  `/paylink/blob` routes, which carry a deletion-key commitment and a     */
  /*  per-device cap. The server stores only ciphertext + handle +            */
  /*  commitment; the decryption key (URL fragment) and the raw deletion key  */
  /*  never reach it (the latter only on DELETE, where it is verified, not    */
  /*  persisted).                                                             */
  /* ------------------------------------------------------------------------ */

  /**
   * Upload an encrypted handshake blob.
   * @param params.handle - >=128-bit random hex handle (NOT a content hash)
   * @param params.encryptedData - Base64 ciphertext (IV ‖ ciphertext ‖ MAC)
   * @param params.commitment - SHA-256(deletionKey ‖ handle) as hex (64 chars)
   * @param params.deviceId - Opaque per-device id (store-spam cap)
   * @param params.ttlMs - Optional TTL hint; the server clamps to [1min, 7d]
   * @throws Error if the upload fails
   */
  async storeBlob(params: {
    handle: string
    encryptedData: string
    commitment: string
    deviceId: string
    ttlMs?: number
  }): Promise<void> {
    const response = await fetch(`${this.baseUrl}/paylink/blob`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(params),
    })

    if (!response.ok) {
      const body = await response.text().catch(() => "")
      throw new Error(`Failed to store blob: ${response.status} ${response.statusText} ${body}`)
    }
  }

  /**
   * Fetch a handshake blob's ciphertext by handle.
   * @param handle - The blob handle
   * @returns Base64 encoded ciphertext
   * @throws Error if the fetch fails (404 = redeemed/expired/never-existed)
   */
  async fetchBlob(handle: string): Promise<string> {
    const response = await fetch(`${this.baseUrl}/paylink/blob/${handle}`)

    if (!response.ok) {
      throw new Error(`Failed to fetch blob: ${response.status} ${response.statusText}`)
    }

    const { encryptedData } = await response.json()
    return encryptedData
  }

  /**
   * Authenticated, idempotent delete of a handshake blob. The server
   * recomputes `SHA-256(deletionKey ‖ handle)` and compares constant-time
   * against the stored commitment.
   *
   * Idempotent by contract: an already-gone blob returns 200/404 success, not
   * an error. A wrong/absent proof returns 403 → this method throws a TYPED
   * `BlobDeleteForbiddenError` so callers can distinguish a PERMANENT bad-proof
   * failure (don't retry) from a transient/network failure (retryable). Any
   * other non-2xx (5xx, network) throws a generic `Error`.
   *
   * @param handle - The blob handle (binds the proof; replay-safe)
   * @param deletionKey - The raw deletion key (hex) generated at mint time
   * @throws BlobDeleteForbiddenError on 403 (permanent bad proof)
   * @throws Error on other non-2xx (transient/network)
   */
  async deleteBlob(handle: string, deletionKey: string): Promise<void> {
    const response = await fetch(`${this.baseUrl}/paylink/blob/${handle}`, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ deletionKey }),
    })

    // 404 = already gone (redeemed / expired) — idempotent success, not an error.
    if (response.status === 404) return

    if (!response.ok) {
      const body = await response.text().catch(() => "")
      const detail = `${response.status} ${response.statusText} ${body}`
      if (response.status === 403) {
        throw new BlobDeleteForbiddenError(`Failed to delete blob: ${detail}`)
      }
      throw new Error(`Failed to delete blob: ${detail}`)
    }
  }

  /**
   * Set a custom base URL for the storage service
   * Useful for testing or switching between environments
   * @param url - The base URL
   */
  setBaseUrl(url: string): void {
    this.baseUrl = url
  }

  /**
   * Get the current base URL
   * @returns The base URL
   */
  getBaseUrl(): string {
    return this.baseUrl
  }
}
