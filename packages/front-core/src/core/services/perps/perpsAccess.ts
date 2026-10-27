/**
 * Who may open the Hyperliquid route, and what the wallet tells them first. zk.money cannot see where a user is:
 * the edge passes the viewer's country only to the analytics route. So the gate is a declaration the user
 * makes, versioned so a change to the list or the copy asks again.
 */

/** Bump when the restricted list or the disclosure changes, so every user declares again. */
export const PERPS_ACCESS_VERSION = 1

/**
 * Where the route is not offered. It follows the regions Hyperliquid's own terms restrict, and is not legal
 * advice: it awaits review.
 */
export const PERPS_RESTRICTED_REGIONS = [
  "the United States",
  "Ontario, Canada",
  "any country or region under comprehensive sanctions (including Cuba, Iran, North Korea, Syria, and the Crimea, Donetsk and Luhansk regions)",
] as const

/** What the route keeps private and what it does not. Shown before the first funding and on the account screen. */
export const PERPS_DISCLOSURE = {
  title: "What stays public",
  separation:
    "zk.money funds a fresh Hyperliquid account that only your wallet controls. Nothing on chain links it to your zk.money account or your other addresses.",
  public: [
    "Hyperliquid is a public exchange. Anyone can see this account's balance, positions, orders, trades and their timing.",
    "Each funding and each return is a public transfer of a visible amount at a visible time. Matching amounts and times can link them to you.",
  ],
  advice:
    "To keep the link weak, avoid funding and returning round or unusual amounts right after a deposit or before a withdrawal.",
} as const

export const PERPS_RISK_COPY =
  "Perpetual futures use leverage. You can lose more than you expect, and positions can be liquidated. zk.money does not trade for you or give advice."

export interface PerpsAccessDeclaration {
  version: number
  acceptedAt: number
}

/** Whether a stored declaration still opens the route. */
export function perpsAccessGranted(
  declaration: PerpsAccessDeclaration | null | undefined,
): boolean {
  return declaration?.version === PERPS_ACCESS_VERSION
}
