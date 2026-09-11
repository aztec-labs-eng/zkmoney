/**
 * A transfer event, signed here rather than by Bridge.
 *
 * The payout half needs a signed delivery to prove over, and a build with no provider has none.
 * This makes one of the shape Bridge delivers for `transfer.created` under a fixed output, with our
 * commitment as its `client_reference_id`, the invoice's figure as the destination's amount and a
 * fresh deposit address, and signs it under the double digest with an RSA-2048 key generated in
 * the page.
 *
 * IT IS NOT EVIDENCE ABOUT BRIDGE. The key is this browser's, so `bridge_key_hash` is this
 * browser's too, and a registry that admits Bridge's key would refuse the proof. What it shows is
 * the mechanism: the address and the reference are read out of signed bytes, and the reference is
 * held against the commitment. A real delivery changes who holds the key and nothing else.
 *
 * The key is fresh per call and never leaves the page.
 */

import {
  payoutCommitment,
  webhookDigest,
  webhookPreimage,
  type PayoutDestination,
} from "./bridgeWebhook"
import { fieldToHex } from "./fields"

export interface StandInDelivery {
  rawBody: string
  /** `t=<ms>,v0=<base64>`, as Bridge's `X-Webhook-Signature` header carries it. */
  signature: string
  /** SPKI PEM. */
  publicKeyPem: string
  depositAddress: string
  transferId: string
}

const pem = (der: ArrayBuffer): string => {
  const base64 = btoa(String.fromCharCode(...new Uint8Array(der)))
  return `-----BEGIN PUBLIC KEY-----\n${base64.replace(
    /(.{64})/g,
    "$1\n",
  )}\n-----END PUBLIC KEY-----\n`
}

const base64 = (bytes: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(bytes)))

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")

const uuid = (): string => crypto.randomUUID()

/** The `transfer.created` event, key for key as the Bridge sandbox delivers it. */
function body(args: {
  transferId: string
  reference: string
  depositAddress: string
  amount: string
  currency: string
  rail: string
  at: string
}): string {
  const source = { currency: "usdc", from_address: null, payment_rail: "base" }
  const receipt = {
    gas_fee: "0.0",
    exchange_fee: "0.0",
    final_amount: args.amount,
    developer_fee: "0.0",
    initial_amount: args.amount,
    subtotal_amount: args.amount,
  }
  return JSON.stringify({
    api_version: "v0",
    event_id: `wh_standin_${args.transferId.slice(0, 8)}`,
    event_developer_id: uuid(),
    event_sequence: 1,
    event_category: "transfer",
    event_type: "transfer.created",
    event_object_id: args.transferId,
    event_object_status: "awaiting_funds",
    event_object: {
      id: args.transferId,
      state: "awaiting_funds",
      amount: args.amount,
      source,
      receipt,
      currency: args.currency,
      features: { allow_any_from_address: true },
      created_at: args.at,
      updated_at: args.at,
      destination: {
        currency: args.currency,
        payment_rail: args.rail,
        external_account_id: uuid(),
        amount: args.amount,
      },
      on_behalf_of: uuid(),
      developer_fee: "0.0",
      client_reference_id: args.reference,
      source_deposit_instructions: {
        amount: args.amount,
        currency: "usdc",
        to_address: args.depositAddress,
        payment_rail: "base",
      },
    },
    event_object_changes: {},
    event_created_at: args.at,
  })
}

export async function signStandInDelivery(args: {
  intentId: string
  destination: PayoutDestination
  /** The invoice's own total, written as the destination's: what the proof reads as paid. */
  amount: string
  currency: string
}): Promise<StandInDelivery> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair

  // Fresh per transfer, as Bridge issues it: the escrow nullifies the hash of it, so two invoices
  // must not share one.
  const depositAddress = `0x${hex(crypto.getRandomValues(new Uint8Array(20)))}`
  const transferId = uuid()
  const rawBody = body({
    transferId,
    reference: fieldToHex(payoutCommitment(args.intentId, args.destination)),
    depositAddress,
    amount: args.amount,
    currency: args.currency.toLowerCase(),
    rail: "iban" in args.destination ? "sepa" : "faster_payments",
    at: new Date().toISOString(),
  })

  const stamp = String(Date.now())
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    pair.privateKey,
    await webhookDigest(webhookPreimage(stamp, rawBody)),
  )

  return {
    rawBody,
    signature: `t=${stamp},v0=${base64(signature)}`,
    publicKeyPem: pem(await crypto.subtle.exportKey("spki", pair.publicKey)),
    depositAddress,
    transferId,
  }
}
