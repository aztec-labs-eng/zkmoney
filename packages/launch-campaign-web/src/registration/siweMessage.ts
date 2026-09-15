/**
 * Builds an EIP-4361 (Sign-In with Ethereum) message better-auth's `siwe` plugin can parse
 * (`parseSiweMessage` in its bundled `parse-message.mjs`) — the plugin verifies and stores the
 * nonce/session, but does not build the message for the caller.
 */

/** Fixed placeholder chain id for the campaign's local, non-custodial signing key — it never touches
 * a real chain, so any value would do; kept as one shared constant so the client's message and the
 * server's siwe plugin config always agree. */
export const CAMPAIGN_SIWE_CHAIN_ID = 1

/**
 * The domain the sign-in message names. better-auth's siwe plugin accepts only the host of the API's
 * BETTER_AUTH_URL, so a build carries the canonical site origin (VITE_SITE_ORIGIN) and every host
 * serving it, canonical or parallel, signs the same domain. Without one, the page host.
 */
export function siweDomain(siteOrigin: string | undefined, pageHost: string): string {
  if (!siteOrigin) return pageHost
  try {
    return new URL(siteOrigin).host
  } catch {
    return pageHost
  }
}

export interface SiweMessageInput {
  domain: string
  address: string
  uri: string
  chainId: number
  nonce: string
  issuedAt?: string
}

export function buildSiweMessage(input: SiweMessageInput): string {
  const issuedAt = input.issuedAt ?? new Date().toISOString()
  return [
    `${input.domain} wants you to sign in with your Ethereum account:`,
    input.address,
    "",
    "Reserve a zk.money name.",
    "",
    `URI: ${input.uri}`,
    "Version: 1",
    `Chain ID: ${input.chainId}`,
    `Nonce: ${input.nonce}`,
    `Issued At: ${issuedAt}`,
  ].join("\n")
}
