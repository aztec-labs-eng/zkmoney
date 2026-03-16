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

// ── Unified FPC types ────────────────────────────────────────────────

/**
 * Unified request body for POST /fees/api/fpc/fee.
 * Superset of sponsor + quote inputs.
 */
export interface UnifiedFeeRequest {
  /** User's Aztec address (always required — needed for quote fallback) */
  user: string
  /** Token address for quote payment (always required) */
  acceptedAsset: string
  /** Fee juice amount as stringified bigint (always required) */
  fjAmount: string

  /** Hex-encoded user ID hash (sponsor-specific, optional) */
  userIdHash?: string
  /** Hex-encoded tpkMHash (sponsor-specific, optional) */
  tpkMHash?: string
  /** Hex-encoded P256 signature (sponsor-specific, optional) */
  p256Signature?: string
  /** Client's gas estimate as stringified bigint (sponsor-specific, optional) */
  gasEstimate?: string
  /** Unix timestamp (seconds) when the approval expires (optional) */
  validUntil?: number
}

export interface SponsorFlowResponse {
  flow: "sponsor"
  signature: string
  validUntil: number
  txIndex: number
  userIdHash: string
  maxFee: string
}

export interface QuoteFlowResponse {
  flow: "quote"
  acceptedAsset: string
  fjAmount: string
  aaPaymentAmount: string
  validUntil: number
  signature: string
  operatorAddress: string
}

export type UnifiedFeeResponse = SponsorFlowResponse | QuoteFlowResponse
