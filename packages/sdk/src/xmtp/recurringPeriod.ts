import { Fr } from "@aztec-labs/aztec.js/fields"
import { sha256ToField } from "@aztec-labs/foundation/crypto/sha256"

import { RECURRING_REQUEST_MAX_PERIODS } from "./types.js"

const PERIOD_ID_DOMAIN = Buffer.from("obsidion.recurring-period.v1")

/**
 * The request id of period `index` (0-based) of a recurring request. Payer and payee derive it
 * independently, so each period's payment carries its own `Transfer.meta` reference without a
 * message per period.
 */
export function recurringPeriodRequestId(seriesId: string, index: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= RECURRING_REQUEST_MAX_PERIODS) {
    throw new RangeError(`period index out of range: ${index}`)
  }
  const indexBytes = Buffer.alloc(4)
  indexBytes.writeUInt32BE(index)
  return sha256ToField([
    PERIOD_ID_DOMAIN,
    Fr.fromHexString(seriesId).toBuffer(),
    indexBytes,
  ]).toString()
}
