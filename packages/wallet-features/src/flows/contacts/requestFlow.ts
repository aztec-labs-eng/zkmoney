import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  isSafeAmountNumber,
  validateAmount,
  type StoredRequest,
} from "@obsidion/front-core/headless"
import { Fr } from "@obsidion/sdk"
import { parseUnits } from "viem"

/** Mint a pending outgoing contact-request row, or null when the amount doesn't parse positive. */
export function newOutgoingRequest(
  contactTag: string,
  amountText: string,
  decimals: number,
  now: number,
  note?: string,
): StoredRequest | null {
  if (!validateAmount(amountText) || !isSafeAmountNumber(amountText)) return null
  let amountAtomic: string
  try {
    // parseUnits over the raw text keeps exact base units (no float round-trip, no 1e-7 notation).
    amountAtomic = parseUnits(amountText.trim(), decimals).toString()
  } catch {
    return null
  }
  return {
    // A field: the fulfilling send carries it in the on-chain `Transfer.meta`.
    id: Fr.random().toString(),
    contactTag,
    asset: WALLET_TOKEN_SYMBOL,
    direction: "outgoing",
    status: "pending",
    createdAt: now,
    kind: "contact",
    amountAtomic,
    tokenDecimals: decimals,
    note: note?.trim() || undefined,
  }
}
