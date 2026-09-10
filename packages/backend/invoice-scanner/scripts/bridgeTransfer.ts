/**
 * Create one Bridge transfer against an external account that already exists, through the service's
 * own client and commitment.
 *
 * `preparePayout` is the path a payment takes, and it files the external account itself from an
 * invoice's remittance block. This is for the case where the account was filed elsewhere - by hand,
 * or in the dashboard - and only the transfer is wanted. It creates a real transfer on whichever
 * environment the key belongs to.
 *
 * Nothing moves: the transfer lands in `awaiting_funds` and settles only once its deposit address
 * is funded.
 *
 *   pnpm dlx tsx scripts/bridgeTransfer.ts \
 *     --account <external account id> --amount 2231.46 --rail faster_payments \
 *     --intent <intent id> --uk 12345678/20-00-00
 */

import { readFileSync } from "node:fs"

import { HttpBridgeApi } from "../src/pay/bridgeApi.js"
import { payoutCommitment, type PayoutDestination } from "../src/pay/payoutAttestation.js"

const LIVE_BASE_URL = "https://api.bridge.xyz/v0"
const SANDBOX_BASE_URL = "https://api.sandbox.bridge.xyz/v0"

/** Bridge's name for the remittance line, per rail. Faster Payments carries none. */
const REFERENCE_FIELD: Record<string, string | null> = {
  sepa: "sepa_reference",
  ach: "ach_reference",
  wire: "wire_message",
  faster_payments: null,
}

const CURRENCY: Record<string, string> = {
  sepa: "eur",
  faster_payments: "gbp",
  ach: "usd",
  wire: "usd",
}

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`)
  return at === -1 ? undefined : process.argv[at + 1]
}

function required(name: string): string {
  const value = arg(name)
  if (!value) throw new Error(`--${name} is required`)
  return value
}

/** `--iban GB33…` or `--uk 12345678/20-00-00`, which is what the commitment binds. */
function destinationFrom(): PayoutDestination {
  const iban = arg("iban")
  if (iban) return { iban }
  const uk = required("uk")
  const [accountNumber, sortCode] = uk.split("/")
  if (!accountNumber || !sortCode) throw new Error("--uk is <account number>/<sort code>")
  return { ukAccount: { accountNumber, sortCode } }
}

const env = (key: string): string => {
  const found = /^(.+)$/m
    .exec(
      readFileSync(new URL("../../.env.local", import.meta.url), "utf8")
        .split("\n")
        .find((line) => line.startsWith(`${key}=`)) ?? "",
    )?.[1]
    ?.slice(key.length + 1)
  if (!found) throw new Error(`${key} is not in packages/backend/.env.local`)
  return found.trim()
}

const rail = required("rail")
if (!(rail in REFERENCE_FIELD)) throw new Error(`unknown rail ${rail}`)

const sandbox = process.argv.includes("--sandbox")
const bridge = new HttpBridgeApi({
  apiKey: env(sandbox ? "BRIDGE_SANDBOX_API_KEY" : "BRIDGE_API_KEY"),
  customerId: required("customer"),
  baseUrl: sandbox ? SANDBOX_BASE_URL : LIVE_BASE_URL,
})

const intentId = required("intent")
const destination = destinationFrom()
const commitment = payoutCommitment(intentId, destination)
const referenceField = REFERENCE_FIELD[rail]
const reference = arg("reference")

console.log(`${sandbox ? "sandbox" : "LIVE"} ${rail} ${CURRENCY[rail]} ${required("amount")}`)
console.log(`intent      ${intentId}`)
console.log(`commitment  ${commitment}`)

const created = await bridge.createTransfer(
  {
    on_behalf_of: required("customer"),
    amount: required("amount"),
    client_reference_id: commitment,
    source: { payment_rail: arg("chain") ?? "ethereum", currency: arg("stablecoin") ?? "usdc" },
    features: { allow_any_from_address: true },
    destination: {
      payment_rail: rail,
      currency: CURRENCY[rail]!,
      external_account_id: required("account"),
      ...(reference && referenceField ? { [referenceField]: reference } : {}),
    },
  } as never,
  `transfer ${intentId} ${required("account")} ${required("amount")}`,
)

const confirmed = await bridge.transfer(created.id)
console.log(`transfer    ${confirmed.id} ${confirmed.state}`)
console.log(`deposit     ${confirmed.source_deposit_instructions?.to_address}`)
console.log(
  `funds       ${confirmed.source_deposit_instructions?.amount} ` +
    `${confirmed.source_deposit_instructions?.currency} on ` +
    `${confirmed.source_deposit_instructions?.payment_rail}`,
)
if (reference && !referenceField) console.log(`note        ${rail} carries no remittance line`)
