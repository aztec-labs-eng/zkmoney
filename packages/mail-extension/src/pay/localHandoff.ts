/** Chrome adapter: proofs stay in trusted extension session storage across tabs and worker restarts. */
import { encodeClientHandoff, readWalletOrigin, type ClientHandoffLink } from "./handoffLink"
import type { browserInvoiceWitness } from "./invoiceWitness"
import type { PayoutProofBody } from "./service"

const PREFIX = "invoice.handoff."
const key = (id: string) => `${PREFIX}${id}`
const secret = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("")

export interface LocalHandoff {
  token: string
  expiresAt: number
  fragment: string
  invoice: Awaited<ReturnType<typeof browserInvoiceWitness>>
  payout: PayoutProofBody
  sent: { txHash: string; escrowAddress: string; at: number } | null
}

export async function keepLocalHandoff(input: {
  link: Omit<ClientHandoffLink, "proofs">
  invoice: LocalHandoff["invoice"]
  payout: LocalHandoff["payout"]
}): Promise<ClientHandoffLink> {
  const id = secret()
  const token = secret()
  const link: ClientHandoffLink = {
    ...input.link,
    proofs: { origin: `chrome-extension://${chrome.runtime.id}`, id, token },
  }
  const held = await chrome.storage.session.get(null)
  const stale = Object.entries(held).filter(
    ([name, record]) => name.startsWith(PREFIX) && (record as LocalHandoff).expiresAt <= Date.now(),
  )
  await chrome.storage.session.remove(stale.map(([name]) => name))
  const record: LocalHandoff = {
    token,
    expiresAt: link.expiresAt,
    fragment: encodeClientHandoff(link),
    invoice: input.invoice,
    payout: input.payout,
    sent: null,
  }
  await chrome.storage.session.set({ [key(id)]: record })
  return link
}

export async function localHandoffStatus(id: string, token: string): Promise<Pick<LocalHandoff, "sent">> {
  return { sent: (await authorised(id, token)).sent }
}

async function authorised(id: unknown, token: unknown, allowExpired = false): Promise<LocalHandoff> {
  if (typeof id !== "string" || !/^[a-f0-9]{48}$/.test(id) || typeof token !== "string")
    throw new Error("Unknown payment link")
  const record = (await chrome.storage.session.get(key(id)))[key(id)] as LocalHandoff | undefined
  if (!record || record.token !== token) throw new Error("Unknown payment link")
  if (record.expiresAt <= Date.now() && !record.sent && !allowExpired)
    throw new Error("This transfer's funding window has expired. Create a fresh transfer.")
  return record
}

/** Only the configured wallet origin gets this capability API; Gmail content scripts never do. */
export async function serveLocalHandoff(message: unknown, sender: chrome.runtime.MessageSender): Promise<unknown> {
  if (!sender.url || new URL(sender.url).origin !== (await readWalletOrigin())) throw new Error("Wallet origin refused")
  const input = message as { type?: string; id?: string; token?: string; txHash?: string; escrowAddress?: string }
  if (input?.type !== "INVOICE_HANDOFF_READ" && input?.type !== "INVOICE_HANDOFF_SENT")
    throw new Error("Unknown handoff request")
  const record = await authorised(input.id, input.token, input.type === "INVOICE_HANDOFF_SENT")
  if (input.type === "INVOICE_HANDOFF_READ")
    return { fragment: record.fragment, invoice: record.invoice, payout: record.payout, sent: record.sent }
  const hex = /^0x[0-9a-fA-F]{1,64}$/
  if (!hex.test(input.txHash ?? "") || !hex.test(input.escrowAddress ?? ""))
    throw new Error("Invalid transaction receipt")
  if (record.sent && (record.sent.txHash !== input.txHash || record.sent.escrowAddress !== input.escrowAddress))
    throw new Error("This payment already has a transaction")
  record.sent ??= { txHash: input.txHash!, escrowAddress: input.escrowAddress!, at: Date.now() }
  await chrome.storage.session.set({ [key(input.id!)]: record })
  return { ok: true }
}
