// A deposit sent from the connected wallet: the amount typed against the offer's limits.
import type { DepositOffer } from "@obsidion/mobile-engine/protocol"
import { decimalText } from "../amount/amount.ts"
import { amountProblem } from "../pay/pay.ts"

const DECIMAL = /^(\d+)(?:[.,](\d*))?$/

/** Whole base units of a decimal string, or undefined when it isn't one or has more places. */
export function atomic(text: string, decimals: number): bigint | undefined {
  const parts = DECIMAL.exec(text.trim())
  if (!parts) return undefined
  const places = parts[2] ?? ""
  if (places.length > decimals) return undefined
  // Built from text: a build that lowers `**` to `Math.pow` breaks on a BigInt.
  return BigInt(`${parts[1]}${places.padEnd(decimals, "0")}`)
}

/** Cents of whole base units, floored. */
const cents = (value: bigint, decimals: number) =>
  (value * 100n) / BigInt(`1${"0".repeat(decimals)}`)

export type SendCheck = "blank" | "number" | "places" | "below" | "over" | "overLimit" | "ok"

/** How a typed amount reads against the offer's limits and what the wallet holds. */
export function checkSend(
  text: string,
  send: NonNullable<DepositOffer["send"]>,
  decimals: number,
  balance?: string,
): SendCheck {
  if (!text.trim()) return "blank"
  const problem = amountProblem(text)
  const value = atomic(text, decimals)
  if (problem || value === undefined) return problem ?? "number"
  if (value < atomic(send.min, decimals)!) return "below"
  if (send.max !== undefined && value > atomic(send.max, decimals)!) return "overLimit"
  if (balance !== undefined && value > atomic(balance, decimals)!) return "over"
  return "ok"
}

/** What lands, in cents: the typed amount less the fee. */
export function youGet(text: string, fee: string, decimals: number): string | undefined {
  const value = atomic(text, decimals)
  const less = atomic(fee, decimals)
  if (value === undefined || less === undefined || value <= less) return undefined
  return decimalText(cents(value - less, decimals))
}

/** The most the field takes: the balance, or the limit when lower, floored to cents. */
export function maxSend(
  send: NonNullable<DepositOffer["send"]>,
  decimals: number,
  balance: string,
): string {
  const held = atomic(balance, decimals)!
  const limit = send.max === undefined ? held : atomic(send.max, decimals)!
  return decimalText(cents(held < limit ? held : limit, decimals))
}

/** The engine's amount: the typed text with a point. */
export const sentAmount = (text: string) => text.trim().replace(",", ".")
