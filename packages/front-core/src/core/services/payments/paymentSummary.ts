/** A send's one-line name in the tray and the bell, e.g. "$25 to @alice". */
export const sendSummary = (amountDisplay: string, tag: string): string =>
  `$${amountDisplay} to @${tag}`

/** A paylink operation's one-line name, e.g. "$25 paylink". */
export function linkSummary(amount: string | number | null | undefined): string {
  return amount == null ? "Paylink" : `$${amount} paylink`
}
