import type { FieldLike } from "@aztec/aztec.js/abi"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

/** Unpacked `PaylinkNote.data` — amount + claim window timestamps. */
export type PaylinkNoteData = {
  amount: bigint
  from_claimable: bigint
  until_claimable: bigint
}

/** Unpacked `PaylinkNote.refund_window` — creator refund window timestamps. */
export type PaylinkRefundWindow = {
  refundable_from: bigint
  refundable_until: bigint
}

/** Claim-window phase derived from on-chain timestamps vs wall clock. */
export type PaylinkClaimWindowStatus = "gracePeriod" | "claimable" | "expired"

/** On-chain `PaylinkNote` fields returned by `sync_note()`. */
export type RawPaylinkNote = {
  hash: Fr
  sender_hash: Fr
  data: Fr
  refund_window: Fr
  oidc_key_registry: AztecAddress
  vkey_hash: Fr
  token_address: AztecAddress
}

/** Display-ready paylink note — output of `PaylinkService.sync_notes`. */
export type PaylinkNoteView = RawPaylinkNote & {
  amount: bigint
  tokenAddress: AztecAddress
  /** Unix seconds — claim window opens (grace period ends). */
  claimableFrom: number
  /** Unix seconds — recipient claim deadline. */
  claimableUntil: number
  /** ISO 8601 of `claimableUntil`. */
  validUntil: string
  /** Same as `claimableUntil`. */
  expiresAt: number
  /** Unix seconds — creator refund window (may overlap the claim window). */
  refundableFrom: number
  refundableUntil: number
  isInGracePeriod: boolean
  isClaimable: boolean
  isExpired: boolean
  /** Creator can refund now: inside the refund window, or past `claimableUntil`. */
  isRefundable: boolean
  status: PaylinkClaimWindowStatus
}

function fieldToBytes(data: FieldLike): Buffer {
  const fr = data instanceof Fr ? data : Fr.fromString(String(data))
  return fr.toBuffer()
}

/**
 * Mirrors `paylink_note::unpack_data` — decodes the packed `PaylinkNote.data` field
 * (u128 amount + u64 from_claimable + u64 until_claimable, big-endian in 32 bytes).
 */
export function unpackPaylinkData(data: FieldLike): PaylinkNoteData {
  const bytes = fieldToBytes(data)
  if (bytes.length !== 32) {
    throw new Error(`unpackPaylinkData: expected 32-byte field, got ${bytes.length}`)
  }

  let amount = 0n
  for (let i = 0; i < 16; i++) {
    amount = amount * 256n + BigInt(bytes[i]!)
  }

  let from_claimable = 0n
  for (let i = 0; i < 8; i++) {
    from_claimable = from_claimable * 256n + BigInt(bytes[16 + i]!)
  }

  let until_claimable = 0n
  for (let i = 0; i < 8; i++) {
    until_claimable = until_claimable * 256n + BigInt(bytes[24 + i]!)
  }

  return { amount, from_claimable, until_claimable }
}

/** Mirrors `paylink_note::unpack_refund_window` — two u64s in bytes 16-23 / 24-31. */
export function unpackRefundWindow(refundWindow: FieldLike): PaylinkRefundWindow {
  const bytes = fieldToBytes(refundWindow)
  if (bytes.length !== 32) {
    throw new Error(`unpackRefundWindow: expected 32-byte field, got ${bytes.length}`)
  }
  let refundable_from = 0n
  let refundable_until = 0n
  for (let i = 0; i < 8; i++) {
    refundable_from = refundable_from * 256n + BigInt(bytes[16 + i]!)
    refundable_until = refundable_until * 256n + BigInt(bytes[24 + i]!)
  }
  return { refundable_from, refundable_until }
}

/** Shape a raw synced note into display-ready fields (amount, valid until, expiry status). */
export function buildPaylinkNoteView(
  raw: RawPaylinkNote,
  nowSec: number = Math.floor(Date.now() / 1000),
): PaylinkNoteView {
  const { amount, from_claimable, until_claimable } = unpackPaylinkData(raw.data)
  const { refundable_from, refundable_until } = unpackRefundWindow(raw.refund_window)
  const claimableFrom = Number(from_claimable)
  const claimableUntil = Number(until_claimable)
  const refundableFrom = Number(refundable_from)
  const refundableUntil = Number(refundable_until)
  const isInGracePeriod = nowSec < claimableFrom
  const isExpired = nowSec > claimableUntil
  const isClaimable = !isInGracePeriod && !isExpired
  const isRefundable = (refundableFrom <= nowSec && nowSec <= refundableUntil) || isExpired

  const status: PaylinkClaimWindowStatus = isInGracePeriod
    ? "gracePeriod"
    : isExpired
      ? "expired"
      : "claimable"

  return {
    ...raw,
    amount,
    tokenAddress: raw.token_address,
    claimableFrom,
    claimableUntil,
    validUntil: new Date(claimableUntil * 1000).toISOString(),
    expiresAt: claimableUntil,
    refundableFrom,
    refundableUntil,
    isInGracePeriod,
    isClaimable,
    isExpired,
    isRefundable,
    status,
  }
}
