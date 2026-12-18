import type { CardSnapshot } from "./cardView"

/** User input stays exact. Excess decimal places never round into a different amount. */
export function parseCardAmount(text: string, decimals: number): bigint | undefined {
  if (
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 36 ||
    !/^[0-9]+(?:\.[0-9]+)?$/.test(text)
  )
    return undefined
  const [whole, fraction = ""] = text.split(".")
  if (fraction.length > decimals) return undefined
  const amount = BigInt(`${whole}${fraction.padEnd(decimals, "0")}`)
  return amount > 0n && amount < 1n << 128n ? amount : undefined
}

/** Lock and cap intents bind the actual loaded card revision. */
export function cardControlIntent(
  action: "lock" | "caps",
  fields: Record<string, string>,
  snapshot: CardSnapshot,
  decimals: number,
  cardId?: string,
) {
  const card = snapshot.cards.find(
    (entry) =>
      entry.id === cardId && entry.status !== "closed" && entry.provider_restriction !== "closed",
  )
  if (action === "lock" && !card) return undefined
  if (action === "lock" && card)
    return {
      method: "PUT" as const,
      path: `/card/cards/${card.id}/lock`,
      payload: { locked: !card.user_lock_desired, expectedRevision: card.user_intent_revision },
    }
  const perTransaction = parseCardAmount(fields.perTransaction ?? "", decimals)
  const perDay = parseCardAmount(fields.perDay ?? "", decimals)
  if (perTransaction === undefined || perDay === undefined) return undefined
  return {
    method: "PUT" as const,
    path: "/card/caps",
    payload: {
      perTransaction: perTransaction.toString(),
      perDay: perDay.toString(),
      expectedRevision: snapshot.caps?.revision ?? "0",
    },
  }
}
