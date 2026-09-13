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
  bridgeTransfer,
  type BridgePayoutWitness,
  type VerifiedBridgeTransfer,
  type PayoutDestination,
} from "../pay/bridgeWebhook"
import { join, type Join } from "../pay/join"
import { toMinorUnits } from "../pay/money"
import { provePayout, type ProvingStage } from "../pay/payoutProof"
import { signStandInDelivery } from "../pay/standInDelivery"
import { bundledPayoutArtifact } from "../prove/artifacts"
import { SRS_POINTS } from "../prove/tree/constants"

export type PayoutStage = ProvingStage | "signing" | "polling" | "reading" | "loading"

export type DeliverySource =
  | { kind: "stand-in" }
  | {
      kind: "sink"
      sinkUrl: string
      transferId: string
      intentId: string
      publicKeyPem: string
      /** Signs each read, where the sink is the invoice service. */
      fetch?: typeof fetch
    }

export interface PayoutRequest {
  /** The account the invoice printed. The commitment binds it, and the circuit publishes its hash. */
  destination: PayoutDestination
  /** The invoice's own total as read. The stand-in writes it into the body. */
  amount: string
  currency: string
  /** `invoice_destination::finalize` over what the leaves read, or null: the printed account stands in. */
  provenIbanHash: bigint | null
  /** The largest figure a proof on the invoice side published, or null: the total as read stands in. */
  provenMinor: bigint | null
  source: DeliverySource
  threads?: number
}

export interface PayoutOutcome {
  join: Join
  /** Who held the signing key. Only Bridge's makes the delivery evidence about Bridge. */
  signedBy: "this browser" | "Bridge"
  transfer?: VerifiedBridgeTransfer
  /** What the escrow verifies: the proof, its public inputs, and the key with its commitment. */
  proof: {
    publicInputs: string[]
    proofFields: string[]
    vk: { fields: string[]; hash: string }
  }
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

  const witness = await deliver(request, onStage)
  const transfer = request.source.kind === "sink" ? bridgeTransfer(witness) : undefined
  if (transfer && request.source.kind === "sink" && transfer.id !== request.source.transferId)
    throw new Error("Bridge's signed delivery is for another transfer")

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
    commitment: payoutCommitment(witness.intentId, request.destination),
    minorUnits: request.provenMinor ?? toMinorUnits(request.amount, request.currency),
    currency: request.currency.toUpperCase(),
  }

  return {
    join: join(invoice, proof),
    signedBy: request.source.kind === "sink" ? "Bridge" : "this browser",
    ...(transfer ? { transfer } : {}),
    proof: { publicInputs: proof.publicInputs, proofFields: proof.proofFields, vk: proof.vk },
    totalMs: Date.now() - started,
  }
}

/** A witness the circuit will take, from whichever source the build has. */
async function deliver(
  request: PayoutRequest,
  onStage: (stage: PayoutStage) => Promise<void> | void,
): Promise<BridgePayoutWitness> {
  if (request.source.kind === "sink") {
    await onStage("polling")
    return pollBridgeWebhook({
      sinkUrl: request.source.sinkUrl,
      transferId: request.source.transferId,
      publicKeyPem: request.source.publicKeyPem,
      intentId: request.source.intentId,
      destination: request.destination,
      ...(request.source.fetch ? { fetch: request.source.fetch } : {}),
    })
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
  return readBridgeWebhook({
    webhook: { rawBody: delivery.rawBody, signature: delivery.signature },
    publicKeyPem: delivery.publicKeyPem,
    intentId,
    destination: request.destination,
  })
}
