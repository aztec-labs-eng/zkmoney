/**
 * The payout half, proved in the pay page, and joined to the invoice half.
 *
 * The leaves say what the SUPPLIER'S OWN DOMAIN signed: an account, a set of figures, a digest that
 * finishes at the signature's `bh=`. This says what a PAYMENT PROVIDER signed: that a deposit
 * address funds a transfer whose reference is our commitment to this intent and that account, and
 * what that transfer delivers. `join` holds the two together on the account, the reference, the
 * amount and the currency.
 *
 * Two sources of a delivery. A build with no provider signs one here, with a key this browser
 * mints, and the proof says nothing about Bridge. A build with a sink polls it for the delivery
 * Bridge made for a transfer the service created, and then the key is Bridge's.
 */

import {
  payoutCommitment,
  payoutDestinationHash,
  pollBridgeWebhook,
  readBridgeWebhook,
  type BridgePayoutWitness,
  type PayoutDestination,
} from "../pay/bridgeWebhook"
import { join, type InvoiceSide, type Join } from "../pay/join"
import { toMinorUnits } from "../pay/money"
import { provePayout, type PayoutProof, type ProvingStage } from "../pay/payoutProof"
import { signStandInDelivery } from "../pay/standInDelivery"
import { bundledPayoutArtifact } from "../prove/artifacts"
import { SRS_POINTS } from "../prove/tree/constants"

export type PayoutStage = ProvingStage | "signing" | "polling" | "reading" | "loading"

export type DeliverySource =
  | { kind: "stand-in" }
  | { kind: "sink"; sinkUrl: string; transferId: string; intentId: string; publicKeyPem: string }

/** Which proof on the invoice side published a figure. */
export type FigureSource = "the leaves" | "the page proof"

export interface PayoutRequest {
  /** The account the invoice printed. The commitment binds it, and the circuit publishes its hash. */
  destination: PayoutDestination
  /** The invoice's own total as read. The stand-in writes it into the body; the payout is held to it. */
  amount: string
  currency: string
  /**
   * `invoice_destination::finalize` over what the leaves read, when they named an account. Null
   * when they named none, and then the printed account is hashed here instead, which is a weaker
   * claim and is labelled as one where it is shown.
   */
  provenIbanHash: bigint | null
  /**
   * The largest figure a proof on the invoice side published, and which proof: the leaves'
   * `max_minor`, or the page proof's where the leaves swept base64. Null when neither read one,
   * and then the total as read stands in, labelled as such.
   */
  provenFigure: { minorUnits: bigint; by: FigureSource } | null
  source: DeliverySource
  threads?: number
}

export interface PayoutOutcome {
  proof: PayoutProof
  join: Join
  /** Who held the signing key. Everything shown about the proof reads differently by this. */
  signedBy: "this browser" | "Bridge"
  intentId: string
  transferId: string
  /** Where the payment is sent, as read out of the signed bytes. */
  depositAddress: string
  /** The invoice side as joined, and which of its values a proof published. */
  invoice: InvoiceSide & { accountProven: boolean; figureProvenBy: FigureSource | null }
  /** Wall time for the half, which the circuit's three timings do not add up to. */
  totalMs: number
}

const randomId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("")

export async function runPayout(
  request: PayoutRequest,
  onStage: (stage: PayoutStage) => Promise<void> | void,
): Promise<PayoutOutcome> {
  const started = Date.now()

  const { witness, transferId } = await deliver(request, onStage)

  await onStage("loading")
  const artifact = await bundledPayoutArtifact()

  const proof = await provePayout(artifact, witness, {
    onStage,
    // The tree's size, so this reuses the CRS the leaves already pulled into this origin.
    srsSize: SRS_POINTS,
    ...(request.threads !== undefined ? { threads: request.threads } : {}),
  })

  const invoice = {
    ibanHash: request.provenIbanHash ?? payoutDestinationHash(request.destination),
    accountProven: request.provenIbanHash !== null,
    commitment: payoutCommitment(witness.intentId, request.destination),
    minorUnits: request.provenFigure?.minorUnits ?? toMinorUnits(request.amount, request.currency),
    figureProvenBy: request.provenFigure?.by ?? null,
    currency: request.currency.toUpperCase(),
  }

  return {
    proof,
    join: join(invoice, proof),
    signedBy: request.source.kind === "sink" ? "Bridge" : "this browser",
    intentId: witness.intentId,
    transferId,
    depositAddress: witness.publicInputs.depositAddress,
    invoice,
    totalMs: Date.now() - started,
  }
}

/** A witness the circuit will take, from whichever source the build has. */
async function deliver(
  request: PayoutRequest,
  onStage: (stage: PayoutStage) => Promise<void> | void,
): Promise<{ witness: BridgePayoutWitness; transferId: string }> {
  if (request.source.kind === "sink") {
    await onStage("polling")
    const witness = await pollBridgeWebhook({
      sinkUrl: request.source.sinkUrl,
      transferId: request.source.transferId,
      publicKeyPem: request.source.publicKeyPem,
      intentId: request.source.intentId,
      destination: request.destination,
    })
    return { witness, transferId: request.source.transferId }
  }

  await onStage("signing")
  const intentId = `standin-${randomId()}`
  const delivery = await signStandInDelivery({
    intentId,
    destination: request.destination,
    amount: request.amount,
    currency: request.currency,
  })

  // The same reader the circuit mirrors, run before proving: a body this refuses is a body the
  // circuit refuses, and finding that out here costs a second rather than a minute.
  await onStage("reading")
  const witness = await readBridgeWebhook({
    webhook: { rawBody: delivery.rawBody, signature: delivery.signature },
    publicKeyPem: delivery.publicKeyPem,
    intentId,
    destination: request.destination,
  })
  return { witness, transferId: delivery.transferId }
}
