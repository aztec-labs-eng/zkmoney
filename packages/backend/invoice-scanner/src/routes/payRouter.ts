import { INVOICE_SWAP_RELAYER_TIP } from "@obsidion/core/constants"
/**
 * Paying one invoice.
 *
 *   POST /tenants/:tenantId/invoices/:messageId/pay
 *
 * Two modes on one path. "quote" prices the settlement and answers with the figures a payer has to
 * approve; "pay" escrows against figures already approved. The mode, the approved total and the
 * approved ceiling all sit inside the signed preimage, so a credential minted to look at a price
 * cannot spend money and a payer is never debited against a figure it did not see.
 *
 * Payability is the alignment gate and nothing softer: a verdict that is not a DKIM pass aligned
 * with the From domain yields no `AlignedInvoice`, so it reaches neither a commitment nor an escrow.
 *
 * The figure committed is the one the store holds, carrying its evidence. A total the classifier
 * read is committed as `parsed` and says so in every field it reaches; only the prover service
 * writes a proven one, and nothing here promotes one to the other.
 *
 * Custody state lives on the intent (intended/escrowed/funded), not on the invoice row. Settling the
 * tenant's ledger stays POST .../paid, which takes the transaction that did it.
 *
 * On the bank route the money leaves here too: once Bridge has named the deposit address, the
 * funding chain burns the tenant's L2 balance towards it and the answer carries the burn. The L1
 * release is asynchronous, so GET /tenants/:tenantId/intents/:intentId is what a page polls.
 */

import { toBaseUnits } from "../pay/token.js"
import { Router, type Request } from "express"
import { z } from "zod"

import type { ScannedInvoice } from "../mailCore.js"
import {
  advance,
  alignedInvoice,
  buildCommitment,
  buildSettlementQuote,
  buildReplyDraft,
  completePayout,
  preparePayout,
  PayoutRefused,
  createEscrow,
  createPaymentIntent,
  EscrowBindingUnavailableError,
  EscrowChainUnavailableError,
  EscrowLinkError,
  EscrowMismatchError,
  fromBaseUnits,
  isExpired,
  parsedAmount,
  provenAmount,
  settlesInvoice,
  replyToAddress,
  type ClaimLink,
  type BridgeApi,
  type ClaimRecord,
  type ClaimReplyDraft,
  type DepositInstruction,
  accountLabel,
  assertFundable,
  transferAgeSeconds,
  AWAITING_FUNDS,
  UNDERFUNDED,
  destinationOf,
  fundDeposit,
  FundingRefused,
  watchDelivery,
  type FundingChain,
  type FundingRecord,
  type PayoutConfig,
  type PayoutDestination,
  type PayoutFallback,
  type CommittedAmount,
  type EscrowBinding,
  type EscrowChain,
  type FieldHex,
  type PaymentIntent,
  type SettlementQuote,
  type TokenRef,
  buildInvoiceWitness,
  InvoiceProofRefused,
  type InvoiceWitness,
  payeeLockFor,
  payoutDestinationHash,
} from "../pay/index.js"
import { toFieldHex } from "../pay/fields.js"
import {
  InvoicePayRefused,
  assertPayoutMatches,
  fundedAmount,
  minorUnits,
  packCurrency,
  payInvoiceThroughEscrow,
  type InvoicePayChain,
  type InvoiceTermsInput,
} from "../pay/invoiceEscrowPay.js"
import { handoffInvoice, handoffTerms, type HandoffStore } from "../pay/handoff.js"
import type { InvoiceRow, PgInvoiceStore } from "../store/PgInvoiceStore.js"
import { HttpError, respondHttpError } from "../httpError.js"
import { pathParam, requireTenant, tenantOf, type TenantGateDeps } from "./gate.js"
import { validateRequest } from "./validation.js"

/** The digest routes' namespace; the rest of the preimage is what scopes a credential to one call. */
const NS = "OBSIDION_INVOICE_AUTH_V1"

export const PAY_PREIMAGE = (
  tenantId: string,
  messageId: string,
  mode: PayMode,
  value: string,
  currency: string,
  approvedMaxInput: string,
) => `${NS}:PAY:${mode}:${tenantId}:${messageId}:${value} ${currency}:${approvedMaxInput}`

export const SETTLE_PREIMAGE = (tenantId: string, messageId: string) =>
  `${NS}:SETTLE:${tenantId}:${messageId}`

export const HANDOFF_PREIMAGE = (tenantId: string, messageId: string) =>
  `${NS}:HANDOFF:${tenantId}:${messageId}`

export const INTENT_PREIMAGE = (tenantId: string, intentId: string) =>
  `${NS}:INTENT:${tenantId}:${intentId}`

/** Tens of bps of headroom, refunded when unspent. Zero would race every quote. */
const DEFAULT_BUFFER_BPS = 50

const BASE_UNITS = /^(?:0|[1-9]\d{0,38})$/

export type PayMode = "quote" | "pay"

const VerificationKeySchema = z.object({ fields: z.array(z.string()), hash: z.string() })

const PaySchema = z
  .object({
    /** The default is the mode that moves no money. */
    mode: z.enum(["quote", "pay"]).default("quote"),
    /** The total the payer approved. Matched against the row, so a figure that moved refuses. */
    invoiced: z.object({ value: z.string().min(1).max(40), currency: z.string().length(3) }),
    /** Funding-token base units the payer approved as the ceiling on its debit. */
    approvedMaxInput: z.string().regex(BASE_UNITS).optional(),
    bufferBps: z.number().int().min(1).max(5_000).optional(),
    /** A payee with no settled history is confirmed on its own, never inside a batch. */
    acknowledgeFirstTimePayee: z.boolean().optional(),
    /** Required when this payee's invoice names an account they were not last paid on. */
    acknowledgeAccountChange: z.boolean().optional(),
    /** The wallet route's invoice proof, and the message it was made over. Rebuilt, never trusted. */
    invoiceProof: z
      .object({
        raw: z.string().min(1),
        leaves: z
          .array(z.object({ publicInputs: z.array(z.string()), proofFields: z.array(z.string()) }))
          .min(1)
          .max(31),
        keys: z.object({ leaf: VerificationKeySchema, leafFinal: VerificationKeySchema, leafB64: VerificationKeySchema }),
      })
      .optional(),
  })
  .refine((b) => b.mode !== "pay" || b.approvedMaxInput !== undefined, {
    message: "approvedMaxInput is required to pay: an unbounded debit is not an approval",
    path: ["approvedMaxInput"],
  })

type PayBody = z.infer<typeof PaySchema>

/** What only a page can make: the invoice's own proof, and the proof of Bridge's signed delivery. */
const SettleSchema = z.object({
  intentId: z.string().min(1).max(64),
  transferId: z.string().min(1).max(128),
  invoiceProof: z.object({
    raw: z.string().min(1),
    leaves: z
      .array(z.object({ publicInputs: z.array(z.string()), proofFields: z.array(z.string()) }))
      .min(1)
      .max(31),
    keys: z.object({
      leaf: VerificationKeySchema,
      leafFinal: VerificationKeySchema,
      leafB64: VerificationKeySchema,
    }),
  }),
  payoutProof: z.object({
    publicInputs: z.array(z.string()).length(13),
    proofFields: z.array(z.string()).length(410),
    vk: z.object({ fields: z.array(z.string()).length(115), hash: z.string() }),
  }),
})

type SettleBody = z.infer<typeof SettleSchema>

/** The handoff takes exactly what `settle` takes: the same two proofs, against the same transfer. */
const HandoffSchema = SettleSchema
type HandoffBody = SettleBody


/** A committed amount that carries a figure. `none` has nothing to settle. */
type PayableAmount = Extract<CommittedAmount, { value: string }>

export interface RoutePrice {
  /** Funding-token base units the route wants for the exact output. */
  quotedInput: string
  quotedAt: number
  deadline: number
}

export interface SettlementRoute {
  /** Prices the intent's exact output. Exact-input pricing cannot answer this question. */
  quote(intent: PaymentIntent): Promise<RoutePrice>
}

export interface EscrowDeps {
  binding: EscrowBinding
  /** Origin this service serves the claim page from. */
  claimOrigin: string
  /** Origin the wallet serves paylinks from. The claim link is pinned to it. */
  walletOrigin: string
  /** How long the payee has to claim, measured from the L2 head. */
  windowSeconds: number
  /** Absent means no node: the deposit is still built, and reported as unsent. */
  chain?: EscrowChain
  /** Rebuilds the page's invoice proof into deposit arguments. Defaults to `buildInvoiceWitness`. */
  witness?: typeof buildInvoiceWitness
  /** Where an invoice escrow is funded and claimed. Absent means `settle` answers 503. */
  invoicePay?: InvoicePayChain
}

export interface PayRouterDeps {
  /** One row per request; this route never writes to the ledger. */
  store: Pick<PgInvoiceStore, "invoice">
  gate: TenantGateDeps
  tokens: {
    /** What the payer spends. */
    funding: TokenRef
    /** What the payee receives, per invoiced currency. A currency with no token is unpayable. */
    settlement: Record<string, TokenRef>
  }
  /** The L2 account that funds the escrow and that unspent swap input refunds to. */
  payer: string
  bufferBps?: number
  /** Absent until the settlement lane is wired; the route then answers 503 rather than pretending. */
  route?: SettlementRoute
  /** Absent until the escrow lane is wired; quoting still works, paying answers 503. */
  escrow?: EscrowDeps
  /** Sends the link back into the invoice thread. Absent means the payer sends the draft themselves. */
  mailer?: ClaimMailer
  /** Absent means the link is returned to the payer and nothing serves the claim page for it. */
  claims?: ClaimWriter
  /** Where a minted handoff is kept for the payer's wallet to read. Absent means minting 503s. */
  handoffs?: HandoffStore
  /** Absent means bank payouts are off and an invoice naming an account still takes the wallet route. */
  payout?: PayoutDeps
}

/**
 * The supplier record an AP department already keeps: the fields Bridge files an account under that
 * an invoice does not print, and the account this tenant last paid this payee on.
 */
export interface SupplierBook {
  supplier(
    tenantId: string,
    payeeDomain: string,
  ): Promise<{ fallback: PayoutFallback; knownIbans: string[] }>
}

/** Paying a supplier's bank instead of their wallet. Absent means every payment takes the wallet route. */
export interface PayoutDeps {
  config: PayoutConfig
  /**
   * `payoutAttest`'s name for the webhook key this service accepts deliveries under. An invoice
   * escrow's terms commit to it, so the composition root derives it from the configured PEM once
   * and the address refuses a proof signed by anything else.
   */
  bridgeKeyHash: bigint
  /**
   * How old a transfer may be when a claim is built against it, in seconds.
   *
   * Bridge fixes the rate at creation and pads the source amount for movement; past the window that
   * padding is spent and funding the address risks Bridge's `underfunded` path, which costs a second
   * transfer to clear. A stale claim is refused and a replacement created instead.
   */
  transferFreshnessSeconds: number
  bridge: BridgeApi
  suppliers: SupplierBook
  /** Tells the webhook endpoint what this transfer is for, so its events can be attested. */
  remember(entry: {
    tenantId: string
    transferId: string
    intentId: string
    destination: PayoutDestination
    amount: string
  }): Promise<void>
  /** What Bridge signed about a transfer. Absent means the deliveries route answers 503. */
  deliveries?(transferId: string): Promise<{
    tenantId: string
    intentId: string
    /** Unix seconds this service first recorded the transfer. The age fallback. */
    createdAt?: number
    signed: { rawBody: string; signature: string }[]
  } | null>
  /** Sends the tenant's funds to the deposit address. Absent means the address is answered unfunded. */
  funding?: FundingDeps
}

export interface FundingDeps {
  chain: FundingChain
  ledger: FundingLedger
  /** How the L1 watch polls. Defaults suit a relayer that finalizes within minutes. */
  watch?: { pollMs?: number; timeoutMs?: number }
}

/** One bank-route intent as the poll route reads it back. */
export interface FundedIntent {
  intent: PaymentIntent
  deposit: DepositInstruction
  funding: FundingRecord
}

/** Where a burn is recorded, and what the poll route and the L1 watch read and patch. */
export interface FundingLedger {
  put(entry: FundedIntent): Promise<void>
  get(tenantId: string, intentId: string): Promise<FundedIntent | null>
}

/** Where the claim page reads a link back from. Written here, never anywhere else. */
export interface ClaimWriter {
  put(record: ClaimRecord): Promise<void>
}

/** Step five. Replies from the payer's own mailbox, to the address the invoice came from. */
export interface ClaimMailer {
  reply(input: { tenantId: string; threadId: string | null; draft: ClaimReplyDraft }): Promise<void>
}

export interface PayResponse {
  intentId: string
  state: PaymentIntent["state"]
  /** "parsed" is the payer's assertion about the total; only "proven" is bound by a proof. */
  evidence: PayableAmount["evidence"]
  invoiced: { value: string; currency: string }
  payee: { domain: string; firstTime: boolean; timesPaid: number; replyTo: string }
  /** On the wallet route: why the bank route was not taken, in words a payer can act on. */
  bankRefusal?: string
  /** The invoiced total to the base unit. Not a minimum, not a range. */
  receives: { token: TokenRef; baseUnits: string; display: string }
  /** `max` is what the payer authorises; anything it does not buy comes back to `refundTo`. */
  debit: {
    token: TokenRef
    quoted: string
    quotedDisplay: string
    max: string
    maxDisplay: string
    bufferBps: number
  }
  refundTo: string
  quotedAt: number
  deadline: number
  /** Only on the pay path: a quote's salt dies with the quote. */
  commitment?: { commitment: FieldHex; payee: FieldHex; invoice: FieldHex; salt: FieldHex }
  /** How this invoice settles. `bank` needs no claim, no link and no reply from the supplier. */
  route: "wallet" | "bank"
  claim?: ClaimLink
  /** On the bank route: the address to pay, and the transfer it funds. */
  deposit?: DepositInstruction
  /** On the bank route with a funding chain: the burn towards `deposit.toAddress`. */
  funding?: FundingRecord
  /** Set when the account on this invoice is not the one this payee was last paid on. */
  accountChanged?: { from: string[]; to: string }
  txHash?: string
  /** Wallet route: the deposit as it landed. `invoice` says whether the proof decided it. */
  escrowTx?: { invoice: boolean; block?: number; sendMs?: number }
  /** The reply that carries the link back into the invoice thread. Sent when a mailer is wired. */
  reply?: ClaimReplyDraft & { sent: boolean }
}

function scannedFromRow(row: InvoiceRow): ScannedInvoice {
  return {
    gmailMessageId: row.gmailMessageId,
    gmailThreadId: row.gmailThreadId,
    receivedAt: row.receivedAt,
    subject: row.subject,
    fromAddress: row.fromAddress,
    dkim: row.verification,
    extraction: {
      payeeDomain: row.payee.domain,
      amount: row.parsed,
      reference: row.reference,
      dueDate: row.dueDate,
      payout: row.payout,
    },
  }
}

/** What a proof binds if the prover wrote one, else what the classifier read. Never relabelled. */
function payableAmount(row: InvoiceRow): PayableAmount {
  const amount = row.proven
    ? provenAmount(row.proven)
    : row.parsed
    ? parsedAmount(row.parsed)
    : null
  if (!amount || amount.evidence === "none") {
    throw new HttpError(422, "invoice carries no amount to pay")
  }
  return amount
}

/** A lane that is down is a 502: the request was fine, the thing it needed was not. */
async function lane<T>(label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof HttpError) throw err
    console.error(`[pay] ${label} failed:`, err)
    throw new HttpError(502, `${label} failed`)
  }
}

function confirmation(args: {
  intent: PaymentIntent
  quote: SettlementQuote
  row: InvoiceRow
  replyTo: string
  route: "wallet" | "bank"
  bankRefusal: string | null
  evidence: PayableAmount["evidence"]
}): PayResponse {
  const { intent, quote, row } = args
  return {
    intentId: intent.id,
    state: intent.state,
    route: args.route,
    ...(args.bankRefusal ? { bankRefusal: args.bankRefusal } : {}),
    evidence: args.evidence,
    invoiced: quote.invoiced,
    payee: {
      domain: row.payee.domain,
      firstTime: row.payee.timesPaid === 0,
      timesPaid: row.payee.timesPaid,
      replyTo: args.replyTo,
    },
    receives: {
      token: quote.outputToken,
      baseUnits: quote.exactOutput,
      display: fromBaseUnits(quote.exactOutput, quote.outputToken.decimals),
    },
    debit: {
      token: quote.inputToken,
      quoted: quote.quotedInput,
      quotedDisplay: fromBaseUnits(quote.quotedInput, quote.inputToken.decimals),
      max: quote.maxInput,
      maxDisplay: fromBaseUnits(quote.maxInput, quote.inputToken.decimals),
      bufferBps: intent.bufferBps,
    },
    refundTo: quote.refundTo,
    quotedAt: quote.quotedAt,
    deadline: quote.deadline,
  }
}

export function createPayRouter(deps: PayRouterDeps): Router {
  const router = Router()

  router.post(
    "/:tenantId/invoices/:messageId/pay",
    validateRequest(PaySchema),
    requireTenant(deps.gate, (req: Request) =>
      PAY_PREIMAGE(
        pathParam(req, "tenantId"),
        pathParam(req, "messageId"),
        req.body.mode,
        req.body.invoiced.value,
        req.body.invoiced.currency,
        req.body.approvedMaxInput ?? "",
      ),
    ),
    async (req, res) => {
      try {
        const body = req.body as PayBody
        const tenant = tenantOf(req)
        const messageId = pathParam(req, "messageId")

        if (!deps.route) throw new HttpError(503, "no settlement route configured")
        const escrowDeps = deps.escrow
        if (body.mode === "pay" && !escrowDeps) {
          throw new HttpError(503, "no escrow lane configured")
        }

        const row = await deps.store.invoice(tenant.id, messageId)
        if (!row) throw new HttpError(404, "unknown invoice")
        if (row.paymentState === "paid") {
          throw new HttpError(409, "invoice already settled", {
            details: { txReference: row.paidTxReference ?? "" },
          })
        }

        const invoice = alignedInvoice(scannedFromRow(row))
        if (!invoice) {
          // An unaligned pass is evidence about a mail platform, not about this supplier.
          throw new HttpError(422, "sender is not verified as the payee", {
            details: { verification: row.verification.status },
          })
        }

        // Before anything is priced: an address outside the verified domain cannot be paid at all.
        let replyTo: string
        try {
          replyTo = replyToAddress(invoice)
        } catch (err) {
          throw new HttpError(422, err instanceof Error ? err.message : "unusable From address")
        }

        const amount = payableAmount(row)
        if (body.invoiced.value !== amount.value || body.invoiced.currency !== amount.currency) {
          throw new HttpError(409, "approved total is not this invoice's total", {
            details: { value: amount.value, currency: amount.currency },
          })
        }

        // The batch approves the batch. A payee this tenant has never settled with approves itself.
        if (body.mode === "pay" && row.payee.timesPaid === 0 && !body.acknowledgeFirstTimePayee) {
          throw new HttpError(409, "first-time payee needs its own confirmation", {
            details: { payeeDomain: row.payee.domain },
          })
        }

        const settlementToken = deps.tokens.settlement[amount.currency]
        if (!settlementToken) {
          throw new HttpError(422, `no settlement token for ${amount.currency}`)
        }

        const intent = createPaymentIntent({
          invoice: { tenantId: tenant.id, gmailMessageId: messageId },
          commitment: buildCommitment(invoice, amount),
          fundingToken: deps.tokens.funding,
          settlementToken,
          amount: amount.value,
          currency: amount.currency,
          bufferBps: body.bufferBps ?? deps.bufferBps ?? DEFAULT_BUFFER_BPS,
        })

        const price = await lane("route quote", () => deps.route!.quote(intent))
        const quote = buildSettlementQuote({
          intent,
          quotedInput: price.quotedInput,
          refundTo: deps.payer,
          quotedAt: price.quotedAt,
          deadline: price.deadline,
        })
        if (!settlesInvoice(quote, intent)) throw new HttpError(502, "route quoted another invoice")
        if (isExpired(quote, Math.floor(Date.now() / 1000))) {
          throw new HttpError(502, "route quoted a deadline that has passed")
        }

        // The invoice's own remittance block decides the route. It is signed by the same key as
        // the total, so a bank payout asks the supplier for nothing at all.
        const bank =
          deps.payout && row.payout
            ? await bankDestination(deps.payout, tenant.id, row, amount.currency)
            : null
        // Said in the answer, because the wallet route needs a chain the bank route does not.
        const bankRefusal = bank
          ? null
          : !deps.payout
          ? "no payout provider is configured"
          : !row.payout
          ? "the invoice names no account"
          : "the invoice does not print all an account is filed under: a name, a street, a city and a postal code"
        // With a payout provider configured, every payment funds from EVM mainnet through it, so
        // an invoice it cannot pay is refused rather than routed to a wallet.
        if (!bank && deps.payout) {
          throw new HttpError(422, `not payable to a bank account: ${bankRefusal}`)
        }
        const view = confirmation({
          intent,
          quote,
          row,
          replyTo,
          route: bank ? "bank" : "wallet",
          bankRefusal,
          evidence: amount.evidence,
        })
        if (body.mode === "quote") {
          res.json({ ...view, ...(bank?.changed ? { accountChanged: bank.changed } : {}) })
          return
        }

        // The ceiling the payer approved binds the debit, whatever the route has since repriced to.
        if (BigInt(quote.maxInput) > BigInt(body.approvedMaxInput!)) {
          throw new HttpError(409, "price moved past the ceiling you approved", {
            details: { max: quote.maxInput, approved: body.approvedMaxInput! },
          })
        }

        // A supplier being paid to their bank has nothing to prove and nothing to claim: the
        // account came off their own signed invoice, so the money goes straight to the address
        // Bridge attested for it.
        if (bank) {
          if (bank.changed && !body.acknowledgeAccountChange) {
            throw new HttpError(409, "this payee's bank account has changed", {
              details: { from: bank.changed.from.join(","), to: bank.changed.to },
            })
          }
          const deposit = await preparePayout({
            intentId: intent.id,
            details: bank.details,
            amount: amount.value,
            currency: amount.currency,
            reference: row.reference,
            config: deps.payout!.config,
            bridge: deps.payout!.bridge,
          })
          // Before the address is handed back to be funded: an unrecorded transfer is one whose
          // events cannot be attributed, and the attestation is the point of the whole path.
          await lane("payout record", () =>
            deps.payout!.remember({
              tenantId: tenant.id,
              transferId: deposit.transferId,
              intentId: intent.id,
              destination: destinationOf(bank.details),
              amount: amount.value,
            }),
          )
          console.info(`[pay] ${tenant.id} ${messageId} -> ${deposit.transferId} (bank)`)
          // One funding leg per payment: where the invoice escrow is wired, the page settles the
          // transfer out of it against both proofs, and this service funds nothing on its own.
          const funded = deps.payout!.funding && !deps.escrow?.invoicePay
            ? await fundTowards({
                intent,
                deposit,
                deps: deps.payout!.funding,
                tenantId: tenant.id,
              })
            : null
          // The quote was an estimate; what Bridge answered is what is paid, so the page shows that.
          const funding = deps.tokens.funding
          res.json({
            ...view,
            ...(funded ? { state: funded.intent.state } : {}),
            debit: {
              token: funding,
              quoted: toBaseUnits(deposit.amount, funding.decimals),
              quotedDisplay: deposit.amount,
              max: toBaseUnits(deposit.amount, funding.decimals),
              maxDisplay: deposit.amount,
              bufferBps: 0,
            },
            receives: {
              token: settlementToken,
              baseUnits: toBaseUnits(deposit.invoiced.amount, settlementToken.decimals),
              display: deposit.invoiced.amount,
            },
            ...(deposit.exchangeRate ? { exchangeRate: deposit.exchangeRate } : {}),
            commitment: {
              commitment: intent.commitment.commitment,
              payee: intent.commitment.payee,
              invoice: intent.commitment.invoice,
              salt: intent.commitment.salt,
            },
            deposit,
            ...(funded ? { funding: funded.funding } : {}),
            ...(bank.changed ? { accountChanged: bank.changed } : {}),
          })
          return
        }

        const witness = await invoiceWitnessFor({
          proof: body.invoiceProof,
          row,
          payeeLock: intent.commitment.payee,
          deps: escrowDeps!,
        })
        const escrow = await escrowFor({
          intent,
          invoice,
          quote,
          payer: deps.payer,
          deps: escrowDeps!,
          witness,
        })

        // The claim page has to answer for this link before it is sent anywhere.
        if (deps.claims) {
          await lane("claim record", () =>
            deps.claims!.put({ link: escrow.link, commitment: escrow.intent.commitment }),
          )
        }

        // Step five: the link goes back the way the invoice came. A send that fails is reported,
        // not thrown — the escrow is funded and the draft is still the payer's to send by hand.
        const draft = buildReplyDraft(escrow.link, row.subject)
        let sent = false
        if (deps.mailer) {
          try {
            await deps.mailer.reply({
              tenantId: tenant.id,
              threadId: row.gmailThreadId,
              draft,
            })
            sent = true
          } catch (err) {
            console.error("[pay] claim link not delivered:", err)
          }
        }

        res.json({
          ...view,
          state: escrow.intent.state,
          reply: { ...draft, sent },
          commitment: {
            commitment: escrow.intent.commitment.commitment,
            payee: escrow.intent.commitment.payee,
            invoice: escrow.intent.commitment.invoice,
            salt: escrow.intent.commitment.salt,
          },
          claim: escrow.link,
          txHash: escrow.txHash,
          escrowTx: {
            invoice: witness !== undefined,
            ...(escrow.block !== undefined ? { block: escrow.block } : {}),
            ...(escrow.sendMs !== undefined ? { sendMs: escrow.sendMs } : {}),
          },
        })
      } catch (err) {
        // A refused payout is the supplier's own details failing a check, not this service failing.
        if (err instanceof PayoutRefused) {
          respondHttpError(res, new HttpError(422, err.message), "pay")
          return
        }
        respondHttpError(res, err, "pay")
      }
    },
  )

  /**
   * Pay one invoice out of an escrow whose address commits to the payment.
   *
   * The transfer already exists — `pay` created it — so this step carries what only a page can make:
   * the invoice's own proof, and the proof of Bridge's signed delivery. Both are rebuilt and held to
   * the transfer before anything is sent, and the escrow checks all of it again in circuit. The
   * answer is the transaction as SENT: an invoice is paid when Bridge pays it, not when this returns.
   */
  router.post(
    "/:tenantId/invoices/:messageId/settle",
    requireTenant(deps.gate, (req) =>
      SETTLE_PREIMAGE(pathParam(req, "tenantId"), pathParam(req, "messageId")),
    ),
    validateRequest(SettleSchema),
    async (req, res) => {
      try {
        const tenant = tenantOf(req)
        const messageId = pathParam(req, "messageId")
        const body = req.body as SettleBody
        // Custody belongs to the payer's wallet: it opens the link the page mints, derives the escrow
        // from the terms itself and sends the transaction. Settling here signs with this service's
        // own account, which is custody, so it stays a sandbox affordance rather than a product path.
        if (!deps.gate.testMode) {
          throw new HttpError(404, "an invoice escrow is settled by the payer's wallet, not here")
        }
        const chain = deps.escrow?.invoicePay
        if (!chain) throw new HttpError(503, "paying an invoice escrow needs an L2 node")
        if (!deps.payout) throw new HttpError(503, "bank payouts are off")

        const { deposit, ibanHash, payeeLock, witness } = await prepareEscrowPayment({
          deps,
          payout: deps.payout,
          chain,
          tenantId: tenant.id,
          messageId,
          body,
          label: "settle",
        })

        const settled = await payInvoiceThroughEscrow({
          intentId: body.intentId,
          deposit,
          payeeDomainHash: payeeLock,
          ibanHash,
          bridgeKeyHash: deps.payout.bridgeKeyHash,
          invoice: witness,
          payout: body.payoutProof,
          chain,
        })

        console.info(`[settle] ${tenant.id} ${messageId} -> ${settled.txHash} (${body.transferId})`)
        res.json({
          intentId: body.intentId,
          transferId: body.transferId,
          escrowAddress: settled.escrowAddress,
          txHash: settled.txHash,
          funded: settled.terms.funded.toString(),
          deposit: {
            toAddress: deposit.toAddress,
            amount: deposit.amount,
            currency: deposit.currency,
          },
          ...(settled.sendMs !== undefined ? { sendMs: settled.sendMs } : {}),
          ...(settled.sponsored !== undefined ? { sponsored: settled.sponsored } : {}),
          ...(settled.feePaid !== undefined ? { feePaid: settled.feePaid } : {}),
        })
      } catch (err) {
        if (err instanceof InvoiceProofRefused) {
          respondHttpError(res, new HttpError(409, `invoice proof refused: ${err.message}`), "settle")
          return
        }
        if (err instanceof InvoicePayRefused) {
          respondHttpError(res, new HttpError(409, err.message), "settle")
          return
        }
        respondHttpError(res, err, "settle")
      }
    },
  )

  /** Refresh Bridge's funding instructions while the client keeps the proofs and builds its escrow. */
  router.post(
    "/:tenantId/invoices/:messageId/handoff-transfer",
    requireTenant(deps.gate, (req) => HANDOFF_PREIMAGE(pathParam(req, "tenantId"), pathParam(req, "messageId"))),
    validateRequest(SettleSchema.pick({ intentId: true, transferId: true })),
    async (req, res) => {
      try {
        if (!deps.payout) throw new HttpError(503, "bank payouts are off")
        const prepared = await prepareInvoiceTransfer({
          deps, payout: deps.payout, tenantId: tenantOf(req).id, messageId: pathParam(req, "messageId"),
          body: req.body, label: "handoff-transfer", requireAwaitingFunds: true,
        })
        if (prepared.expiresAt === null) throw new HttpError(409, "the transfer has no creation time")
        res.json({ deposit: prepared.deposit, expiresAt: prepared.expiresAt })
      } catch (err) {
        respondHttpError(res, err, "handoff-transfer")
      }
    },
  )

  /**
   * Mint what the payer's WALLET needs to pay this invoice escrow itself.
   *
   * Every check `settle` makes is made here, up to the transaction: the transfer is re-read from
   * Bridge, the account is completed from the supplier record, the invoice's own proof is rebuilt,
   * and the page's payout proof is held to the terms before any link exists. What changes is who
   * signs. The terms carry no payer — the wallet supplies its own address and derives the escrow
   * from them — so this service never takes custody and never learns who paid.
   *
   * The answer is a reference and a capability token. The proofs run to hundreds of kilobytes, so
   * the link the wallet opens carries neither; `GET /handoff/:handoffId` serves them back.
   */
  router.post(
    "/:tenantId/invoices/:messageId/handoff",
    requireTenant(deps.gate, (req) =>
      HANDOFF_PREIMAGE(pathParam(req, "tenantId"), pathParam(req, "messageId")),
    ),
    validateRequest(HandoffSchema),
    async (req, res) => {
      try {
        const tenant = tenantOf(req)
        const messageId = pathParam(req, "messageId")
        const body = req.body as HandoffBody
        const store = deps.handoffs
        if (!store) throw new HttpError(503, "no handoff store configured")
        // For the token, the deductions and the L2 clock the terms are built from. Nothing here
        // signs with it: the payer's wallet does.
        const chain = deps.escrow?.invoicePay
        if (!chain) throw new HttpError(503, "an invoice escrow's terms need an L2 node")
        if (!deps.payout) throw new HttpError(503, "bank payouts are off")

        const prepared = await prepareEscrowPayment({
          deps,
          payout: deps.payout,
          chain,
          tenantId: tenant.id,
          messageId,
          body,
          label: "handoff",
        })
        const { deposit } = prepared

        const deductions = await lane("L2 deductions", () => chain.withdrawalDeductions())
        const terms: Omit<InvoiceTermsInput, "payer"> = {
          token: chain.token.address,
          payeeDomainHash: prepared.payeeLock,
          ibanHash: prepared.ibanHash,
          invoiceMinor: minorUnits(deposit.invoiced.amount),
          currency: packCurrency(deposit.invoiced.currency),
          intentId: body.intentId,
          funded: fundedAmount({ deposit, deductions }),
          swapFactory: chain.swapFactory,
          relayerTip: INVOICE_SWAP_RELAYER_TIP,
          dkimKeyHash: prepared.witness.dkimKeyHash,
          bridgeKeyHash: deps.payout.bridgeKeyHash,
        }
        // A proof for another account, figure or currency is refused before a link exists at all.
        assertPayoutMatches({ payout: body.payoutProof, terms, deposit })

        const record = store.mint({
          tenantId: tenant.id,
          intentId: body.intentId,
          transferId: body.transferId,
          messageId,
          terms: handoffTerms(terms),
          invoice: handoffInvoice(prepared.witness),
          payout: body.payoutProof,
          deposit,
          show: {
            payeeDomain: prepared.row.payee.domain,
            account: deposit.payout.account,
            invoiced: { value: deposit.invoiced.amount, currency: deposit.invoiced.currency },
          },
        })

        console.info(
          `[handoff] ${tenant.id} ${messageId} -> ${record.handoffId} (${body.transferId})`,
        )
        res.json({
          handoffId: record.handoffId,
          token: record.token,
          terms: record.terms,
          deposit: record.deposit,
          show: record.show,
          transferId: record.transferId,
          intentId: record.intentId,
        })
      } catch (err) {
        if (err instanceof InvoiceProofRefused) {
          respondHttpError(
            res,
            new HttpError(409, `invoice proof refused: ${err.message}`),
            "handoff",
          )
          return
        }
        if (err instanceof InvoicePayRefused) {
          respondHttpError(res, new HttpError(409, err.message), "handoff")
          return
        }
        respondHttpError(res, err, "handoff")
      }
    },
  )

  /**
   * The deliveries Bridge signed about this intent's transfer, as Bridge sent them, for the page to
   * prove over. Only to the intent that created the transfer; an empty list means none yet.
   */
  router.get(
    "/:tenantId/intents/:intentId/deliveries/:transferId",
    requireTenant(deps.gate, (req) =>
      INTENT_PREIMAGE(pathParam(req, "tenantId"), pathParam(req, "intentId")),
    ),
    async (req, res) => {
      try {
        const tenant = tenantOf(req)
        const read = deps.payout?.deliveries
        if (!read) throw new HttpError(503, "bank payouts are off")
        const found = await read.call(deps.payout, pathParam(req, "transferId"))
        if (
          !found ||
          found.tenantId !== tenant.id ||
          found.intentId !== pathParam(req, "intentId")
        ) {
          throw new HttpError(404, "unknown transfer")
        }
        res.json({ deliveries: found.signed })
      } catch (err) {
        respondHttpError(res, err, "deliveries")
      }
    },
  )

  /**
   * What Bridge says about one transfer now, for a page that has already sent its claim.
   *
   * The state that matters is `underfunded`: the deposit landed short of what the destination needs,
   * so Bridge holds the transfer and names the exact shortfall. It is not a failure and not a
   * refund, and nothing on chain says so — only Bridge does — so this is read live rather than from
   * the attestation trail.
   */
  router.get(
    "/:tenantId/intents/:intentId/transfer/:transferId",
    requireTenant(deps.gate, (req) =>
      INTENT_PREIMAGE(pathParam(req, "tenantId"), pathParam(req, "intentId")),
    ),
    async (req, res) => {
      try {
        const tenant = tenantOf(req)
        if (!deps.payout) throw new HttpError(503, "bank payouts are off")
        const transferId = pathParam(req, "transferId")
        const known = await deps.payout.deliveries?.call(deps.payout, transferId)
        if (!known || known.tenantId !== tenant.id || known.intentId !== pathParam(req, "intentId")) {
          throw new HttpError(404, "unknown transfer")
        }
        const transfer = await deps.payout.bridge.transfer(transferId)
        const short = transfer.additional_funding_instructions
        res.json({
          transferId,
          state: transfer.state,
          /** Still waiting on the money, whether none of it or not enough of it has arrived. */
          awaitingFunds: transfer.state === AWAITING_FUNDS || transfer.state === UNDERFUNDED,
          ...(transfer.state === UNDERFUNDED && short?.amount
            ? {
                shortfall: {
                  amount: short.amount,
                  currency: short.currency ?? deps.payout.config.source.currency,
                  chain: short.payment_rail ?? deps.payout.config.source.chain,
                  ...(short.to_address ? { toAddress: short.to_address } : {}),
                },
              }
            : {}),
        })
      } catch (err) {
        respondHttpError(res, err, "transfer")
      }
    },
  )

  /** One bank-route intent's custody state and its funding leg. What a page polls until `funded`. */
  router.get(
    "/:tenantId/intents/:intentId",
    requireTenant(deps.gate, (req) =>
      INTENT_PREIMAGE(pathParam(req, "tenantId"), pathParam(req, "intentId")),
    ),
    async (req, res) => {
      try {
        const tenant = tenantOf(req)
        const ledger = deps.payout?.funding?.ledger
        if (!ledger) throw new HttpError(503, "no funding chain configured")
        const entry = await ledger.get(tenant.id, pathParam(req, "intentId"))
        if (!entry) throw new HttpError(404, "unknown intent")
        res.json(intentView(entry))
      } catch (err) {
        respondHttpError(res, err, "intent")
      }
    },
  )

  return router
}

export interface IntentView {
  intentId: string
  state: PaymentIntent["state"]
  route: "bank"
  deposit: DepositInstruction
  funding: FundingRecord
}

function intentView(entry: FundedIntent): IntentView {
  return {
    intentId: entry.intent.id,
    state: entry.intent.state,
    route: "bank",
    deposit: entry.deposit,
    funding: entry.funding,
  }
}

/**
 * Burn towards the deposit address and record it, then watch L1 in the background. The burn is
 * answered as `escrowed`; the watch patches the ledger to `funded` when L1 releases, and logs
 * rather than throws, since nobody is waiting on it.
 */
async function fundTowards(args: {
  intent: PaymentIntent
  deposit: DepositInstruction
  deps: FundingDeps
  tenantId: string
}): Promise<FundedIntent> {
  const { deposit, deps } = args
  try {
    assertFundable(deposit, deps.chain)
  } catch (err) {
    if (err instanceof FundingRefused) {
      // The transfer exists at Bridge and waits for funds; nothing moved. Said loudly, with what an
      // operator needs to fund it by hand.
      throw new HttpError(502, `funding refused: ${err.message}`, {
        details: {
          transferId: deposit.transferId,
          toAddress: deposit.toAddress,
          amount: `${deposit.amount} ${deposit.currency} on ${deposit.chain}`,
        },
      })
    }
    throw err
  }

  let funded
  try {
    funded = await fundDeposit({ intent: args.intent, deposit, chain: deps.chain })
  } catch (err) {
    console.error(`[pay] funding ${deposit.transferId} failed:`, err)
    throw new HttpError(502, "funding failed", {
      details: { transferId: deposit.transferId, toAddress: deposit.toAddress },
    })
  }
  const entry: FundedIntent = { intent: funded.intent, deposit, funding: funded.record }
  await lane("funding record", () => deps.ledger.put(entry))
  console.info(
    `[pay] ${args.tenantId} intent ${entry.intent.id} burned ${entry.funding.burned} in ` +
      `${entry.funding.l2TxHash} towards ${deposit.toAddress} (${deposit.amount} ${deposit.currency})`,
  )

  void watchDelivery(deps.chain, entry.funding, deps.watch)
    .then(async (delivered) => {
      await deps.ledger.put({
        ...entry,
        intent: advance(entry.intent, "funded"),
        funding: delivered,
      })
      console.info(
        `[pay] intent ${entry.intent.id} funded: ${deposit.toAddress} holds ${
          delivered.l1!.balance
        }` + (delivered.l1!.txHash ? ` (L1 ${delivered.l1!.txHash})` : ""),
      )
    })
    .catch((err) => console.error(`[pay] intent ${entry.intent.id} L1 delivery not seen:`, err))

  return entry
}

/**
 * Everything both settling paths need before a transaction exists: the invoice row, the transfer as
 * Bridge holds it now, the account it pays, the deposit instruction it names, and the invoice's own
 * proof rebuilt against the L2 clock.
 *
 * Bridge fixes the rate when it creates a transfer and pads the source amount about a percent to
 * absorb movement. Past the freshness window that padding is spent, so funding it risks Bridge's
 * `underfunded` path, which costs a second transfer to clear: the stale one is refused and a
 * replacement created instead, and the refusal carries what to fund in its place.
 */
/** Provider-side transfer checks. No node, wallet, proof or signing key is needed here. */
async function prepareInvoiceTransfer(args: {
  deps: PayRouterDeps
  payout: PayoutDeps
  tenantId: string
  messageId: string
  body: Pick<SettleBody, "intentId" | "transferId">
  label: string
  requireAwaitingFunds?: boolean
}) {
  const { body, deps, messageId, payout, tenantId } = args
  const row = await deps.store.invoice(tenantId, messageId)
  if (!row) throw new HttpError(404, "unknown invoice")
  if (!row.payout) throw new HttpError(422, "the invoice names no account")

  // The transfer this settles is the one this tenant's own intent created.
  const known = await payout.deliveries?.call(payout, body.transferId)
  if (!known || known.tenantId !== tenantId || known.intentId !== body.intentId) {
    throw new HttpError(404, "unknown transfer")
  }

  // Read back from Bridge rather than believed from the page: the figures the escrow is held to
  // are the ones Bridge stands behind.
  const transfer = await payout.bridge.transfer(body.transferId)
  if (args.requireAwaitingFunds && transfer.state !== AWAITING_FUNDS) {
    throw new HttpError(409, "this transfer is no longer awaiting its first payment")
  }
  const instructions = transfer.source_deposit_instructions ?? {}
  const paid = transfer.destination
  if (!instructions.to_address || !instructions.amount || !paid?.amount || !paid.currency) {
    throw new HttpError(409, "the transfer does not say what to send or what it pays")
  }
  // The account as the supplier record completes it, which is what the transfer was created
  // against — the invoice prints less than Bridge files an account under.
  const bank = await bankDestination(payout, tenantId, row, paid.currency.toUpperCase())
  if (!bank) throw new HttpError(422, "the invoice does not name a payable account")
  const destination = destinationOf(bank.details)

  // Bridge's own stamp decides the age; the trail's first sighting stands in when it stamped none.
  const nowSeconds = Math.floor(Date.now() / 1000)
  const stamped = transferAgeSeconds(transfer, nowSeconds)
  const age = stamped ?? (known.createdAt === undefined ? null : nowSeconds - known.createdAt)
  if (age !== null && age > payout.transferFreshnessSeconds) {
    const replacement = await preparePayout({
      intentId: body.intentId,
      details: bank.details,
      amount: paid.amount,
      currency: paid.currency.toUpperCase(),
      reference: row.reference,
      config: payout.config,
      bridge: payout.bridge,
      replaces: transfer.id,
    })
    await lane("payout record", () =>
      payout.remember({
        tenantId,
        transferId: replacement.transferId,
        intentId: body.intentId,
        destination,
        amount: paid.amount!,
      }),
    )
    console.info(
      `[${args.label}] ${tenantId} ${messageId} transfer ${transfer.id} is ${age}s old; ` +
        `replaced by ${replacement.transferId}`,
    )
    throw new HttpError(409, "the transfer is too old to fund, so a fresh one was created", {
      details: {
        transferId: transfer.id,
        ageSeconds: String(age),
        windowSeconds: String(payout.transferFreshnessSeconds),
        replacedBy: replacement.transferId,
        toAddress: replacement.toAddress,
        amount: replacement.amount,
        currency: replacement.currency,
        chain: replacement.chain,
      },
    })
  }

  const deposit: DepositInstruction = {
    transferId: transfer.id,
    chain: instructions.payment_rail ?? payout.config.source.chain,
    currency: instructions.currency ?? payout.config.source.currency,
    amount: instructions.amount,
    invoiced: { amount: paid.amount, currency: paid.currency },
    toAddress: instructions.to_address,
    payout: {
      externalAccountId: paid.external_account_id ?? "",
      accountName: bank.details.accountName,
      account: accountLabel(bank.details),
      matchLevel: "unverified",
    },
  }


  const createdAt = stamped === null ? known.createdAt : nowSeconds - stamped
  return {
    row, deposit, ibanHash: payoutDestinationHash(destination),
    payeeLock: toFieldHex(payeeLockFor(row.payee.domain)), state: transfer.state,
    expiresAt: createdAt === undefined ? null : (createdAt + payout.transferFreshnessSeconds) * 1000,
  }
}

async function prepareEscrowPayment(args: {
  deps: PayRouterDeps
  payout: PayoutDeps
  chain: InvoicePayChain
  tenantId: string
  messageId: string
  body: SettleBody
  /** Which path is asking, for the line a replacement logs. */
  label: string
}): Promise<{
  row: InvoiceRow
  deposit: DepositInstruction
  ibanHash: FieldHex
  payeeLock: FieldHex
  witness: InvoiceWitness
}> {
  const { body, chain, deps, messageId, payout, tenantId } = args

  const { row, deposit, ibanHash, payeeLock } = await prepareInvoiceTransfer({
    deps, payout, tenantId, messageId, body, label: args.label,
  })
  const now = await lane("L2 clock", () => chain.headTimestamp())
  const witness = await (deps.escrow?.witness ?? buildInvoiceWitness)({
    proof: body.invoiceProof,
    payeeDomain: row.payee.domain,
    payeeLock,
    now,
  })

  return { row, deposit, ibanHash, payeeLock, witness }
}

/**
 * Where a bank payout would go, and whether it is where this payee was last paid.
 *
 * A correctly signed invoice from a compromised supplier mailbox is the shape invoice fraud takes,
 * and the only anomalous thing about it is the account number. So a change is surfaced and needs
 * the payer to acknowledge it; nothing here decides to follow it.
 */
async function bankDestination(
  deps: PayoutDeps,
  tenantId: string,
  row: InvoiceRow,
  currency: string,
) {
  const hints = row.payout
  if (!hints) return null
  const { fallback, knownIbans } = await deps.suppliers.supplier(tenantId, row.payee.domain)
  const details = completePayout(hints, fallback, currency)
  // Not enough on file to open an account: the wallet route still works, so this is not an error.
  if (!details) return null
  // The supplier record keeps IBANs, so only an IBAN can have changed against it.
  const account = accountLabel(details)
  const changed =
    knownIbans.length > 0 && !knownIbans.includes(account)
      ? { from: knownIbans, to: account }
      : null
  return { details, changed }
}

/**
 * The invoice's own proof, rebuilt into the deposit's arguments. A wallet payment is funded only
 * through it, so the escrow holds money only for the invoice the proof is of. No chain, no witness:
 * the escrow answers that itself.
 */
async function invoiceWitnessFor(args: {
  proof: PayBody["invoiceProof"]
  row: InvoiceRow
  payeeLock: FieldHex
  deps: EscrowDeps
}): Promise<InvoiceWitness | undefined> {
  const chain = args.deps.chain
  if (!chain) return undefined
  if (!args.proof) throw new HttpError(422, "paying to a wallet needs the invoice proof")
  const now = await lane("L2 clock", () => chain.headTimestamp())
  try {
    return await (args.deps.witness ?? buildInvoiceWitness)({
      proof: args.proof,
      payeeDomain: args.row.payee.domain,
      payeeLock: args.payeeLock,
      now,
    })
  } catch (err) {
    if (err instanceof InvoiceProofRefused) {
      throw new HttpError(409, `invoice proof refused: ${err.message}`)
    }
    throw err
  }
}

/** What the escrow's own asserts say when a deposit's simulation refuses the invoice. */
const ESCROW_REFUSALS =
  /escrow amount is not the invoiced total|note lock is not the invoice's From domain|dkim key not admitted|is not the admitted one|body hash does not match bh=|invoice already funded|signature expired/

/** Each refusal names what actually happened, because one of them means funds already moved. */
async function escrowFor(args: {
  intent: PaymentIntent
  invoice: Parameters<typeof createEscrow>[0]["invoice"]
  quote: SettlementQuote
  payer: string
  deps: EscrowDeps
  witness?: InvoiceWitness
}) {
  try {
    return await createEscrow({
      intent: args.intent,
      invoice: args.invoice,
      binding: args.deps.binding,
      payer: args.payer,
      claimOrigin: args.deps.claimOrigin,
      walletOrigin: args.deps.walletOrigin,
      window: { seconds: args.deps.windowSeconds },
      quote: args.quote,
      chain: args.deps.chain,
      ...(args.witness ? { invoiceWitness: args.witness } : {}),
    })
  } catch (err) {
    if (err instanceof EscrowBindingUnavailableError) throw new HttpError(503, err.message)
    if (err instanceof EscrowChainUnavailableError) {
      throw new HttpError(503, `paying to a wallet needs an L2 node: ${err.message}`)
    }
    if (err instanceof EscrowMismatchError) throw new HttpError(409, err.message)
    const refusal = err instanceof Error ? err.message.match(ESCROW_REFUSALS)?.[0] : undefined
    if (refusal) throw new HttpError(409, `the escrow refused the invoice: ${refusal}`)
    if (err instanceof EscrowLinkError) {
      console.error("[pay] escrow funded without a claim link:", err)
      throw new HttpError(502, err.message, { details: { escrow: err.result.escrowAddress } })
    }
    console.error("[pay] escrow failed:", err)
    throw new HttpError(502, "escrow failed")
  }
}
