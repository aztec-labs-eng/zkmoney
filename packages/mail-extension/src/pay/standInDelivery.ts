/**
 * A provider delivery, signed here rather than by DUE.
 *
 * The payout half of the chain needs a signed `transfer.status_changed` body to prove over, and a
 * build with no provider configured has none. This makes one of the shape DUE really serialises and
 * signs it with a key generated in the page, so the whole chain can be driven end to end.
 *
 * IT IS NOT EVIDENCE ABOUT DUE, and nothing here pretends otherwise: the key is this browser's, so
 * `due_key_hash` is this browser's too, and a registry that admits DUE's key would refuse the proof.
 * What it demonstrates is the mechanism — that the deposit address, the account, the amount and the
 * currency are read out of signed bytes and held against the invoice. Swapping it for a real
 * delivery changes who holds the key and nothing else.
 *
 * The key is fresh per call and never leaves the page. Shipping a private key in an extension would
 * be worse than having no stand-in at all.
 */

import { minorUnits } from "./dueWebhook"

export interface StandInDelivery {
  rawBody: string
  /** Hex, as a DUE webhook header carries it. */
  signature: string
  /** SPKI PEM, the form `dueKeyBytes` reads. */
  publicKeyPem: string
  /** What a deposit would fund. */
  depositAddress: string
}

/** Minor units back to the decimal string DUE writes, at the exponent the circuit reads. */
function decimal(minor: bigint): string {
  return `${minor / 100n}.${(minor % 100n).toString().padStart(2, "0")}`
}

const pem = (der: ArrayBuffer): string => {
  const base64 = btoa(String.fromCharCode(...new Uint8Array(der)))
  return `-----BEGIN PUBLIC KEY-----\n${base64.replace(/(.{64})/g, "$1\n")}\n-----END PUBLIC KEY-----\n`
}

const hex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("")

/**
 * The body DUE signs, field for field in its order.
 *
 * The order is load-bearing, not cosmetic. The circuit reads the deposit address under
 * `"transferInstructions":{"details":{"address":"` and the amount under `"destination":{"amount":"`,
 * so those paths have to open exactly as they do in a real delivery; and it reads the currency as
 * the sole occurrence PAST the destination, which only holds while the source carries its own
 * currency before it. A body assembled in another order would prove nothing about a real one.
 */
function body(args: {
  iban: string
  amountMinor: bigint
  currency: string
  depositAddress: string
  transferId: string
}): string {
  const amount = decimal(args.amountMinor)
  return (
    `{"id":"wh_evt__standin","type":"transfer.status_changed","data":` +
    `{"id":"${args.transferId}","status":"awaiting_funds",` +
    `"source":{"amount":"${amount}","currency":"USDC","rail":"base-sepolia",` +
    `"details":{"address":"0x0000000000000000000000000000000000000000","schema":"evm"}},` +
    `"destination":{"amount":"${amount}","currency":"${args.currency}","rail":"sepa",` +
    `"details":{"IBAN":"${args.iban}","schema":"bank_sepa"}},` +
    `"transferInstructions":{"details":{"address":"${args.depositAddress}","schema":"evm"},` +
    `"kind":"disposable_account"}}}`
  )
}

export async function signStandInDelivery(args: {
  iban: string
  /** The invoice's own total, so the delivery pays what the document says. */
  amount: string
  currency: string
}): Promise<StandInDelivery> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair

  // Disposable per transfer, which is what makes the deposit address a replay bound. Random here for
  // the same reason DUE issues a new one: two invoices must not share one.
  const random = crypto.getRandomValues(new Uint8Array(20))
  const depositAddress = `0x${Array.from(random, (b) => b.toString(16).padStart(2, "0")).join("")}`

  const rawBody = body({
    iban: args.iban,
    amountMinor: minorUnits(args.amount),
    currency: args.currency,
    depositAddress,
    transferId: `tf_standin_${depositAddress.slice(2, 14)}`,
  })

  const signature = await crypto.subtle.sign(
    { name: "Ed25519" },
    pair.privateKey,
    new TextEncoder().encode(rawBody),
  )

  return {
    rawBody,
    signature: hex(signature),
    publicKeyPem: pem(await crypto.subtle.exportKey("spki", pair.publicKey)),
    depositAddress,
  }
}
