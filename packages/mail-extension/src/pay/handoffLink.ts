/**
 * The link this page hands to the payer's wallet.
 *
 * The wallet is what signs, so the page's last act is to mint a URL rather than to ask a service to
 * pay. The escrow's address is its terms, so the terms travel and the wallet derives the address
 * itself; `payer` is deliberately absent, because the wallet fills in its own account and a link
 * therefore cannot name an escrow belonging to anyone else.
 *
 * The two proofs stay with the service — they are hundreds of kilobytes — so the link carries a
 * reference and the capability that reads it, in the fragment, which reaches no access log.
 *
 * This is the encoder for `@obsidion/sdk`'s `invoiceHandoffLink`, which the wallet decodes with.
 * The extension cannot depend on the SDK, so the two are pinned to the same bytes by the golden
 * fragment in `handoffLink.test.ts` and the SDK's own copy of it: a field reordered or renamed on
 * either side fails there rather than producing a link the wallet silently cannot read.
 */

/** Where the wallet serves the landing page. */
export const WALLET_ORIGIN = new URL(import.meta.env.VITE_WALLET_ORIGIN ?? "http://localhost:5173").origin

export const INVOICE_HANDOFF_PATH = "/invoice-pay"

export const INVOICE_HANDOFF_VERSION = 1

export const MAX_INVOICE_FRAGMENT_BYTES = 4096

export type HandoffDestination = { iban: string } | { ukAccount: { accountNumber: string; sortCode: string } }

/** `InvoiceTerms` minus `payer`, as the service computed it. Strings throughout: no JS numbers. */
export interface HandoffTerms {
  token: string
  payeeDomainHash: string
  ibanHash: string
  invoiceMinor: string
  currency: string
  intentId: string
  funded: string
  dkimKeyHash: string
  bridgeKeyHash: string
}

export interface HandoffLink {
  v: number
  network: { name: string; nodeUrl: string }
  terms: HandoffTerms
  transferId: string
  proofs: { origin: string; id: string; token: string }
  show: {
    payeeDomain: string
    destination: HandoffDestination
    invoiced: { value: string; currency: string }
    deposit: { toAddress: string; amount: string; currency: string; chain: string }
  }
}

export interface ClientHandoffLink extends Omit<HandoffLink, "v" | "terms"> {
  v: 2
  invoice: { intentId: string; dkimKeyHash: string }
  expiresAt: number
}

export function encodeClientHandoff(link: ClientHandoffLink): string {
  const bytes = new TextEncoder().encode(JSON.stringify(link))
  if (bytes.length > MAX_INVOICE_FRAGMENT_BYTES) throw new Error("The payment link is too large")
  return base64url(bytes)
}

export function clientHandoffUrl(link: ClientHandoffLink): string {
  return `${WALLET_ORIGIN}${INVOICE_HANDOFF_PATH}#${encodeClientHandoff(link)}`
}

function base64url(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

/**
 * Field order is the wire format: the fragment is JSON, so a key written in another order is
 * another fragment. It mirrors the SDK decoder's own order exactly.
 */
function ordered(link: HandoffLink): HandoffLink {
  const { terms, show } = link
  return {
    v: INVOICE_HANDOFF_VERSION,
    network: { name: link.network.name, nodeUrl: link.network.nodeUrl },
    terms: {
      token: terms.token,
      payeeDomainHash: terms.payeeDomainHash,
      ibanHash: terms.ibanHash,
      invoiceMinor: terms.invoiceMinor,
      currency: terms.currency,
      intentId: terms.intentId,
      funded: terms.funded,
      dkimKeyHash: terms.dkimKeyHash,
      bridgeKeyHash: terms.bridgeKeyHash,
    },
    transferId: link.transferId,
    proofs: { origin: link.proofs.origin, id: link.proofs.id, token: link.proofs.token },
    show: {
      payeeDomain: show.payeeDomain,
      destination:
        "iban" in show.destination
          ? { iban: show.destination.iban }
          : {
              ukAccount: {
                accountNumber: show.destination.ukAccount.accountNumber,
                sortCode: show.destination.ukAccount.sortCode,
              },
            },
      invoiced: { value: show.invoiced.value, currency: show.invoiced.currency },
      deposit: {
        toAddress: show.deposit.toAddress,
        amount: show.deposit.amount,
        currency: show.deposit.currency,
        chain: show.deposit.chain,
      },
    },
  }
}

export function encodeHandoff(link: HandoffLink): string {
  const bytes = new TextEncoder().encode(JSON.stringify(ordered(link)))
  if (bytes.length > MAX_INVOICE_FRAGMENT_BYTES) {
    throw new Error(`the handoff is ${bytes.length} bytes, over what a link carries`)
  }
  return base64url(bytes)
}

/** The URL the payer opens. The payload is the fragment, so it stays out of every server log. */
export function handoffUrl(link: HandoffLink, walletOrigin = WALLET_ORIGIN): string {
  return `${new URL(walletOrigin).origin}${INVOICE_HANDOFF_PATH}#${encodeHandoff(link)}`
}
