import { Fr } from "@aztec/aztec.js/fields"

/**
 * Request body for POST /fees/api/app-attest/approve
 */
export interface ApproveRequest {
  /** Hex-encoded user ID hash */
  userIdHash: string
  /** Hex-encoded tpkMHash (32 bytes) */
  tpkMHash: string
  /** Hex-encoded P256 signature (64 bytes r||s) */
  p256Signature: string
  /** YYYYMMDD integer for the UTC date (optional, server computes default) */
  date?: number
}

/**
 * Response for POST /fees/api/app-attest/approve
 */
export interface ApproveResponse {
  /** Base64-encoded 64-byte Schnorr signature */
  signature: string
  /** YYYYMMDD integer for the UTC date */
  date: number
  /** 0-based transaction index within daily window */
  txIndex: number
  /** Hex-encoded user ID hash */
  userIdHash: Fr
}
