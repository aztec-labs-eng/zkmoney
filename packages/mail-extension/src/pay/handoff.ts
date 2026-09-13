/**
 * Handing one invoice to the payer's wallet.
 *
 * The service holds both proofs already and knows what Bridge stands behind, so it mints the
 * reference and computes the terms; this page turns that into a link and watches for the wallet's
 * transaction. Nothing here signs, and the service on this path does not either — custody belongs
 * to the wallet that opens the link.
 *
 * The handoff is read back over a capability, not the tenant credential: the payer's wallet holds
 * no credential of this mailbox's, and should not need one to be handed a payment it is about to
 * make itself.
 */

import { HANDOFF_PREIMAGE, loadCredentialKey, signCredential } from "./credential"
import type { HandoffTerms } from "./handoffLink"
import { SERVICE_ORIGIN, SERVICE_TENANT, ServiceRefused, ServiceUnreachable } from "./service"
import type { InvoiceProofBody, PayoutProofBody } from "./service"

/** The capability over one handoff. Never in a path, a query or a body. */
export const HANDOFF_TOKEN_HEADER = "x-obsidion-handoff-token"

/** What the service answers when it has taken both proofs and computed the terms. */
export interface MintedHandoff {
  handoffId: string
  token: string
  terms: HandoffTerms
  deposit: { toAddress: string; amount: string; currency: string; chain: string }
  /**
   * `account` is the label the service completed from the supplier record. The link carries the
   * structured destination this page read instead, and the wallet hashes it against
   * `terms.ibanHash` — so the two agreeing is checked rather than assumed.
   */
  show: { payeeDomain: string; account: string; invoiced: { value: string; currency: string } }
  transferId: string
  intentId: string
}

/** What the wallet reported back, or null while it has not sent yet. */
export interface HandoffSent {
  txHash: string
  escrowAddress: string
  at: number
}

/**
 * Give the service both proofs and take back the reference and the terms.
 *
 * The terms are the service's, not this page's: `funded` is Bridge's own source amount plus what
 * L1 takes, and the account hash is the one the transfer was created against. A page that computed
 * them itself could mint a link that pulls more out of the payer than the invoice is worth.
 */
export async function mintHandoff(input: {
  messageId: string
  intentId: string
  transferId: string
  invoiceProof: InvoiceProofBody
  payoutProof: PayoutProofBody
}): Promise<MintedHandoff> {
  return call<MintedHandoff>(
    "POST",
    `${SERVICE_ORIGIN}/tenants/${SERVICE_TENANT}/invoices/${input.messageId}/handoff`,
    {
      intentId: input.intentId,
      transferId: input.transferId,
      invoiceProof: input.invoiceProof,
      payoutProof: input.payoutProof,
    },
    await credential(HANDOFF_PREIMAGE(SERVICE_TENANT, input.messageId)),
  )
}

/** Only Bridge's current instructions/freshness. The proof package and escrow terms stay in the client. */
export async function prepareHandoffTransfer(input: {
  messageId: string
  intentId: string
  transferId: string
}): Promise<{
  deposit: MintedHandoff["deposit"]
  expiresAt: number
}> {
  return call(
    "POST",
    `${SERVICE_ORIGIN}/tenants/${SERVICE_TENANT}/invoices/${input.messageId}/handoff-transfer`,
    { intentId: input.intentId, transferId: input.transferId },
    await credential(HANDOFF_PREIMAGE(SERVICE_TENANT, input.messageId)),
  )
}

/** Whether the wallet has sent its transaction yet. Polled until it has. */
export async function handoffStatus(
  origin: string,
  handoffId: string,
  token: string,
): Promise<{ sent: HandoffSent | null }> {
  const url = `${origin}/handoff/${encodeURIComponent(handoffId)}/status`
  let response: Response
  try {
    response = await fetch(url, { headers: { [HANDOFF_TOKEN_HEADER]: token } })
  } catch (error) {
    throw new ServiceUnreachable(origin, error)
  }
  if (!response.ok) throw new ServiceRefused(response.status, `handoff status ${response.status}`)
  return (await response.json()) as { sent: HandoffSent | null }
}

const credential = async (preimage: string): Promise<string> =>
  signCredential({ key: await loadCredentialKey(), tenantId: SERVICE_TENANT, preimage })

async function call<T>(method: string, url: string, body: unknown, signed: string): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, {
      method,
      headers: { "content-type": "application/json", "x-obsidion-invoice-signature": signed },
      body: JSON.stringify(body),
    })
  } catch (error) {
    throw new ServiceUnreachable(SERVICE_ORIGIN, error)
  }
  const text = await response.text()
  let parsed: unknown = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  if (!response.ok) {
    const { error: refusal, details, ...rest } = (parsed ?? {}) as {
      error?: string
      details?: Record<string, unknown>
    }
    throw new ServiceRefused(
      response.status,
      refusal ?? `${response.status} from the service`,
      details ?? (rest as Record<string, unknown>),
    )
  }
  return parsed as T
}
