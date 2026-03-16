/**
 * Request body for POST /fees/api/fpc/sponsor
 */
export interface SponsorRequest {
  /** Hex-encoded user ID hash */
  userIdHash: string
  /** Hex-encoded tpkMHash (32 bytes) */
  tpkMHash: string
  /** Hex-encoded P256 signature (64 bytes r||s) */
  p256Signature: string
  /** Client's gas estimate (stringified bigint) */
  gasEstimate: string
  /** Unix timestamp (seconds) when the approval expires (optional, server computes default) */
  validUntil?: number
}

/**
 * Response for POST /fees/api/fpc/sponsor
 */
export interface SponsorResponse {
  /** Base64-encoded 64-byte Schnorr signature */
  signature: string
  /** Unix timestamp (seconds) when the approval expires */
  validUntil: number
  /** 0-based transaction index within daily window */
  txIndex: number
  /** Hex-encoded user ID hash (0x-prefixed string, JSON-serializable) */
  userIdHash: string
  /** Stringified bigint — the max fee (gasEstimate + buffer) */
  maxFee: string
}
