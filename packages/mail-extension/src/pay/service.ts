/**
 * The invoice service, as the pay page calls it.
 *
 * Three calls, in order: file the message the reader is looking at, quote it, pay it. The service
 * does the work the page cannot: it prices the debit, opens the escrow or the bank transfer, and
 * mints the claim link. The page holds the bytes and the approval, and hands both over. On the
 * bank route a fourth call reads the intent back until its funding leg has landed on L1.
 *
 * Every refusal the service gives is written to be read by a person, so it is carried verbatim in
 * `ServiceRefused` rather than mapped to a code and lost.
 */

import {
  INGEST_PREIMAGE,
  INTENT_PREIMAGE,
  PAY_PREIMAGE,
  SETTLE_PREIMAGE,
  loadCredentialKey,
  signCredential,
} from "./credential"

/** Where the service answers, written into the manifest at build time beside this default. */
export const SERVICE_ORIGIN = new URL(
  import.meta.env.VITE_INVOICE_SCANNER_ORIGIN ?? "http://localhost:8090",
).origin

/** The one mailbox tenant a single-mailbox deployment has. */
export const SERVICE_TENANT = import.meta.env.VITE_INVOICE_SCANNER_TENANT ?? "aztec"

export class ServiceRefused extends Error {
  constructor(
    readonly status: number,
    readonly refusal: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(refusal)
    this.name = "ServiceRefused"
  }
}

export class ServiceUnreachable extends Error {
  constructor(readonly origin: string, cause: unknown) {
    super(`the invoice service at ${origin} did not answer`, { cause })
    this.name = "ServiceUnreachable"
  }
}

/**
 * What `/invoices` files. `raw` is the message as Gmail delivered it; `extraction` is what this
 * side read out of it, which the service takes when its own classifier finds no total in the text
 * parts, as it does for a PDF invoice.
 */
export interface FileInvoiceInput {
  messageId: string
  threadId?: string
  raw: string
  receivedAt?: string
  extraction?: {
    amount: { value: string; currency: string }
    reference?: string
    iban?: string
    ukAccount?: { accountNumber: string; sortCode: string }
    accountName?: string
    /** How the provider files the holder: a company by name, a person by first and last name. */
    accountOwnerType?: "business" | "individual"
    bankName?: string
    bic?: string
    address?: {
      streetLine1: string
      streetLine2?: string
      city: string
      state?: string
      postalCode?: string
      country?: string
    }
  }
}

export interface FiledInvoice {
  inserted: boolean
  invoice: { messageId: string; threadId: string | null; receivedAt: string }
}

/** The service's `PayResponse`, as much of it as the page renders. */
export interface PayOutcome {
  intentId: string
  state: string
  evidence: "proven" | "parsed" | "none"
  invoiced: { value: string; currency: string }
  payee: { domain: string; firstTime: boolean; timesPaid: number; replyTo: string }
  debit: {
    quoted: string
    quotedDisplay: string
    max: string
    maxDisplay: string
    token?: { symbol: string }
  }
  receives?: { display: string; token?: { symbol: string } }
  /** Bridge's rate between what is funded and what the payee receives, on the bank route. */
  exchangeRate?: string
  route: "wallet" | "bank"
  /** Wallet route only: why the invoice was not paid to its bank account. */
  bankRefusal?: string
  /** Wallet route only. `walletUrl` is the zk.money paylink, the one link the wallet opens. */
  claim?: { url: string; walletUrl: string; intentId: string; escrowAddress: string }
  /** Bank route only: what to fund, and the transfer it settles. */
  deposit?: {
    transferId: string
    chain: string
    currency: string
    /** The source amount to deposit, in the funding stablecoin, as the provider computed it. */
    amount: string
    /** What the payee receives: the invoiced figure in the invoice's currency. */
    invoiced: { amount: string; currency: string }
    exchangeRate?: string
    toAddress: string
    payout: { externalAccountId: string; accountName: string; account: string; matchLevel: string }
  }
  /** Bank route with a funding chain: the L2 burn towards `deposit.toAddress`. */
  funding?: FundingLeg
  accountChanged?: { from: string[]; to: string }
  /** Wallet route: the service's own deposit into the escrow. */
  txHash?: string
  /** Wallet route: the deposit as it landed. `invoice` says whether the invoice proof decided it. */
  escrowTx?: { invoice: boolean; block?: number; sendMs?: number }
}

/** The service's `FundingRecord`, as much of it as the page renders. */
export interface FundingLeg {
  transferId: string
  toAddress: string
  /** Bridge's figure, and what the L2 burn carried: the figure plus what L1 deducts on the way. */
  amount: string
  baseUnits: string
  burned: string
  token?: { symbol: string }
  l2TxHash: string
  withdrawalId: string
  /** `burned` until L1 releases, then `delivered`. The intent's own state is what says `funded`. */
  state: string
  /** Set once L1 released. `balance` is what the address held right after. */
  l1: { txHash: string | null; balance: string } | null
}

/** `GET /tenants/:tenantId/intents/:intentId`: one bank-route intent and its funding leg. */
export interface IntentStatus {
  intentId: string
  state: string
  route: "bank"
  deposit: { transferId: string; toAddress: string; amount: string; currency: string }
  funding: FundingLeg
}

/** What a 502 on pay says when the funding leg refused and the transfer waits at Bridge. */
export interface FundingRefusal {
  transferId: string
  toAddress: string
  /** `<amount> <currency> on <chain>`, what an operator funds by hand. Absent when the burn failed. */
  amount?: string
}

/**
 * What a 409 on settle says when the transfer was too old to fund. The service has already created
 * the replacement; what it needs back is a payout proof over the new transfer's own delivery.
 */
export interface StaleTransfer {
  /** The transfer that aged out. */
  transferId: string
  replacedBy: string
  toAddress: string
  amount: string
  currency: string
  chain: string
  ageSeconds: string
  windowSeconds: string
}

/** The refusal's details as a stale transfer, or null for any other refusal. */
export function staleTransfer(error: ServiceRefused): StaleTransfer | null {
  const d = error.details ?? {}
  if (error.status !== 409 || typeof d.replacedBy !== "string") return null
  const text = (key: string) => (typeof d[key] === "string" ? (d[key] as string) : "")
  return {
    transferId: text("transferId"),
    replacedBy: d.replacedBy,
    toAddress: text("toAddress"),
    amount: text("amount"),
    currency: text("currency"),
    chain: text("chain"),
    ageSeconds: text("ageSeconds"),
    windowSeconds: text("windowSeconds"),
  }
}

/** The refusal's details as a funding refusal, or null for any other refusal. */
export function fundingRefusal(error: ServiceRefused): FundingRefusal | null {
  const details = error.details ?? {}
  if (error.status !== 502) return null
  if (typeof details.transferId !== "string" || typeof details.toAddress !== "string") return null
  return {
    transferId: details.transferId,
    toAddress: details.toAddress,
    ...(typeof details.amount === "string" ? { amount: details.amount } : {}),
  }
}

export interface PayInput {
  messageId: string
  invoiced: { value: string; currency: string }
}

/**
 * What the wallet route funds against: the leaves as the prover published them and the message they
 * were made over. The service rebuilds every deposit argument from these itself.
 */
export interface InvoiceProofBody {
  /** The message, base64. */
  raw: string
  leaves: { publicInputs: string[]; proofFields: string[] }[]
  keys: Record<"leaf" | "leafFinal" | "leafB64", { fields: string[]; hash: string }>
}


/** What the page proved about Bridge's delivery, as the escrow verifies it. */
export interface PayoutProofBody {
  publicInputs: string[]
  proofFields: string[]
  vk: { fields: string[]; hash: string }
}

/** The transaction that pays one invoice, as SENT. Paid is what Bridge does with it. */
export interface SettleOutcome {
  intentId: string
  transferId: string
  escrowAddress: string
  txHash: string
  /** What the escrow was funded with, in the settlement token base units. */
  funded: string
  deposit: { toAddress: string; amount: string; currency: string }
  sendMs?: number
  /** Calls the ClaimFPC dispatched, when the service paid through it. */
  sponsored?: number
  /** What the fee payer was charged, in fee-juice base units. */
  feePaid?: string
}

/**
 * Pay the invoice out of an escrow whose address commits to it: the invoice's own proof and the
 * proof of Bridge's signed delivery, in one call, answered as soon as the transaction is sent.
 */
export function settleInvoice(input: {
  messageId: string
  intentId: string
  transferId: string
  invoiceProof: InvoiceProofBody
  payoutProof: PayoutProofBody
}): Promise<SettleOutcome> {
  return call(
    "POST",
    `/tenants/${SERVICE_TENANT}/invoices/${input.messageId}/settle`,
    {
      intentId: input.intentId,
      transferId: input.transferId,
      invoiceProof: input.invoiceProof,
      payoutProof: input.payoutProof,
    },
    SETTLE_PREIMAGE(SERVICE_TENANT, input.messageId),
  )
}

export function fileInvoice(input: FileInvoiceInput): Promise<FiledInvoice> {
  return call(
    "POST",
    `/tenants/${SERVICE_TENANT}/invoices`,
    input,
    INGEST_PREIMAGE(SERVICE_TENANT, input.messageId),
  )
}

export function quotePayment(input: PayInput): Promise<PayOutcome> {
  return call(
    "POST",
    `/tenants/${SERVICE_TENANT}/invoices/${input.messageId}/pay`,
    { mode: "quote", invoiced: input.invoiced },
    PAY_PREIMAGE(
      SERVICE_TENANT,
      input.messageId,
      "quote",
      input.invoiced.value,
      input.invoiced.currency,
      "",
    ),
  )
}

/**
 * Pays at the ceiling the quote named. A first-time payee is acknowledged here because the page is
 * the approval: the person pressing the button has the invoice in front of them.
 */
export function payInvoice(
  input: PayInput & { approvedMaxInput: string; invoiceProof?: InvoiceProofBody },
): Promise<PayOutcome> {
  return call(
    "POST",
    `/tenants/${SERVICE_TENANT}/invoices/${input.messageId}/pay`,
    {
      mode: "pay",
      invoiced: input.invoiced,
      approvedMaxInput: input.approvedMaxInput,
      acknowledgeFirstTimePayee: true,
      acknowledgeAccountChange: true,
      ...(input.invoiceProof ? { invoiceProof: input.invoiceProof } : {}),
    },
    PAY_PREIMAGE(
      SERVICE_TENANT,
      input.messageId,
      "pay",
      input.invoiced.value,
      input.invoiced.currency,
      input.approvedMaxInput,
    ),
  )
}

/**
 * What Bridge says about one transfer now.
 *
 * `underfunded` is the state worth watching after a claim is sent: the deposit landed short of what
 * the payee's side needs, so Bridge holds the transfer and names what is still owed.
 */
export interface TransferStatus {
  transferId: string
  state: string
  awaitingFunds: boolean
  shortfall?: { amount: string; currency: string; chain: string; toAddress?: string }
}

export function transferStatus(intentId: string, transferId: string): Promise<TransferStatus> {
  return call(
    "GET",
    `/tenants/${SERVICE_TENANT}/intents/${encodeURIComponent(intentId)}/transfer/${encodeURIComponent(
      transferId,
    )}`,
    undefined,
    INTENT_PREIMAGE(SERVICE_TENANT, intentId),
  )
}

/** The intent's custody state now. Polled until `state` is `funded`. */
export function intentStatus(intentId: string): Promise<IntentStatus> {
  return call(
    "GET",
    `/tenants/${SERVICE_TENANT}/intents/${encodeURIComponent(intentId)}`,
    undefined,
    INTENT_PREIMAGE(SERVICE_TENANT, intentId),
  )
}

/**
 * Where the page reads the deliveries Bridge posted to the service for one intent. Each read is signed
 * over the intent's preimage, like the status poll, since a delivery names the payee and the account.
 */
export function deliveriesSource(intentId: string): { sinkUrl: string; fetch: typeof fetch } {
  return {
    sinkUrl: `${SERVICE_ORIGIN}/tenants/${SERVICE_TENANT}/intents/${encodeURIComponent(intentId)}`,
    fetch: async (input, init) => {
      const credential = await signCredential({
        key: await loadCredentialKey(),
        tenantId: SERVICE_TENANT,
        preimage: INTENT_PREIMAGE(SERVICE_TENANT, intentId),
      })
      return fetch(input, { ...init, headers: { "x-obsidion-invoice-signature": credential } })
    },
  }
}

/** Every call is signed over the endpoint's preimage, so the service's gate can spend it once. */
async function call<T>(method: string, path: string, body: unknown, preimage: string): Promise<T> {
  const credential = await signCredential({
    key: await loadCredentialKey(),
    tenantId: SERVICE_TENANT,
    preimage,
  })
  let response: Response
  try {
    response = await fetch(`${SERVICE_ORIGIN}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        "x-obsidion-invoice-signature": credential,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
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
    // The service spreads a refusal's machine-readable fields beside `error` rather than nesting
    // them, so everything but the sentence is the detail.
    const { error: refusal, details, ...rest } = (parsed ?? {}) as {
      error?: string
      details?: Record<string, unknown>
    }
    throw new ServiceRefused(
      response.status,
      refusal ?? (response.status === 404
        ? `The invoice service at ${SERVICE_ORIGIN} has no ${method} ${path} route; check its address and version`
        : `${response.status} from the service (${method} ${path})`),
      details ?? (rest as Record<string, unknown>),
    )
  }
  return parsed as T
}
