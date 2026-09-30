/**
 * The tag this browser's wallet holds, for a campaign page on the shared domain: a returning user
 * who already started in the wallet is sent back to it instead of being asked to buy again. The
 * tag is public (it names the passkey). A cookie, not frame storage, for the reason in `sealed.ts`.
 */

export const WALLET_PRESENCE_COOKIE = "zkm_wallet"
/** The wallet rewrites it on every boot. */
export const WALLET_PRESENCE_MAX_AGE_S = 30 * 24 * 60 * 60

const TAG_RE = /^[a-z0-9_-]+$/i

function cookieName(secure: boolean): string {
  return `${secure ? "__Secure-" : ""}${WALLET_PRESENCE_COOKIE}`
}

/** A `document.cookie` assignment; a null tag deletes it. */
export function walletPresenceCookie(tag: string | null, domain: string, secure: boolean): string {
  if (tag !== null && !TAG_RE.test(tag)) throw new Error("Invalid wallet presence tag")
  return [
    `${cookieName(secure)}=${tag ?? ""}`,
    "Path=/",
    `Max-Age=${tag === null ? 0 : WALLET_PRESENCE_MAX_AGE_S}`,
    "SameSite=Lax",
    ...(domain ? [`Domain=${domain}`] : []),
    ...(secure ? ["Secure"] : []),
  ].join("; ")
}

/** The tag the wallet wrote, lowercased, or null. */
export function readWalletPresence(cookies: string, secure: boolean): string | null {
  const name = cookieName(secure)
  for (const part of cookies.split(";")) {
    const [n, value] = part.trim().split("=")
    if (n === name) return value && TAG_RE.test(value) ? value.toLowerCase() : null
  }
  return null
}
