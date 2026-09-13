/** Synthetic signed payout evidence for the LOCAL invoice escrow test. No Bridge request is made. */
import { createHash, createPublicKey, createSign, generateKeyPairSync } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { join, resolve } from "node:path"
import { INVOICE } from "./invoice.js"

import { readCircuit } from "../../circuitSource.js"
import { payoutCommitment, readBridgeWebhook, webhookDigest, webhookPreimage } from "../../src/pay/bridgeWebhook.js"
import { fieldToHex } from "../../src/pay/fields.js"
import { provePayout, readPublicInputs, type PayoutArtifact, type PayoutProof } from "../../src/pay/payoutProof.js"

export interface LocalPayoutFixture {
  artifactHash: string
  intentId: string
  depositAddress: string
  proof: PayoutProof
}

const CIRCUITS = fileURLToPath(new URL("../../../contracts/circuits/", import.meta.url))
const SOURCE_AMOUNT = "1.0"
export const LOCAL_PAYOUT_SOURCE = 1_000_000_000_000_000_000n

export async function localPayoutFixture(args: {
  directory: string
  name: string
  iban: string
  minor: bigint
  currency: string
}): Promise<LocalPayoutFixture> {
  const found = readCircuit(CIRCUITS, "payout")
  if (!found) throw new Error("The committed payoutAttest circuit is missing")
  const artifact = JSON.parse(found.json.toString("utf8")) as PayoutArtifact
  const artifactHash = createHash("sha256").update(artifact.bytecode).digest("hex")
  const intentId = `invoice-local-${args.name}`
  const destination = { iban: args.iban }
  const amount = `${args.minor / 100n}.${(args.minor % 100n).toString().padStart(2, "0")}`
  const identity = createHash("sha256").update(JSON.stringify({ artifactHash, intentId, iban: args.iban, amount, currency: args.currency })).digest("hex")
  const path = join(args.directory, `payout-${identity}.json`)
  try {
    const cached = JSON.parse(await readFile(path, "utf8")) as LocalPayoutFixture
    if (cached.artifactHash === artifactHash)
      return { ...cached, proof: { ...cached.proof, ...readPublicInputs(cached.proof.publicInputs) } }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }

  // An inert lab address: the test inspects the L2 withdrawal and never finalizes it on L1.
  const depositAddress = "0x1111111111111111111111111111111111111111"
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048, publicExponent: 0x10001 })
  const publicKeyPem = createPublicKey(keys.privateKey).export({ type: "spki", format: "pem" }).toString()
  const rawBody = JSON.stringify({
    event_id: `event-${args.name}`, event_category: "transfer", event_type: "transfer.created",
    event_object: {
      id: `transfer-${args.name}`, state: "awaiting_funds", amount: SOURCE_AMOUNT,
      client_reference_id: fieldToHex(payoutCommitment(intentId, destination)),
      source: { currency: "usdc", payment_rail: "ethereum", amount: SOURCE_AMOUNT },
      source_deposit_instructions: { currency: "usdc", payment_rail: "ethereum", amount: SOURCE_AMOUNT, to_address: depositAddress },
      destination: { external_account_id: "local-lab-account", currency: args.currency.toLowerCase(), payment_rail: "sepa", amount },
    },
  })
  const stamp = String(Date.now())
  const digest = await webhookDigest(webhookPreimage(stamp, rawBody))
  const signature = createSign("RSA-SHA256").update(digest).sign(keys.privateKey).toString("base64")
  const witness = await readBridgeWebhook({
    webhook: { rawBody, signature: `t=${stamp},v0=${signature}` },
    publicKeyPem, intentId, destination,
  })
  const proof = await provePayout(artifact, witness, {
    threads: Number(process.env.PROVE_THREADS ?? 16),
    onStage: (stage) => console.log(`[invoice-local] synthetic payout ${stage}`),
  })
  const result = { artifactHash, intentId, depositAddress, proof }
  await mkdir(args.directory, { recursive: true })
  await writeFile(path, JSON.stringify(result, (_, value) => typeof value === "bigint" ? value.toString() : value), { mode: 0o600 })
  return result
}

/** Node-only generator boundary consumed by the SDK's local sandbox test. */
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [directory, name, output] = process.argv.slice(2)
  if (!directory || !/^pdf-[12]$/.test(name ?? "") || !output)
    throw new Error("Usage: localPayout.ts <private-directory> pdf-1|pdf-2 <output-json>")
  const result = await localPayoutFixture({
    directory, name, iban: INVOICE.iban, minor: INVOICE.totalMinor, currency: INVOICE.currency,
  })
  await writeFile(output, JSON.stringify({
    ...result,
    expected: { minor: INVOICE.totalMinor.toString(), currency: INVOICE.currency, iban: INVOICE.iban },
  }, (_, value) => typeof value === "bigint" ? value.toString() : value), { mode: 0o600 })
}
