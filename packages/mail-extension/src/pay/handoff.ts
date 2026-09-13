/** Local transfer preparation and support for legacy service-held handoffs. */

import { HANDOFF_PREIMAGE, loadCredentialKey, signCredential } from "./credential"
import type { HandoffTerms } from "./handoffLink"
import { SERVICE_ORIGIN, SERVICE_TENANT, ServiceRefused, ServiceUnreachable, transferStatus } from "./service"
import type { InvoiceProofBody, PayoutProofBody } from "./service"
import type { VerifiedBridgeTransfer } from "./bridgeWebhook"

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

export class TransferExpired extends Error {
  constructor() {
    super("The transfer's funding window has expired. Try again to create a fresh transfer.")
    this.name = "TransferExpired"
  }
}

/** The client's funding deadline policy, measured from Bridge's signed creation time. */
const freshnessSeconds = Number(import.meta.env.VITE_TRANSFER_FRESHNESS_SECONDS ?? 15 * 60)

/** Build from verified Bridge data; only the current payment status needs a service read. */
export async function prepareHandoffTransfer(input: {
  intentId: string
  transferId: string
  transfer: VerifiedBridgeTransfer
}): Promise<{
  deposit: MintedHandoff["deposit"]
  expiresAt: number
}> {
  if (!Number.isSafeInteger(freshnessSeconds) || freshnessSeconds <= 0)
    throw new Error("The transfer funding window must be a positive number of seconds")
  const { transfer } = input
  if (transfer.id !== input.transferId) throw new Error("Bridge's signed delivery is for another transfer")
  if (transfer.state !== "awaiting_funds") throw new Error("Bridge's signed transfer is not awaiting payment")
  const status = await transferStatus(input.intentId, input.transferId)
  if (status.transferId !== input.transferId) throw new Error("The service returned another transfer's status")
  if (status.state !== "awaiting_funds") throw new Error("This transfer is no longer awaiting its first payment")
  const now = Date.now()
  if (!Number.isSafeInteger(transfer.createdAt) || transfer.createdAt <= 0 || transfer.createdAt > now + 60_000)
    throw new Error("Bridge's transfer creation time is invalid; check this device's clock")
  const expiresAt = Math.min(transfer.createdAt, now) + freshnessSeconds * 1000
  if (expiresAt <= now) throw new TransferExpired()
  return { deposit: transfer.deposit, expiresAt }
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
