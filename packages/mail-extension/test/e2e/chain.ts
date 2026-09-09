/**
 * The whole chain over one message: signature, invoice, tree, transfer, payout proof, join.
 *
 * The last step is the only claim the product actually makes. The invoice half proves `iban_hash`
 * over the account printed on a document the supplier's own domain signed. The payout half proves
 * `iban_hash` over the account the payment provider signed for, beside the address that funds it.
 * Equal numbers mean paying the deposit address is the same act as paying the printed account, and
 * neither half took anyone's word for the account.
 *
 * Every step says PASS, GAP or SKIP and prints what it read. Nothing is asserted into existence: a
 * number the chain could not prove is printed as computed here and labelled as such, beside the
 * proven one it is supposed to equal.
 */

import { classify, decimal, payoutInBody, reference, verifyMessage } from "@obsidion/mail-core"
import type { Canonicalization } from "@obsidion/mail-core"
import { canonicaliseBody } from "@obsidion/mail-core/node"

import { leafParts, parseMessage } from "../../src/invoice/mime"
import { readPdfText } from "../../src/invoice/pdfText"
import { DueRefused, ibanHash, pollDueWebhook } from "../../src/pay/dueWebhook"
import { CHUNK_BYTES } from "../../src/prove/tree/constants"
import { proveTree } from "../../src/prove/tree/orchestrate"
import type { ProvingPort } from "../../src/prove/tree/port"
import { DueUnavailable, openDueLeg, type DueLeg } from "./due.ts"
import { finalizeDestination, type Destination } from "./join.ts"
import type { DemoMessage } from "./message.ts"
import { provePayout } from "./payout.ts"
import { attemptRoot } from "./root.ts"
import { hex, kib, Run, secs, type Pin } from "./report.ts"

/** What each step is pinned to do today. `ANY` is for a message the harness did not build. */
export interface Pins {
  signature: Pin
  invoice: Pin
  tree: Pin
  transfer: Pin
  payout: Pin
  join: Pin
}

export const PINS: Record<DemoMessage["name"], Pins> = {
  // The target shape. The tree proves over it and reads nothing out of it, because its signed bytes
  // are base64 and no leaf decodes. That is the demo's gap, and it is step 3's.
  attached: {
    signature: "PASS",
    invoice: "PASS",
    tree: "GAP",
    transfer: "PASS",
    payout: "PASS",
    join: "GAP",
  },
  // The shape a leaf can read today. Everything but the root's own proof lands.
  printed: {
    signature: "PASS",
    invoice: "PASS",
    tree: "GAP",
    transfer: "PASS",
    payout: "PASS",
    join: "PASS",
  },
  // A message a human exported. What it does is a measurement, so nothing is pinned.
  supplied: {
    signature: "ANY",
    invoice: "ANY",
    tree: "ANY",
    transfer: "ANY",
    payout: "ANY",
    join: "ANY",
  },
}

export interface ChainOptions {
  /** Proving is a minute a leaf. Off, the run stops after reading the invoice. */
  prove: boolean
  /** Shared across shapes: a backend holds its CRS and its worker pool until it is disposed. */
  port: ProvingPort | null
  /** Seconds. The verifier's clock, which the root checks the DKIM expiry against. */
  now: number
}

export async function runChain(message: DemoMessage, options: ChainOptions): Promise<Run> {
  const run = new Run("invoice -> proof -> payout, end to end", `${message.name}: ${message.shape}`)
  const state: { leg: DueLeg | null } = { leg: null }
  try {
    return await drive(message, options, run, state)
  } finally {
    await state.leg?.close()
  }
}

async function drive(
  message: DemoMessage,
  options: ChainOptions,
  run: Run,
  state: { leg: DueLeg | null },
): Promise<Run> {
  const pins = PINS[message.name]

  // ---- 1: the signature ------------------------------------------------------------------------
  const signature = await run.step("the signature", pins.signature, async () => {
    const verification = await verifyMessage(message.raw, {
      ...(message.lookupKey ? { lookupKey: message.lookupKey } : {}),
    })
    const winner = verification.signatures.find((s) => s.outcome === verification.outcome)
    run.say("message", `${kib(message.raw.length)}, from ${verification.fromAddress ?? "?"}`)
    run.say("signature", `d=${winner?.signingDomain ?? "?"} s=${winner?.selector ?? "?"}`)
    run.say("outcome", `${verification.outcome} (${verification.reason})`)
    run.say("body hash", `${winner?.bodyHash ?? "?"}, repair ${verification.repair ?? "none"}`)
    run.say("alignment", winner?.alignment?.mode ?? "none")

    if (verification.outcome !== "verified-and-aligned" || verification.signedBody === null) {
      throw new Error(
        `the message does not verify: ${verification.outcome}, ${verification.reason}`,
      )
    }

    const mode = (winner?.tags?.canonicalization?.split("/")[1] ?? "simple") as Canonicalization
    const canonical = canonicaliseBody(verification.signedBody, mode)
    run.say("signed body", `${canonical.length} bytes, canonicalised ${mode}`)
    return {
      outcome: "PASS" as const,
      detail: `verified-and-aligned under ${winner?.signingDomain}, ${canonical.length} signed bytes`,
      value: { canonical, signedBody: verification.signedBody },
    }
  })
  if (!signature) return finish(run)

  // ---- 2: the invoice --------------------------------------------------------------------------
  // Read out of the SIGNED bytes and never the delivered ones: a relay may write to a body after
  // signing, and an amount read from what it wrote is an amount nobody signed.
  const invoice = await run.step("the invoice", pins.invoice, async () => {
    const parts = leafParts(parseMessage(signedMessage(message.raw, signature.signedBody)))
    const pdf = parts.find((part) => part.mediaType === "application/pdf")
    let text: string
    if (pdf) {
      const read = await readPdfText(pdf.body)
      run.say("attachment", `${pdf.filename ?? "unnamed"}, ${kib(pdf.body.length)}`)
      run.say(
        "pdf text",
        `${read.pages} page(s), ${read.text.length} chars, ${read.unmapped} unmapped`,
      )
      text = read.text
    } else {
      const body = parts.find((part) => part.mediaType.startsWith("text/"))
      if (!body) throw new Error("the signed body carries neither a PDF part nor a text one")
      run.say("text part", `${body.mediaType}, ${body.body.length} bytes`)
      text = Buffer.from(body.body).toString("latin1")
    }

    const pick = classify(text)
    const payout = payoutInBody(text)
    run.say(
      "total",
      pick ? `${pick.currency} ${decimal(pick.cents)}, margin ${pick.margin}` : "none",
    )
    run.say("reference", reference(text) ?? "none")
    run.say("destination", payout?.iban?.value ?? "none")
    run.say("account name", payout?.accountName ?? "none")

    if (!pick) throw new Error("the invoice carries no payable total")
    if (!payout?.iban) throw new Error("the invoice carries no IBAN")
    return {
      outcome: "PASS" as const,
      detail: `${pick.currency} ${decimal(pick.cents)} to ${payout.iban.value}`,
      value: { cents: pick.cents, currency: pick.currency, iban: payout.iban.value },
    }
  })
  if (!invoice) return finish(run)

  if (!options.prove || !options.port) {
    for (const [title, pin] of [
      ["the tree", pins.tree],
      ["the transfer", pins.transfer],
      ["the payout proof", pins.payout],
      ["the join", pins.join],
    ] as const) {
      run.skipped(title, "proving is off: set E2E_PROVE=1", pin)
    }
    return finish(run)
  }
  const port = options.port

  // ---- 3: the tree -----------------------------------------------------------------------------
  const tree = await run.step("the tree", pins.tree, async () => {
    const body = new Uint8Array(signature.canonical)
    run.say("plan", `${body.length} bytes, ${Math.ceil(body.length / CHUNK_BYTES)} chunk(s)`)
    const report = await proveTree(body, port, {
      onProgress: (p) => run.note(`${p.done}/${p.total} ${p.stage} ${p.label} in ${secs(p.ms)}`),
    })
    for (const step of report.timings) {
      run.note(
        `${step.circuit.padEnd(9)} ${step.label.padEnd(14)} execute ${secs(step.executeMs)}` +
          ` prove ${secs(step.proveMs)} verify ${secs(step.verifyMs)}`,
      )
    }
    const claim = report.top.claim
    run.say(
      "top claim",
      `chunks ${claim.chunkCount}, bytes ${claim.byteLen}, final ${claim.isFinal}`,
    )
    run.say("body digest", `matches SHA-256 over the ${body.length} signed bytes`)
    run.say(
      "figures",
      `${claim.candCount} candidate(s), largest ${decimal(BigInt(claim.maxMinor))}`,
    )
    const destination = finalizeDestination(claim.dest)
    run.say(
      "destination",
      destination.named ? `${destination.via} ${hex(destination.hash)}` : destination.refusal,
    )
    run.say("proving", secs(report.totalMs))

    // The root is what publishes the amount, the currency and the destination hash together. It
    // cannot today, and the refusal names the lane that has to close for it to.
    const root = await attemptRoot(report.top, port, options.now)
    run.say("root", root.proved ? "proved" : `refused: ${root.refusal}`)

    if (claim.candCount === 0) {
      return {
        outcome: "GAP" as const,
        detail:
          "the leaves read no figure and no account: a leaf sweeps the signed bytes as they stand," +
          " and these are base64",
        value: { destination },
      }
    }
    if (root.proved) {
      return {
        outcome: "PASS" as const,
        detail: "the root published the claim",
        value: { destination },
      }
    }
    return {
      outcome: "GAP" as const,
      detail: `the tree carries the amount and the account; the root refuses: ${root.refusal}`,
      value: { destination },
    }
  })

  // ---- 4: the transfer -------------------------------------------------------------------------
  const leg = await run.step("the transfer", pins.transfer, async () => {
    let opened: DueLeg
    try {
      opened = await openDueLeg()
      state.leg = opened
    } catch (error) {
      if (error instanceof DueUnavailable) return skip(error.message)
      throw error
    }
    run.say("mode", opened.mode)
    run.say("provenance", opened.provenance)
    run.say("sink", opened.sinkUrl)
    run.say("transfer", opened.transferId)
    if (opened.says.amount) {
      run.say("it pays", `${opened.says.amount} ${opened.says.currency} to ${opened.says.iban}`)
      run.say("funded by", opened.says.fundingAddress ?? "?")
    }

    try {
      const witness = await pollDueWebhook({
        sinkUrl: opened.sinkUrl,
        transferId: opened.transferId,
        publicKeyPem: opened.publicKeyPem,
        iban: invoice.iban,
        timeoutMs: opened.mode === "live" ? 180_000 : 15_000,
        intervalMs: opened.mode === "live" ? 3_000 : 250,
      })
      run.say("delivery", `${witness.signed.rawBody.length} bytes, Ed25519 verified here`)
      run.say("funding address", witness.publicInputs.depositAddress)
      return {
        outcome: "PASS" as const,
        detail: `${opened.mode}: ${witness.publicInputs.depositAddress} funds ${opened.transferId}`,
        value: { leg: opened, witness },
      }
    } catch (error) {
      // Live, a delivery that has not arrived is the human's step still outstanding. Stand-in, the
      // harness posted the delivery itself, so a refusal is a real one.
      if (opened.mode === "live" && error instanceof DueRefused) return skip(error.message)
      throw error
    }
  })

  if (!leg) {
    run.skipped("the payout proof", "no signed delivery to prove over", pins.payout)
    run.skipped("the join", "no payout proof to join to", pins.join)
    return finish(run)
  }

  // ---- 5: the payout proof ---------------------------------------------------------------------
  const payout = await run.step("the payout proof", pins.payout, async () => {
    const proof = await provePayout(leg.witness, leg.leg.publicKeyPem)
    run.say("circuit", "duePayoutAttest, Ed25519 verified inside the proof")
    run.say("iban_hash", hex(proof.ibanHash))
    run.say("deposit hash", hex(proof.depositAddressHash))
    run.say("due_key_hash", hex(proof.dueKeyHash))
    run.say(
      "timing",
      `execute ${secs(proof.executeMs)} prove ${secs(proof.proveMs)} verify ${secs(
        proof.verifyMs,
      )}`,
    )
    if (proof.ibanHash !== leg.witness.publicInputs.ibanHash) {
      throw new Error("the circuit and the browser reader read different accounts")
    }
    return {
      outcome: "PASS" as const,
      detail: `proved over the bytes DUE signed: iban_hash ${hex(proof.ibanHash)}`,
      value: proof,
    }
  })
  if (!payout) {
    run.skipped("the join", "no payout proof to join to", pins.join)
    return finish(run)
  }

  // ---- 6: the join -----------------------------------------------------------------------------
  await run.step("the join", pins.join, async () => {
    const read = ibanHash(invoice.iban)
    const proven: Destination | undefined = tree?.destination
    run.say("payout, proven", hex(payout.ibanHash))
    run.say("invoice, read", `${hex(read)} (computed here, from the document)`)
    run.say(
      "invoice, proven",
      proven?.named ? hex(proven.hash) : proven?.refusal ?? "no tree was proved",
    )

    if (payout.ibanHash !== read) {
      throw new Error("the transfer pays an account the invoice does not name")
    }
    if (!proven?.named) {
      return {
        outcome: "GAP" as const,
        detail:
          "the transfer pays the account the invoice names, but the invoice side is read and not" +
          " proven: the tree published no destination",
        value: null,
      }
    }
    if (proven.hash !== payout.ibanHash) {
      throw new Error("the tree and the payout proof name different accounts")
    }
    return {
      outcome: "PASS" as const,
      detail: "both proofs publish one iban_hash: the deposit address IS the printed account",
      value: null,
    }
  })

  return finish(run)
}

const skip = (detail: string) => ({ outcome: "SKIP" as const, detail, value: null })

function finish(run: Run): Run {
  run.summary()
  return run
}

/**
 * The message as its signature covers it: the delivered headers, and the body whose hash matched
 * `bh=`. Where a gateway edited the body in transit the two differ, and everything downstream has
 * to read the second.
 */
function signedMessage(raw: Uint8Array, signedBody: string): Uint8Array {
  const text = Buffer.from(raw).toString("latin1")
  const split = /(\r?\n)(\r?\n)/.exec(text)
  const headers = split ? text.slice(0, split.index + split[1].length) : text
  return Uint8Array.from(Buffer.from(`${headers}\r\n${signedBody}`, "latin1"))
}
