/**
 * The link the pay page hands to the payer's wallet, and what the wallet reads back.
 *
 * An invoice escrow's address IS its terms, so the link carries the terms and the wallet derives
 * the address itself rather than being told one. `payer` is deliberately not a field: the wallet
 * fills in its own account, so a link cannot name an escrow belonging to somebody else, and the
 * address the opener funds is the only one it can later refund.
 *
 * The two proofs are hundreds of kilobytes, so they stay with the service that already holds them
 * and the link carries a reference plus the capability that reads it. The payload rides in the
 * fragment, which reaches no access log and no `Referer`.
 *
 * The network travels because an escrow's claim is authorized against one chain id and rollup
 * version: a link minted on the sandbox is not payable on mainnet, and a wallet whose network
 * differs must refuse rather than sign on the wrong chain.
 */

import type { PayoutDestination } from "./invoiceTermsNames.js"

/** The path the wallet answers on. */
export const INVOICE_HANDOFF_PATH = "/invoice-pay"

/** Rejects a fragment too big to be one of ours before any parsing is attempted. */
export const MAX_INVOICE_FRAGMENT_BYTES = 4096

/** The only shape this codec writes. A reader that does not know it refuses rather than guesses. */
export const INVOICE_HANDOFF_VERSION = 1

/** `InvoiceTerms` minus `payer`, every field a decimal or 0x string so none of it is a JS number. */
export interface InvoiceHandoffTerms {
  /** The settlement token on L2, whose base units `funded` counts. */
  token: string
  payeeDomainHash: string
  ibanHash: string
  invoiceMinor: string
  /** ISO-4217 packed big-endian, as the invoice leaves publish a figure's. */
  currency: string
  /** The Bridge intent. `packIntent` turns it into the three fields the terms carry. */
  intentId: string
  /** What the claim pulls: `invoiceFunded` of Bridge's source amount. */
  funded: string
  /** The L1 `SwapEscrowFactory` the withdrawal's swap escrow derives from, 0x-prefixed. */
  swapFactory: string
  /** DAI that escrow pays whoever runs the swap. */
  relayerTip: string
  dkimKeyHash: string
  bridgeKeyHash: string
}

/** Where the wallet reads the two proofs back, and what lets it. */
export interface InvoiceHandoffRef {
  /** The invoice service's origin. */
  origin: string
  id: string
  /** A capability over this handoff and nothing else. */
  token: string
}

/**
 * What the wallet shows a person before they sign. Nothing here is believed on its own: the domain
 * and the account are hashed and held against `terms`, and the deposit against the payout proof.
 */
export interface InvoiceHandoffShow {
  payeeDomain: string
  /** The account the invoice names. Hashes to `terms.ibanHash`. */
  destination: PayoutDestination
  invoiced: { value: string; currency: string }
  deposit: { toAddress: string; amount: string; currency: string; chain: string }
}

export interface InvoiceHandoffLink {
  v: number
  /** The chain the escrow is minted against. A wallet on another refuses the link. */
  network: { name: string; nodeUrl: string }
  terms: InvoiceHandoffTerms
  transferId: string
  proofs: InvoiceHandoffRef
  show: InvoiceHandoffShow
}

/** A browser-held proof package. The wallet supplies its token and reads the live portal cut. */
export interface InvoiceClientHandoffLink extends Omit<InvoiceHandoffLink, "v" | "terms"> {
  v: 2
  invoice: { intentId: string; dkimKeyHash: string }
  /** Bridge's funding window, in Unix milliseconds. */
  expiresAt: number
}

export type InvoicePaymentLink = InvoiceHandoffLink | InvoiceClientHandoffLink

export function isClientInvoiceHandoff(link: InvoicePaymentLink): link is InvoiceClientHandoffLink {
  return link.v === 2 && "invoice" in link
}

/** One refusal shape: a link that does not read is not worth describing to whoever sent it. */
export class InvoiceHandoffLinkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "InvoiceHandoffLinkError"
  }
}

/** A field crosses the wire as hex or as a decimal, whichever its side of the service wrote. */
const FIELD = /^(?:0x[0-9a-fA-F]{1,64}|\d{1,78})$/
const DECIMAL = /^\d{1,78}$/

function toBase64Url(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function fromBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new InvoiceHandoffLinkError("not a link fragment")
  const padded = value.replace(/-/g, "+").replace(/_/g, "/")
  const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="))
  return Uint8Array.from(binary, (c) => c.charCodeAt(0))
}

const str = (value: unknown, label: string): string => {
  if (typeof value !== "string" || value.length === 0) {
    throw new InvoiceHandoffLinkError(`${label} is missing`)
  }
  return value
}

const field = (value: unknown, label: string): string => {
  const raw = str(value, label)
  if (!FIELD.test(raw)) throw new InvoiceHandoffLinkError(`${label} is not a field`)
  return raw
}

const decimal = (value: unknown, label: string): string => {
  const raw = str(value, label)
  if (!DECIMAL.test(raw)) throw new InvoiceHandoffLinkError(`${label} is not a whole number`)
  return raw
}

function destinationOf(value: unknown): PayoutDestination {
  const raw = value as Partial<{ iban: string; ukAccount: Record<string, unknown> }> | undefined
  if (raw && typeof raw.iban === "string") return { iban: str(raw.iban, "iban") }
  if (raw?.ukAccount) {
    return {
      ukAccount: {
        accountNumber: str(raw.ukAccount.accountNumber, "account number"),
        sortCode: str(raw.ukAccount.sortCode, "sort code"),
      },
    }
  }
  throw new InvoiceHandoffLinkError("the link names no payable account")
}

export function encodeInvoiceHandoff(link: InvoiceHandoffLink): string {
  const bytes = new TextEncoder().encode(JSON.stringify(link))
  if (bytes.length > MAX_INVOICE_FRAGMENT_BYTES) {
    throw new InvoiceHandoffLinkError(`handoff is ${bytes.length} bytes, over the link's limit`)
  }
  return toBase64Url(bytes)
}

/** Fail-closed: an unreadable or half-formed fragment yields nothing, never a partial link. */
export function decodeInvoiceHandoff(fragment: string): InvoiceHandoffLink {
  const bytes = fromBase64Url(fragment.trim())
  if (bytes.length > MAX_INVOICE_FRAGMENT_BYTES) {
    throw new InvoiceHandoffLinkError("handoff is over the link's limit")
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new InvoiceHandoffLinkError("not a link fragment")
  }
  const raw = parsed as Partial<InvoiceHandoffLink>
  if (raw?.v !== INVOICE_HANDOFF_VERSION) {
    throw new InvoiceHandoffLinkError(`link version ${String(raw?.v)} is not one this wallet reads`)
  }
  const terms = raw.terms as Partial<InvoiceHandoffTerms> | undefined
  const network = raw.network as Partial<InvoiceHandoffLink["network"]> | undefined
  const proofs = raw.proofs as Partial<InvoiceHandoffRef> | undefined
  const show = raw.show as Partial<InvoiceHandoffShow> | undefined
  const deposit = show?.deposit as Partial<InvoiceHandoffShow["deposit"]> | undefined
  const invoiced = show?.invoiced as Partial<InvoiceHandoffShow["invoiced"]> | undefined
  if (!terms || !network || !proofs || !show || !deposit || !invoiced) {
    throw new InvoiceHandoffLinkError("the link is missing what it has to carry")
  }
  return {
    v: INVOICE_HANDOFF_VERSION,
    network: {
      name: str(network.name, "network name"),
      nodeUrl: str(network.nodeUrl, "node url"),
    },
    terms: {
      token: field(terms.token, "token"),
      payeeDomainHash: field(terms.payeeDomainHash, "payee domain hash"),
      ibanHash: field(terms.ibanHash, "account hash"),
      invoiceMinor: decimal(terms.invoiceMinor, "invoiced total"),
      currency: decimal(terms.currency, "currency"),
      intentId: str(terms.intentId, "intent id"),
      funded: decimal(terms.funded, "funded amount"),
      swapFactory: field(terms.swapFactory, "swap factory"),
      relayerTip: decimal(terms.relayerTip, "relayer tip"),
      dkimKeyHash: field(terms.dkimKeyHash, "invoice key hash"),
      bridgeKeyHash: field(terms.bridgeKeyHash, "bridge key hash"),
      // Every one of these reaches a bigint through `BigInt`, which reads both spellings, so the
      // service's decimals and the page's hex are the same value and neither side has to convert.
    },
    transferId: str(raw.transferId, "transfer id"),
    proofs: {
      origin: str(proofs.origin, "proof origin"),
      id: str(proofs.id, "proof reference"),
      token: str(proofs.token, "proof token"),
    },
    show: {
      payeeDomain: str(show.payeeDomain, "payee domain"),
      destination: destinationOf(show.destination),
      invoiced: {
        value: str(invoiced.value, "invoiced value"),
        currency: str(invoiced.currency, "invoiced currency"),
      },
      deposit: {
        toAddress: str(deposit.toAddress, "deposit address"),
        amount: str(deposit.amount, "deposit amount"),
        currency: str(deposit.currency, "deposit currency"),
        chain: str(deposit.chain, "deposit chain"),
      },
    },
  }
}

/** Version 1 links remain readable; version 2 never carries server-computed escrow terms. */
export function decodeInvoicePayment(fragment: string): InvoicePaymentLink {
  if (fragment.length > Math.ceil((MAX_INVOICE_FRAGMENT_BYTES * 4) / 3) + 4) {
    throw new InvoiceHandoffLinkError("handoff is over the link's limit")
  }
  const raw = JSON.parse(new TextDecoder().decode(fromBase64Url(fragment.trim())))
  if (raw?.v !== 2) return decodeInvoiceHandoff(fragment)
  const intentId = str(raw.invoice?.intentId, "intent id")
  const dkimKeyHash = field(raw.invoice?.dkimKeyHash, "invoice key hash")
  if (!Number.isSafeInteger(raw.expiresAt) || raw.expiresAt <= 0) {
    throw new InvoiceHandoffLinkError("the funding window is missing")
  }
  if (!/^chrome-extension:\/\/[a-p]{32}$/.test(raw.proofs?.origin ?? "")) {
    throw new InvoiceHandoffLinkError("the browser proof reference is invalid")
  }
  // Reuse the version 1 validation for the shared display/network fields only.
  const shared = decodeInvoiceHandoff(
    encodeInvoiceHandoff({
      ...raw,
      v: 1,
      terms: {
        token: "0",
        payeeDomainHash: "0",
        ibanHash: "0",
        invoiceMinor: "0",
        currency: "0",
        swapFactory: "0",
        relayerTip: "0",
        intentId,
        funded: "0",
        dkimKeyHash,
        bridgeKeyHash: "0",
      },
    }),
  )
  const { terms: _terms, ...base } = shared
  return { ...base, v: 2, invoice: { intentId, dkimKeyHash }, expiresAt: raw.expiresAt }
}

/** The whole URL a payer opens. The payload is the fragment, so it reaches no server log. */
export function invoiceHandoffUrl(walletOrigin: string, link: InvoiceHandoffLink): string {
  return `${new URL(walletOrigin).origin}${INVOICE_HANDOFF_PATH}#${encodeInvoiceHandoff(link)}`
}

/** Reads back what `invoiceHandoffUrl` wrote. */
export function parseInvoiceHandoffUrl(url: string): InvoiceHandoffLink {
  return decodeInvoiceHandoff(new URL(url).hash.replace(/^#/, ""))
}
