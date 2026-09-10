/**
 * Derive the leaf crates' `Prover.toml` from a real DKIM-signed body, so `nargo execute` has an
 * input that cannot silently rot.
 *
 * The witness is NOT built here. `planLeaves` cuts the body into chunks, `leafWindow` cuts each
 * leaf's window out of it and `leafInputMap` shapes it for the ABI — the orchestrator's own
 * functions, the ones `proveLeaves` feeds to bb.js — and this file only serialises what they
 * return. A field added to `LeafWitness` therefore reaches these files through `leafInputMap` or
 * not at all.
 *
 * The rot this replaces was exactly that. The committed files carried three `*_vk_hash` fields the
 * witness no longer has, a `byte_len` from when a chunk was 4,096 bytes, and no `inflate_bit_in` at
 * all, so every execution died on `Expected argument witness.inflate_bit_in`.
 *
 * Only a leftmost chunk is emitted, for both crates. Chunk 0's chained inputs are `CHAIN_START` and
 * nothing has to have been proved to know them; a later chunk's are the previous leaf's published
 * outputs, which exist only once that leaf has been proved. `proveLeaves` is where a chain of them
 * comes from, and it is a proving run rather than a generator.
 *
 * Run, from `packages/contracts/circuits/invoiceTree`:
 *
 *     pnpm dlx tsx test/vectors/proverToml.ts
 */

import { writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { toToml } from "../../../tooling/toml.ts"
import { planLeaves } from "../../../../../mail-extension/src/prove/tree/plan.ts"
import { SHA256_IV } from "../../../../../mail-extension/src/prove/tree/sha256.ts"
import { CHAIN_START, leafInputMap } from "../../../../../mail-extension/src/prove/tree/witness.ts"
import { leafWindow } from "../../../../../mail-extension/src/prove/tree/window.ts"
import {
  attachedMessage,
  printedAndAttachedMessage,
  type DemoMessage,
} from "../../../../../mail-extension/test/e2e/message.ts"
import { canonicaliseBody, signatures, split, verifyMessage } from "../../../../../mail-core/src/node.ts"

const HERE = dirname(fileURLToPath(import.meta.url))
const TREE = resolve(HERE, "../..")

/** The bytes the signature covers, taken the way every other reader in this repo takes them. */
async function signedBody(message: DemoMessage): Promise<Uint8Array> {
  const verification = await verifyMessage(message.raw, {
    ...(message.lookupKey ? { lookupKey: message.lookupKey } : {}),
  })
  if (verification.signedBody === null) throw new Error(`${message.name}: no signature verifies`)
  const signature = signatures(split(message.raw)!.headers)[0]!
  return new Uint8Array(canonicaliseBody(verification.signedBody, signature.bodyCanon))
}

/** Chunk 0's witness, which is the one whose chained inputs are known without proving anything. */
function firstChunk(body: Uint8Array) {
  const chunk = planLeaves(body).chunks[0]!
  return {
    chunk,
    map: leafInputMap({
      chunk,
      window: leafWindow(body, chunk),
      shaStateIn: Array.from(SHA256_IV),
      candChainIn: CHAIN_START.candChain,
      refStateIn: CHAIN_START.refState,
      inflateBitIn: CHAIN_START.inflateBit,
    }),
  }
}

async function main(): Promise<void> {
  // The two-chunk body's first chunk is interior, so it is `leaf`'s; the one-chunk body's only
  // chunk is final, so it is `leaf_final`'s. Both are the demo invoice's own signed bytes.
  const cases: [crate: string, message: DemoMessage][] = [
    ["leaf", attachedMessage()],
    ["leaf_final", printedAndAttachedMessage()],
  ]

  for (const [crate, message] of cases) {
    const body = await signedBody(message)
    const { chunk, map } = firstChunk(body)
    const out = join(TREE, crate, "Prover.toml")
    writeFileSync(out, toToml(map as Record<string, unknown>))
    console.log(
      `wrote ${out}\n  ${message.name}: ${body.length} signed bytes, chunk ${chunk.index} ` +
        `[${chunk.start}, ${chunk.start + chunk.len}) kind ${chunk.kind}`,
    )
  }
}

await main()
