/**
 * The payout half, proved in the pay page, and joined to the invoice half.
 *
 * The leaves say what the SUPPLIER'S OWN DOMAIN signed: an account, a set of figures, a digest that
 * finishes at the signature's `bh=`. This says what a PAYMENT PROVIDER signed: that a disposable
 * deposit address pays that account, that amount, in that currency. `join` holds the two together,
 * and that comparison is what would make paying a deposit address the same act as paying the
 * invoice.
 *
 * The delivery is SIGNED HERE, NOT BY DUE. No provider is configured in this build, so the page
 * mints a key, signs a body of the shape DUE serialises, and proves over that. `due_key_hash` is
 * therefore this browser's, and a registry that admits DUE's key would refuse the proof. What runs
 * end to end is the mechanism; who holds the key is the only thing a real delivery changes.
 */

import { ibanHash, minorUnits, readDueWebhook } from "../pay/dueWebhook"
import { join, type InvoiceSide, type Join } from "../pay/join"
import { provePayout, type PayoutProof, type ProvingStage } from "../pay/payoutProof"
import { signStandInDelivery } from "../pay/standInDelivery"
import { bundledPayoutArtifact } from "../prove/artifacts"
import { SRS_POINTS } from "../prove/tree/constants"

export type PayoutStage = ProvingStage | "signing" | "reading" | "loading"

export interface PayoutRequest {
  /** The account the invoice printed. The stand-in pays it, and the circuit reads it back. */
  iban: string
  /** The invoice's own total, as a decimal string, and the currency it is in. */
  amount: string
  currency: string
  /**
   * `invoice_destination::finalize` over what the leaves read, when they named an IBAN. Null when
   * they named none, and then the printed account is hashed here instead — which is a weaker claim
   * and is labelled as one where it is shown.
   */
  provenIbanHash: bigint | null
  threads?: number
}

export interface StandInPayout {
  proof: PayoutProof
  join: Join
  /**
   * Where the payment is sent, as the reader took it out of the signed bytes.
   *
   * Not an identifier for this payment. A provider reissues one after a transfer expires, and the
   * escrow nullifies the hash of it, so a reissued address settles once and refuses after that.
   */
  depositAddress: string
  /** The account the invoice side joined on, and whether a proof published it. */
  invoice: InvoiceSide & { accountProven: boolean }
  /** Wall time for the half, which the circuit's three timings do not add up to. */
  totalMs: number
}

export async function runStandInPayout(
  request: PayoutRequest,
  onStage: (stage: PayoutStage) => Promise<void> | void,
): Promise<StandInPayout> {
  const started = Date.now()

  await onStage("signing")
  const delivery = await signStandInDelivery({
    iban: request.iban,
    amount: request.amount,
    currency: request.currency,
  })

  // The same reader the circuit mirrors, run before proving: a body this refuses is a body the
  // circuit refuses, and finding that out here costs a second rather than a minute.
  await onStage("reading")
  const witness = await readDueWebhook({
    webhook: { rawBody: delivery.rawBody, signature: delivery.signature },
    publicKeyPem: delivery.publicKeyPem,
    iban: request.iban,
  })

  await onStage("loading")
  const artifact = await bundledPayoutArtifact()

  const proof = await provePayout(artifact, witness, delivery.publicKeyPem, {
    onStage,
    // The tree's size, so this reuses the CRS the leaves already pulled into this origin.
    srsSize: SRS_POINTS,
    ...(request.threads !== undefined ? { threads: request.threads } : {}),
  })

  const invoice: InvoiceSide & { accountProven: boolean } = {
    ibanHash: request.provenIbanHash ?? ibanHash(request.iban),
    accountProven: request.provenIbanHash !== null,
    // The circuit's own rule rather than the ISO exponent: it publishes two decimals whatever the
    // currency, and a join across two scales compares numbers that were never the same figure.
    amountMinor: minorUnits(request.amount),
    currency: request.currency,
  }

  return {
    proof,
    join: join(invoice, proof),
    depositAddress: witness.publicInputs.depositAddress,
    invoice,
    totalMs: Date.now() - started,
  }
}
