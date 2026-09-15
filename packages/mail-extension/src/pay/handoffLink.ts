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

/** Where the wallet serves the landing page, unless `wallet.config` says otherwise. */
export const WALLET_ORIGIN = new URL(import.meta.env.VITE_WALLET_ORIGIN ?? "http://localhost:5173").origin

/**
 * The origins the manifest lets a wallet page reach this extension from (`externally_connectable`),
 * written at build time. A wallet outside them can open the link but cannot answer it.
 */
export const WALLET_ORIGIN_PATTERNS: readonly string[] = (
  (import.meta.env.VITE_WALLET_ORIGINS as string | undefined) ?? `${WALLET_ORIGIN}/*`
)
  .split(",")
  .map((pattern) => pattern.trim())
  .filter(Boolean)

export const WALLET_CONFIG_KEY = "wallet.config"

export interface WalletConfig {
  origin: string
}

/** The wallet a payment is handed to: the setting, or the build's default. */
export async function readWalletOrigin(): Promise<string> {
  const stored = await chrome.storage.local.get(WALLET_CONFIG_KEY)
  const config = stored[WALLET_CONFIG_KEY] as WalletConfig | undefined
  return config?.origin ? new URL(config.origin).origin : WALLET_ORIGIN
}

/**
 * The wallet's origin, from what a person typed. Only a bare address is taken: a path, a query or
 * text run into an existing value ("http://localhosthttps://…") still parses as a URL, with a
 * host nobody meant, so anything beyond scheme, host and port is refused rather than kept.
 */
export function walletOriginOf(text: string): string {
  const trimmed = text.trim()
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error("Enter the wallet's address, like https://wallet.example")
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error("The wallet address must start with http:// or https://")
  const bare = url.pathname === "/" && !url.search && !url.hash && !url.username && !url.password
  if (!bare || !/^[a-z0-9.-]+$/i.test(url.hostname)) {
    throw new Error(`Enter just the wallet's address, like ${url.origin}`)
  }
  return url.origin
}

/** Sets the wallet, or clears the setting so the build's default applies. */
export async function writeWalletOrigin(url: string | null): Promise<void> {
  if (url === null) return chrome.storage.local.remove(WALLET_CONFIG_KEY)
  await chrome.storage.local.set({ [WALLET_CONFIG_KEY]: { origin: walletOriginOf(url) } })
}

/** The same link on the configured wallet: the service mints one for its own wallet, the setting decides. */
export function onWallet(url: string, walletOrigin: string): string {
  const target = new URL(url)
  const wallet = new URL(walletOrigin)
  target.protocol = wallet.protocol
  target.host = wallet.host
  return target.toString()
}

/** Whether one of the manifest's match patterns, with a wildcard host or port or neither, admits the origin. */
export function walletOriginAdmitted(origin: string, patterns: readonly string[] = WALLET_ORIGIN_PATTERNS): boolean {
  const url = new URL(origin)
  return patterns.some((pattern) => {
    const m = /^(\*|https?):\/\/([^/]+)\/(.*)$/.exec(pattern)
    if (!m) return false
    const [, scheme, hostPort] = m
    if (scheme !== "*" && `${scheme}:` !== url.protocol) return false
    const [host, port] = hostPort!.split(":") as [string, string | undefined]
    const hostOk = host === "*" || (host.startsWith("*.")
      ? url.hostname === host.slice(2) || url.hostname.endsWith(host.slice(1))
      : url.hostname === host)
    const portOk = port === undefined ? url.port === "" : port === "*" || url.port === port
    return hostOk && portOk
  })
}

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
  swapFactory: string
  relayerTip: string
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

export function clientHandoffUrl(link: ClientHandoffLink, walletOrigin = WALLET_ORIGIN): string {
  return `${new URL(walletOrigin).origin}${INVOICE_HANDOFF_PATH}#${encodeClientHandoff(link)}`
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
      swapFactory: terms.swapFactory,
      relayerTip: terms.relayerTip,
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
