/**
 * Builds an EIP-4361 (Sign-In with Ethereum) message better-auth's `siwe` plugin can parse
 * (`parseSiweMessage` in its bundled `parse-message.mjs`) — the plugin verifies and stores the
 * nonce/session, but does not build the message for the caller.
 */

/** Fixed placeholder chain id for the campaign's local, non-custodial signing key — it never touches
 * a real chain, so any value would do; kept as one shared constant so the client's message and the
 * server's siwe plugin config always agree. */
export const CAMPAIGN_SIWE_CHAIN_ID = 1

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
