/**
 * The bytes the worker hands the prover, against the hash the signature carries.
 *
 * This is the one fact that makes a tree a proof about a SIGNED invoice rather than about whatever
 * arrived: the leaves finish at a SHA-256, and the pay page holds it against `bh=`. The bytes that
 * hash to `bh=` are the CANONICAL ones, and nothing downstream can tell that they were not — a proof
 * over the delivered body is made, verifies, and is simply about a different string.
 */

import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"

import { decodeBase64, split, verifyMessage } from "@obsidion/mail-core"

import { signedBodyOf } from "../src/background/prove"
import { decodeBody } from "../src/prove/offscreen/protocol"
import { attachedMessage, printedMessage, type DemoMessage } from "./e2e/message.ts"

const digestOf = async (message: DemoMessage) => {
  const verification = await verifyMessage(message.raw, {
    lookupKey: message.lookupKey!,
    allowExpired: true,
  })
  expect(verification.outcome).toBe("verified-and-aligned")
  const signed = signedBodyOf(message.name, verification, split(message.raw)?.headers ?? "")
  const bodyHash = verification.signatures.find((s) => s.outcome === verification.outcome)?.tags
    ?.bodyHash
  return {
    signed,
    digest: createHash("sha256").update(decodeBody(signed.base64)).digest("hex"),
    bh: Buffer.from(decodeBase64(bodyHash!)!).toString("hex"),
  }
}

describe("the body the worker sends to be proved", () => {
  // Relaxed collapses every run of whitespace inside a line, and an invoice is columns of spaces.
  // The delivered body of this one is 348 bytes and the signed one 289.
  it("hashes to bh= for a body signed c=relaxed", async () => {
    const { signed, digest, bh } = await digestOf(printedMessage())
    expect(digest).toBe(bh)
    expect(signed.bodyHash).not.toBeNull()
  })

  it("hashes to bh= for the attached shape too", async () => {
    const { digest, bh } = await digestOf(attachedMessage())
    expect(digest).toBe(bh)
  })
})
