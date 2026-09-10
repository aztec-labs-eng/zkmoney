/**
 * Derive `zkEmail/Prover.toml` from a real DKIM-signed message, so `nargo execute` and `bb prove`
 * have an input that cannot silently rot.
 *
 * The witness is NOT built here. `invoice-prover`'s own `buildWitness` builds it and its own
 * `inputMap` shapes it for the ABI — the two functions the service feeds to noir_js — and this file
 * only serialises what they return. That is the whole point: a field added to `DkimWitness`,
 * `BodyWitness`, `ClassifyWitness` or `InvoiceClaim` reaches this file through those functions or
 * not at all, so the committed Prover.toml is the service's witness written down rather than a
 * second one maintained by hand.
 *
 * The rot this replaces was exactly that. The committed file carried a `[return]` block naming the
 * public outputs, which noirc_abi reads as a supplied input; `InvoiceClaim` gained `iban_hash` and
 * the block stopped matching, so every execution died on `Expected argument return.iban_hash`. A
 * generated file has no `[return]` block at all — a circuit's outputs are its own to compute.
 *
 * Run, from `packages/contracts/circuits/zkEmail`:
 *
 *     pnpm dlx tsx test/vectors/proverToml.ts [<shape>] [--eml <path>] [--out <path>]
 *
 * The shapes are the demo invoice's, from `packages/mail-extension/test/e2e/message.ts`, so the
 * monolith and the recursion tree are pointed at the same signed bytes. The default is
 * `printed-and-attached`, the only one this circuit can read: `part` scopes the scan to a text part
 * cut on the boundary the signed Content-Type declares, so `printed` (which declares none) and
 * `attached` (whose text part is empty) have no witness and the generator says which. `--eml`
 * drives a message exported from a real mailbox instead, whose key is resolved over DNS.
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { toToml } from "../../../tooling/toml.ts"
import { buildWitness, type ProveWitness } from "../../../../../backend/invoice-prover/src/witness/build.js"
import { inputMap } from "../../../../../backend/invoice-prover/src/prover/bb.js"
import {
  attachedMessage,
  printedAndAttachedMessage,
  printedMessage,
  suppliedMessage,
  type DemoMessage,
} from "../../../../../mail-extension/test/e2e/message.ts"

const HERE = dirname(fileURLToPath(import.meta.url))
const CIRCUIT = resolve(HERE, "../..")
const KEYS = resolve(HERE, "../../../../../mail-extension/test/fixtures/corpus/keys.json")

/**
 * Fixed, so the same message twice produces the same Prover.toml. Later than the fixtures' `t=`
 * and, since they carry no `x=`, not a value any freshness check turns on.
 */
const NOW = Math.floor(Date.UTC(2026, 8, 10) / 1000)

/**
 * Answer the reference verifier's DoH lookup out of the corpus key set, and nothing else.
 *
 * `buildWitness` runs `mail-core`'s `verify` unmodified — that verdict is its gate — and `verify`
 * resolves the signer's key over the network. A selector the corpus never published resolves to no
 * key here, which is what "selector not in DNS" is supposed to mean.
 */
function publishCorpusKeys(records: Record<string, string>): void {
  globalThis.fetch = (async (input: string | URL) => {
    const name = new URL(String(input)).searchParams.get("name") ?? ""
    const text = records[name]
    return {
      ok: true,
      json: async () => ({ Status: 0, Answer: text ? [{ type: 16, data: `"${text}"` }] : [] }),
    }
  }) as typeof fetch
}

const publishedKey = (records: Record<string, string>) => async (domain: string, selector: string) =>
  /p=([A-Za-z0-9+/=]+)/.exec(records[`${selector}._domainkey.${domain}`] ?? "")?.[1] ?? null

function pickMessage(argv: string[]): DemoMessage {
  const eml = argv[argv.indexOf("--eml") + 1]
  if (argv.includes("--eml") && eml) return suppliedMessage(resolve(eml))
  if (argv.includes("attached")) return attachedMessage()
  if (argv.includes("printed")) return printedMessage()
  return printedAndAttachedMessage()
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const message = pickMessage(argv)
  const out = argv.includes("--out")
    ? resolve(argv[argv.indexOf("--out") + 1]!)
    : join(CIRCUIT, "Prover.toml")

  const keys = JSON.parse(readFileSync(KEYS, "utf8")) as { records: Record<string, string> }
  // A supplied message's key is published in DNS, not here, so leave the resolver alone for it.
  if (message.lookupKey !== null) publishCorpusKeys(keys.records)
  const resolveKey = message.lookupKey === null ? undefined : publishedKey(keys.records)

  let witness: ProveWitness
  try {
    witness = await buildWitness(message.raw, NOW, resolveKey)
  } catch (error) {
    const detail =
      error && typeof error === "object" && "details" in error
        ? JSON.stringify((error as { details: unknown }).details)
        : ""
    console.error(`${message.name}: no witness — ${(error as Error).message} ${detail}`.trim())
    process.exitCode = 1
    return
  }

  writeFileSync(out, toToml(inputMap(witness) as Record<string, unknown>))

  const summary = {
    shape: message.name,
    note: message.shape,
    now: witness.now,
    deliveredBytes: message.raw.length,
    signedHeaderBytes: witness.dkim.header.length,
    signedBodyBytes: witness.body.tail.length,
    prefixBlocks: witness.body.prefixBlocks,
    candidateOffsets: witness.classify.candidateOffsets,
    weightsHash: `0x${witness.classify.weightsHash.toString(16)}`,
    /** What the circuit is expected to publish for the destination. It scans and hashes its own. */
    destination: witness.destination === null ? null : `0x${witness.destination.toString(16)}`,
  }
  mkdirSync(join(HERE, "out"), { recursive: true })
  writeFileSync(join(HERE, "out", "proverToml.json"), `${JSON.stringify(summary, null, 2)}\n`)

  console.log(`wrote ${out}`)
  for (const [key, value] of Object.entries(summary)) console.log(`  ${key}: ${JSON.stringify(value)}`)
}

await main()
