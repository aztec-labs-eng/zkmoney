import { formatUnits, parseUnits } from "viem"
import { TOKEN_DECIMALS, type TokenSymbol } from "../config/tokens"

/**
 * zk.money deposit rules, from packages/desktop-download-web/content/deposit.md. All three
 * tokens are dollar stables, so the dollar figures apply to the token amount directly.
 */
export const DEPOSIT_FEE_USD = 0.35
export const DEPOSIT_CAP_USD = 2500
/** Copy floor: below this the fees eat a visible share of the deposit. */
export const SUGGESTED_MIN_USD = 5

export type AmountCheck =
  | { ok: true; raw: bigint }
  | { ok: false; reason: "empty" | "invalid" | "too-small" | "over-cap" }

/** Parses the typed amount into token subunits and applies the deposit rules. */
export function checkAmount(input: string, token: TokenSymbol): AmountCheck {
  const trimmed = input.trim().replace(/,/g, "")
  if (trimmed === "") return { ok: false, reason: "empty" }
  if (!/^\d*\.?\d*$/.test(trimmed) || trimmed === ".") return { ok: false, reason: "invalid" }
  const decimals = TOKEN_DECIMALS[token]
  let raw: bigint
  try {
    raw = parseUnits(trimmed, decimals)
  } catch {
    return { ok: false, reason: "invalid" }
  }
  const asNumber = Number(trimmed)
  if (asNumber <= DEPOSIT_FEE_USD) return { ok: false, reason: "too-small" }
  if (asNumber > DEPOSIT_CAP_USD) return { ok: false, reason: "over-cap" }
  return { ok: true, raw }
}

export function amountMessage(check: AmountCheck): string | null {
  if (check.ok) return null
  switch (check.reason) {
    case "empty":
      return null
    case "invalid":
      return "Enter an amount."
    case "too-small":
      return `Deposits pay a $${DEPOSIT_FEE_USD.toFixed(2)} fee. Send at least $${SUGGESTED_MIN_USD}.`
    case "over-cap":
      return `Each deposit must stay below $${DEPOSIT_CAP_USD.toLocaleString("en-US")}.`
  }
}

/** Human amount, at most `maxFrac` decimals, trailing zeros trimmed. */
export function formatAmount(raw: bigint, token: TokenSymbol, maxFrac = 2): string {
  const s = formatUnits(raw, TOKEN_DECIMALS[token])
  const [whole, frac = ""] = s.split(".")
  const cut = frac.slice(0, maxFrac).replace(/0+$/, "")
  const wholeFmt = Number(whole).toLocaleString("en-US")
  return cut ? `${wholeFmt}.${cut}` : wholeFmt
}
