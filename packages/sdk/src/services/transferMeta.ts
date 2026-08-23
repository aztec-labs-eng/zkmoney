/**
 * The asserted token's `transfer` carries a 7-Field `meta` passthrough that lands unparsed in the
 * recipient's private `Transfer` event. The wallet uses `meta[0]` for a payment-request id so a
 * fulfilling payment links back to its request on-chain; the other slots stay zero.
 */

import { Fr } from "@aztec/aztec.js/fields"
import type { FieldLike } from "@aztec/aztec.js/abi"
import { emptyTransferMeta } from "@obsidion/core/constants"

/** Builds the `meta` arg for a send that fulfils `requestId` (a `0x`-hex BN254 field). */
export function requestIdToTransferMeta(requestId: string): Fr[] {
  const meta = emptyTransferMeta().map((z) => new Fr(z))
  meta[0] = Fr.fromHexString(requestId)
  return meta
}

/**
 * Tolerant variant for send paths: `undefined` when `requestId` is not a field (a legacy v1/v2
 * link id or a foreign wire id), so the send degrades to zero meta — payment succeeds, join
 * skipped — instead of aborting pre-submit.
 */
export function tryRequestIdToTransferMeta(requestId: string): Fr[] | undefined {
  try {
    return requestIdToTransferMeta(requestId)
  } catch {
    return undefined
  }
}

/** The request id a received `meta` carries, or `undefined` when `meta[0]` is zero. */
export function transferMetaRequestId(meta: readonly FieldLike[] | undefined): string | undefined {
  const first = meta?.[0]
  if (first === undefined) return undefined
  const value = toFr(first)
  return value.isZero() ? undefined : value.toString().toLowerCase()
}

function toFr(v: FieldLike): Fr {
  if (v instanceof Fr) return v
  if (Buffer.isBuffer(v)) return Fr.fromBuffer(v)
  if (typeof v === "object") return v.toField()
  return new Fr(v)
}
