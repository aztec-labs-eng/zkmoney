/**
 * Paying one invoice out of an escrow this wallet derives for itself.
 *
 * The link says what the payment is; it does not say where the money goes, and nothing in it is
 * taken on trust. The wallet fetches the two proofs the service is holding, recomputes the escrow's
 * terms with its OWN account as the payer, holds the payout proof to those terms, and only then
 * funds and claims in one sponsored transaction. The address it funds is `InvoiceTerms::hash`, so a
 * link that described a different payment derives a different address and reaches no money.
 *
 * What the escrow verifies in circuit is the invoice half: the leaves' total, currency, account and
 * signing key against the same terms. That runs in this wallet's own simulation, before a
 * transaction exists, so a proof of another invoice costs nothing and is refused locally.
 */

import { Fr } from "@aztec/aztec.js/fields"
import { parseAbi } from "viem"
import {
  checkInvoiceHandoff,
  completeInvoiceHandoff,
  createNode,
  decodeInvoicePayment,
  invoiceSwapLeg,
  isClientInvoiceHandoff,
  invoiceTermsFor,
  nextOperationId,
  PaylinkService,
  type InvoiceClaimWitness,
  type InvoiceHandoffLink,
  type InvoicePaymentLink,
  type PayoutProofArgs,
} from "@obsidion/sdk"
import { INVOICE_SWAP_RELAYER_TIP, WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import type { Address } from "viem"
import { invoiceNetworkTimestamp } from "@obsidion/front-core"
import { extensionHandoff } from "./extensionHandoff"

import { getConfig, type WebWalletConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { claimSponsorContext, noteSubscribed } from "../onboarding/claimSponsorship"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { swapRecoveryAddress } from "../withdraw/withdrawGateway"
import { runUserFlow } from "../provingGate"
import type { SponsoredPaylinkDeps } from "../paylink/sponsoredPaylink"

export type InvoicePayStage =
  | "reading"
  | "checking"
  | "unlocking"
  | "building"
  | "proving"
  | "submitting"

/** The capability over one handoff. Never in a path, a query or a body. */
const HANDOFF_TOKEN_HEADER = "x-obsidion-handoff-token"

/** What the two portal reads take off a withdrawal before it reaches the deposit address. */
const PORTAL_CUT_ABI = parseAbi([
  "function FPC_FUNDING_CUT() view returns (uint256)",
  "function $frozen() view returns (bool)",
])

/** The proofs and the arguments the escrow takes, as the service serves them back. */
export interface ServedHandoff {
  fragment?: string
  invoice: {
    format?: "pdf-bound-v1" | "pdf-bound-v2" | "pdf-bound-v3"
    now: string | number
    leafCount: number
    pageRootCount?: number
    dkim: string[]
    candidates: string[]
    capsules: { slot: number; fields: string[] }[]
  }
  payout: { publicInputs: string[]; proofFields: string[]; vk: { fields: string[]; hash?: string } }
  sent?: { txHash: string; escrowAddress: string } | null
}

export class InvoiceLinkRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = "InvoiceLinkRefused"
  }
}

/**
 * An escrow's claim is authorized against one chain id and rollup version, so a link minted
 * elsewhere is not payable here and must not be signed on the wrong chain.
 */
export function assertSameNetwork(link: InvoicePaymentLink, config: WebWalletConfig): void {
  if (link.network.name !== config.network) {
    throw new InvoiceLinkRefused(
      `This link is for ${link.network.name} and this wallet is on ${config.network}. ` +
        "The escrow is bound to one chain, so it cannot be paid from here.",
    )
  }
}

/** The proofs, read over the link's own capability. The service never learns who opened it. */
export async function readHandoff(link: InvoicePaymentLink): Promise<ServedHandoff> {
  if (isClientInvoiceHandoff(link)) {
    const served = await extensionHandoff<ServedHandoff>(link.proofs, "INVOICE_HANDOFF_READ")
    if (
      !served.fragment ||
      JSON.stringify(decodeInvoicePayment(served.fragment)) !== JSON.stringify(link)
    ) {
      throw new InvoiceLinkRefused(
        "This link differs from the payment prepared in your invoice extension.",
      )
    }
    return served
  }
  const url = `${link.proofs.origin}/handoff/${encodeURIComponent(link.proofs.id)}`
  const response = await fetch(url, { headers: { [HANDOFF_TOKEN_HEADER]: link.proofs.token } })
  if (!response.ok) {
    throw new InvoiceLinkRefused(
      response.status === 404
        ? "This payment link has expired or was already used."
        : `The invoice service answered ${response.status}.`,
    )
  }
  return (await response.json()) as ServedHandoff
}

/** Resolve the client-held payment before asking for a passkey. */
export async function resolveHandoff(
  link: InvoicePaymentLink,
  served: ServedHandoff,
): Promise<InvoiceHandoffLink> {
  assertSupportedInvoice(served)
  if (!isClientInvoiceHandoff(link)) return link
  assertFundingWindow(link)
  const config = getConfig()
  assertSameNetwork(link, config)
  await selectedNetworkTimestamp(link, config)
  const tuple = await getOxideTuple(config)
  return completeInvoiceHandoff({
    link,
    token: requireTupleField(tuple, "l2Token"),
    swapFactory: requireTupleField(tuple, "swapEscrowFactory"),
    relayerTip: INVOICE_SWAP_RELAYER_TIP,
    publicInputs: served.payout.publicInputs,
    deductions: await withdrawalDeductions(config),
  })
}

/** Only the complete file-bound PDF format is passed to the current escrow. */
function assertSupportedInvoice(served: ServedHandoff): void {
  const invoice = served.invoice
  if (!invoice) return
  const pdf = invoice.pageRootCount !== undefined
  if (
    (pdf && invoice.format !== "pdf-bound-v3") ||
    (invoice.format !== undefined && invoice.format !== "pdf-bound-v3")
  ) {
    throw new InvoiceLinkRefused(
      "This PDF proof lacks the current full-file binding. Prove the invoice again with the updated extension.",
    )
  }
  if (
    invoice.format === "pdf-bound-v3" &&
    (!Number.isInteger(invoice.pageRootCount) ||
      invoice.pageRootCount! < 1 ||
      invoice.pageRootCount! > 4)
  )
    throw new InvoiceLinkRefused("This PDF proof must contain one to four complete pages.")
}

function assertFundingWindow(link: InvoicePaymentLink): void {
  if (isClientInvoiceHandoff(link) && Date.now() >= link.expiresAt) {
    throw new InvoiceLinkRefused(
      "This transfer's funding window has expired. Create a fresh transfer from the invoice page.",
    )
  }
}

async function selectedNetworkTimestamp(
  link: InvoicePaymentLink,
  config: WebWalletConfig,
): Promise<number> {
  const selectedUrl = new URL(link.network.nodeUrl)
  if (!["http:", "https:"].includes(selectedUrl.protocol))
    throw new InvoiceLinkRefused("Invalid invoice RPC URL")
  const active = createNode(config.nodeUrl, config.nodeApiKey)
  // Never forward the wallet gateway credential to an endpoint supplied in a link.
  const selected =
    selectedUrl.href === new URL(config.nodeUrl).href ? active : createNode(selectedUrl.href)
  return invoiceNetworkTimestamp(selected, active)
}

/** Read at pay time, so a rolled portal cannot leave the funded figure stale. */
export async function withdrawalDeductions(
  config: WebWalletConfig,
): Promise<{ tip: bigint; cut: bigint }> {
  const tuple = await getOxideTuple(config)
  const portal = requireTupleField(tuple, "portal") as `0x${string}`
  const l1 = l1PublicClient(config)
  const [cut, frozen] = await Promise.all([
    l1.readContract({ address: portal, abi: PORTAL_CUT_ABI, functionName: "FPC_FUNDING_CUT" }),
    l1.readContract({ address: portal, abi: PORTAL_CUT_ABI, functionName: "$frozen" }),
  ])
  return { tip: WITHDRAW_PROCESSOR_TIP, cut: frozen ? 0n : cut }
}

/**
 * Hold the link to the proofs before anything is offered to press, and answer with the address the
 * claim will pay. Runs on open, so a link that does not describe the payment it carries is refused
 * before a passkey is ever asked for.
 */
export async function checkHandoffLocally(
  link: InvoiceHandoffLink,
  served: ServedHandoff,
): Promise<string> {
  const config = getConfig()
  return checkInvoiceHandoff({
    link,
    swapFactory: requireTupleField(await getOxideTuple(config), "swapEscrowFactory"),
    publicInputs: served.payout.publicInputs,
    deductions: await withdrawalDeductions(config),
  })
}

const witnessOf = (served: ServedHandoff): InvoiceClaimWitness => ({
  ...(served.invoice.format === "pdf-bound-v3" ? { format: served.invoice.format } : {}),
  now: BigInt(served.invoice.now),
  leafCount: served.invoice.leafCount,
  ...(served.invoice.pageRootCount !== undefined
    ? { pageRootCount: served.invoice.pageRootCount }
    : {}),
  dkim: served.invoice.dkim,
  candidates: served.invoice.candidates,
  capsules: served.invoice.capsules,
})

const payoutOf = (served: ServedHandoff): PayoutProofArgs => ({
  publicInputs: served.payout.publicInputs,
  proofFields: served.payout.proofFields,
  vk: { fields: served.payout.vk.fields },
})

/**
 * Fund the escrow and pay the invoice in one sponsored transaction, sponsored exactly as paylink
 * creation is. Answers as soon as the transaction is sent: sent is not paid, and Bridge decides
 * the rest.
 */
export function payInvoiceFromLink(args: {
  deps: SponsoredPaylinkDeps
  link: InvoiceHandoffLink
  served: ServedHandoff
  onStage?: (stage: InvoicePayStage) => void
}): Promise<{ txHash: string; escrowAddress: string }> {
  return runUserFlow(() => payInvoiceFlow(args))
}

async function payInvoiceFlow(args: {
  deps: SponsoredPaylinkDeps
  link: InvoiceHandoffLink
  served: ServedHandoff
  onStage?: (stage: InvoicePayStage) => void
}): Promise<{ txHash: string; escrowAddress: string }> {
  const { deps, link, served, onStage } = args
  const config = getConfig()
  assertSameNetwork(link, config)
  if (served.sent) return served.sent
  assertSupportedInvoice(served)
  assertFundingWindow(link)

  onStage?.("checking")
  // The terms carry THIS wallet as the payer, so the address derived below is one only it funds.
  const terms = invoiceTermsFor(link, deps.account.getAddress())
  const invoice = witnessOf(served)
  if (isClientInvoiceHandoff(link))
    invoice.now = BigInt(await selectedNetworkTimestamp(link, config))
  // Checked again at the moment of signing, not just on open: the portal's cut is read live, and
  // what was true when the page loaded is not what the payer is about to be charged.
  const depositAddress = (await checkHandoffLocally(link, served)) as Address

  onStage?.("unlocking")
  // A locked session would derive random secrets, and the ceremony that unlocks it belongs to the
  // screen, before this runs. Fail before any funds move.
  const masterSecret = await getAuthService().getSecretKey()
  if (!masterSecret) throw new InvoiceLinkRefused("Unlock the wallet before paying this invoice.")

  onStage?.("building")
  const svc = new PaylinkService(
    deps.wallet,
    deps.account,
    deps.tokenService,
    deps.contractService,
    undefined,
    deps.teeSigner,
  )
  const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
  // The withdrawal burns to a swap escrow that pays Bridge's address in USDC; the payer's own
  // recovery key, derived from the session it just checked, takes back what the route cannot deliver.
  const tuple = await getOxideTuple(config)
  const nonce = Fr.random()
  const { swap, swapBroadcast } = await invoiceSwapLeg({
    wallet: deps.wallet,
    terms,
    depositAddress,
    recovery: await swapRecoveryAddress(nonce.toString() as `0x${string}`),
    nonce,
    deductions: await withdrawalDeductions(config),
    addresses: {
      swapEscrowFactory: requireTupleField(tuple, "swapEscrowFactory") as Address,
      dai: requireTupleField(tuple, "token") as Address,
      broadcaster: requireTupleField(tuple, "l2SipaBroadcaster"),
    },
  })

  onStage?.("proving")
  const sent = await svc.payInvoiceEscrowSponsored(
    {
      terms,
      masterSecret: masterSecret as Fr,
      invoice,
      payout: payoutOf(served),
      swap,
      swapBroadcast,
    },
    sponsor,
    { operationId: nextOperationId("paylink-create") },
  )
  if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress, sponsor.railId)
  maybeRefuelFpc({ ...deps, fpc: { address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact } })

  onStage?.("submitting")
  const escrowAddress = sent.escrowAddress.toString()
  await reportSent(link, sent.txHash, escrowAddress)
  return { txHash: sent.txHash, escrowAddress }
}

/**
 * Tell the service the transaction is away, so the page that minted the link stops waiting. It is
 * a courtesy, not a step: the payment is already on chain, so a failure here is swallowed.
 */
async function reportSent(
  link: InvoiceHandoffLink,
  txHash: string,
  escrowAddress: string,
): Promise<void> {
  try {
    if (isClientInvoiceHandoff(link)) {
      await extensionHandoff(link.proofs, "INVOICE_HANDOFF_SENT", { txHash, escrowAddress })
      return
    }
    await fetch(`${link.proofs.origin}/handoff/${encodeURIComponent(link.proofs.id)}/sent`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [HANDOFF_TOKEN_HEADER]: link.proofs.token,
      },
      body: JSON.stringify({ txHash, escrowAddress }),
    })
  } catch (error) {
    console.warn("reporting the invoice payment back to the service failed", error)
  }
}
