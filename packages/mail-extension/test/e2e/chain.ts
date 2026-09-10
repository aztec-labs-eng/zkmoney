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

import { decimal, reference, verifyMessage } from "@obsidion/mail-core"
import type { Canonicalization } from "@obsidion/mail-core"
import { canonicaliseBody } from "@obsidion/mail-core/node"

import { readPdfText } from "../../src/invoice/pdfText"
import { parseTrace, payoutOf, pdfParts, totalOf } from "../../src/invoice/total"
import {
  BridgeRefused,
  payoutCommitment,
  payoutDestinationHash,
  type PayoutDestination,
  pollBridgeWebhook,
} from "../../src/pay/bridgeWebhook"
import { CHUNK_BYTES } from "../../src/prove/tree/constants"
import { foldClaims } from "../../src/prove/tree/claim"
import { locateDecoded, type DecodedWindow } from "../../src/prove/tree/decoded"
import { planLeaves } from "../../src/prove/tree/plan"
import { proveLeaves } from "../../src/prove/tree/orchestrate"
import { fromPublicInputs as inflateClaim } from "../../src/prove/inflate/claim"
import { parseDeflate } from "../../src/prove/inflate/parse"
import { contentStreams, type ContentStream } from "../../src/prove/inflate/span"
import { inflateInputs } from "../../src/prove/inflate/witness"
import { expandObjectStreams, parsePdfObjects } from "../../src/invoice/pdfObjects"
import { scanPage } from "../../src/prove/page/figures"
import { buildFontTable } from "../../src/prove/page/font"
import { pageContentBytes, pdfPages } from "../../src/prove/page/pdf"
import {
  claimFromPublicInputs as pageClaim,
  joinFailure as pageJoinFailure,
  type PageLeafClaim,
  pageLeafInputs,
  planPageLeaves,
} from "../../src/prove/page/witness"
import { CAND_CHAIN_SEED } from "../../src/prove/tree/constants"
import { MAX_PAGE_LEAVES } from "../../src/prove/tree/witness"
import type { ProvingPort } from "../../src/prove/tree/port"
import { BridgeUnavailable, openBridgeLeg, type BridgeLeg } from "./bridge.ts"
import { finalizeDestination, type Destination } from "../../src/pay/destination"
import type { DemoMessage } from "./message.ts"
import { provePayout } from "./payout.ts"
import { hex, kib, Run, secs, type Pin } from "./report.ts"

/** What each step is pinned to do today. `ANY` is for a message the harness did not build. */
export interface Pins {
  signature: Pin
  invoice: Pin
  tree: Pin
  /** The attachment's content stream, proved inflated and held to the base64 leaf's decoded bytes. */
  stream: Pin
  /** The page leaves, proved over the stream's plaintext and chained to the inflate proof's state. */
  pages: Pin
  transfer: Pin
  payout: Pin
  join: Pin
}

export const PINS: Record<DemoMessage["name"], Pins> = {
  // The target shape. The tree proves over it and reads nothing out of it, because its signed bytes
  // are base64 and no leaf decodes. That is the demo's gap, and it is step 3's.
  "attached": {
    signature: "PASS",
    invoice: "PASS",
    tree: "GAP",
    stream: "PASS",
    pages: "PASS",
    transfer: "PASS",
    payout: "PASS",
    join: "GAP",
  },
  // The shape a leaf can read today. Everything but the root's own proof lands.
  "printed": {
    signature: "PASS",
    invoice: "PASS",
    tree: "GAP",
    stream: "SKIP",
    pages: "SKIP",
    transfer: "PASS",
    payout: "PASS",
    join: "PASS",
  },
  // The shape the monolithic circuit can read. Outside the default run, so what it does is a
  // measurement rather than a pin.
  "printed-and-attached": {
    signature: "ANY",
    invoice: "ANY",
    tree: "ANY",
    stream: "ANY",
    pages: "ANY",
    transfer: "ANY",
    payout: "ANY",
    join: "ANY",
  },
  // A message a human exported. What it does is a measurement, so nothing is pinned.
  "supplied": {
    signature: "ANY",
    invoice: "ANY",
    tree: "ANY",
    stream: "ANY",
    pages: "ANY",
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
  // A stand-in sink outlives the step that opened it, and the steps after it can end the run early,
  // so closing it belongs here rather than to any one of them.
  const state: { leg: BridgeLeg | null } = { leg: null }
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
  state: { leg: BridgeLeg | null },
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
  const invoice = await run.step("the invoice", pins.invoice, async () => {
    const headers = headerBlock(message.raw)
    const body = signature.signedBody

    // The extension's own reader, not a lookalike: text parts first, an attached PDF second, and
    // the same two refusals in front of both.
    let printed = body
    for (const pdf of pdfParts(headers, body)) {
      const read = await readPdfText(pdf)
      run.say(
        "attachment",
        `${kib(pdf.length)}, ${read.pages} page(s), ${read.text.length} chars,` +
          ` ${read.unmapped} unmapped`,
      )
      printed = read.text
    }

    const total = await totalOf(headers, body)
    const payout = await payoutOf(headers, body)
    run.say(
      "total",
      total
        ? `${total.currency} ${decimal(total.cents)} off the ${total.source}, margin ${
            total.margin
          }`
        : "none",
    )
    run.say("reference", reference(printed) ?? "none")
    // Whichever the document printed: an IBAN, or a UK account number and sort code.
    const destination: PayoutDestination | null = payout?.iban
      ? { iban: payout.iban.value }
      : payout?.ukAccount
      ? { ukAccount: payout.ukAccount }
      : null
    const printedAccount = destination
      ? "iban" in destination
        ? destination.iban
        : `${destination.ukAccount.accountNumber} at ${destination.ukAccount.sortCode}`
      : null
    run.say("destination", printedAccount ? `${printedAccount} off the ${payout!.source}` : "none")
    run.say("account name", payout?.accountName ?? "none")

    if (!total || !destination) {
      // What the reader saw, since "no total" has a dozen causes and one wording.
      for (const line of await parseTrace(headers, body)) run.note(line)
      throw new Error(
        total ? "the invoice names no account" : "the invoice carries no payable total",
      )
    }
    return {
      outcome: "PASS" as const,
      detail: `${total.currency} ${decimal(total.cents)} to ${printedAccount}`,
      value: { cents: total.cents, currency: total.currency, destination, printedAccount },
    }
  })
  if (!invoice) return finish(run)

  if (!options.prove || !options.port) {
    for (const [title, pin] of [
      ["the tree", pins.tree],
      ["the stream", pins.stream],
      ["the pages", pins.pages],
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
  // The attachment's content streams, and where each sits in a base64 leaf's decoded frame. Named
  // before the leaves prove, because the leaf holding a stream publishes that window.
  const pdf = pdfParts(headerBlock(message.raw), signature.signedBody)[0] ?? null
  let located: { stream: ContentStream; at: DecodedWindow }[] = []
  let readerProblems: string[] = []
  let leafClaims: ReturnType<typeof foldClaims>[] = []
  let streamClaim: ReturnType<typeof inflateClaim> | null = null

  const tree = await run.step("the tree", pins.tree, async () => {
    const body = new Uint8Array(signature.canonical)
    const plan = planLeaves(body)
    run.say(
      "plan",
      `${body.length} bytes, ${plan.chunks.length} chunk(s): ${plan.chunks
        .map((c) => `${c.kind} ${c.len}`)
        .join(", ")}`,
    )
    const decoded = new Map<number, { offset: number; len: number }>()
    if (pdf) {
      const streams = await contentStreams(pdf)
      readerProblems = streams.problems
      located = streams.streams.map((stream) => ({
        stream,
        at: locateDecoded(body, plan, stream.span.offset, stream.span.len),
      }))
      for (const { stream, at } of located) {
        if (!("chunk" in at)) {
          run.say(`stream page ${stream.page}`, at.refusal)
        } else if (decoded.size > 0) {
          // One window per body: `fold` refuses a second, so a second stream is not joined today.
          run.say(
            `stream page ${stream.page}`,
            `in chunk ${at.chunk.index}, not published: the body carries one decoded window`,
          )
        } else {
          decoded.set(at.chunk.index, { offset: at.decodedOffset, len: at.decodedLen })
          run.say(
            `stream page ${stream.page}`,
            `${stream.span.len} bytes at attachment offset ${stream.span.offset}: chunk ${at.chunk.index}, decoded offset ${at.decodedOffset}`,
          )
        }
      }
    }
    const report = await proveLeaves(body, port, {
      onProgress: (p) => run.note(`${p.done}/${p.total} ${p.stage} ${p.label} in ${secs(p.ms)}`),
      decoded,
    })
    leafClaims = report.leaves.map((leaf) => leaf.claim)
    for (const step of report.timings) {
      run.note(
        `${step.circuit.padEnd(9)} ${step.label.padEnd(14)} execute ${secs(step.executeMs)}` +
          ` prove ${secs(step.proveMs)} verify ${secs(step.verifyMs)}`,
      )
    }
    const claim = foldClaims(report.leaves.map((leaf) => leaf.claim))
    run.say("whole body", `chunks ${claim.chunkCount}, bytes ${claim.byteLen}, kind ${claim.kind}`)
    run.say("body digest", `matches SHA-256 over the ${body.length} signed bytes`)
    run.say(
      "figures",
      `${claim.candCount} candidate(s), largest ${decimal(BigInt(claim.maxMinor))}`,
    )
    // `max_minor` is what the escrow's stubbed scorer publishes as the amount, so it is the figure
    // the demo would pay. Whether it is the one the reader offered is the thing to see.
    if (claim.candCount > 0) {
      const largest = BigInt(claim.maxMinor)
      run.say(
        "amount",
        largest === invoice.cents
          ? `${decimal(largest)}, the figure the reader picked`
          : `${decimal(largest)}, NOT the ${decimal(invoice.cents)} the reader picked`,
      )
    }
    const destination = finalizeDestination(claim.dest)
    run.say(
      "destination",
      destination.named ? `${destination.via} ${hex(destination.hash)}` : destination.refusal,
    )
    // The third thing the escrow publishes, and the one no claim carries: a currency is a property
    // of a candidate, and the records ride the chain as a commitment until the escrow opens it.
    run.say("currency", "not on a claim: it rides in the candidate records the escrow replays")
    run.say("proving", secs(report.totalMs))

    // The escrow publishes the amount, the currency and the destination hash together, out of its
    // own private function on the sandbox, proved by PXE. Its witness is built on this side
    // (`invoiceExtras`, `invoiceDepositArgs`, `invoiceCapsules`) and real transactions have run
    // (`circuits/invoiceTree/ECCVM.md`); this harness has no node, so it stops here.
    const escrow = {
      proved: false as const,
      refusal: "this harness has no node; the deposit proves on the sandbox, see ECCVM.md",
    }
    run.say("escrow", `not attempted: ${escrow.refusal}`)

    if (claim.candCount === 0) {
      return {
        outcome: "GAP" as const,
        detail:
          "the leaves read no figure and no account: a leaf sweeps the signed bytes as they stand," +
          " and these are base64",
        value: { destination },
      }
    }
    if (escrow.proved) {
      return {
        outcome: "PASS" as const,
        detail: "the escrow published the claim",
        value: { destination },
      }
    }
    return {
      outcome: "GAP" as const,
      detail: `the leaves carry the amount and the account; ${escrow.refusal}`,
      value: { destination },
    }
  })

  // ---- 3b: the stream --------------------------------------------------------------------------
  // The first seam of the attachment join: the inflate proof publishes `decoded_commit` over the
  // compressed bytes at a window of the attachment, and the base64 leaf holding that window
  // publishes the same value over its own decoded bytes. The escrow holds them equal; this checks
  // the equality here, off the two proofs' public inputs.
  await run.step("the stream", pins.stream, async () => {
    if (!pdf) return skip("no PDF is attached")
    if (readerProblems.length > 0) run.say("reader", readerProblems.join("; "))
    const found = located.find((l) => "chunk" in l.at)
    if (!found || !("chunk" in found.at)) {
      const why = located
        .map((l) => ("refusal" in l.at ? l.at.refusal : ""))
        .filter(Boolean)
        .join("; ")
      return {
        outcome: "GAP" as const,
        detail: why || "the PDF has no Flate content stream to prove",
        value: null,
      }
    }
    const { stream, at } = found
    const leaf = leafClaims[at.chunk.index]!
    const trace = parseDeflate(stream.bytes)
    const started = Date.now()
    const proof = await port.prove("inflate", {
      witness: inflateInputs(trace),
      span: { offset: at.decodedOffset, len: at.decodedLen },
    })
    const verified = await port.verify("inflate", proof)
    const claim = inflateClaim(proof.publicInputs)
    streamClaim = claim
    run.say(
      "stream",
      `page ${stream.page}: ${stream.span.len} compressed bytes, ${trace.output.length} inflated, ${trace.tokens.length} tokens`,
    )
    run.say("proving", secs(Date.now() - started))
    run.say("content commit", hex(BigInt(claim.contentCommit)))

    const same = (a: string, b: string) => BigInt(a) === BigInt(b)
    const seams: [string, string, boolean][] = [
      ["verifies", "the inflate proof verifies", verified],
      [
        "decoded bytes",
        "the leaf's decoded_commit is the proof's compressed_commit",
        same(claim.compressedCommit, leaf.decodedCommit),
      ],
      [
        "window",
        "the proof names the leaf's window",
        claim.compressedOffset === leaf.decodedOffset && claim.compressedLen === leaf.decodedLen,
      ],
      ["closed", "the walk consumed the whole stream", claim.closed],
    ]
    for (const [label, name, ok] of seams) run.say(label, `${ok ? "yes" : "NO"}: ${name}`)
    const open = seams.filter(([, , ok]) => !ok).map(([, name]) => name)
    if (open.length > 0) {
      return { outcome: "GAP" as const, detail: `open: ${open.join(", ")}`, value: { claim } }
    }
    return {
      outcome: "PASS" as const,
      detail:
        "the base64 leaf and the inflate proof publish one commitment over the stream; the page" +
        " leaves and the objects proof are the join still owed",
      value: { claim },
    }
  })

  // ---- 3c: the pages ---------------------------------------------------------------------------
  // The page lane over the same PDF: every leaf of every page proved, chained by
  // `join_attachment`'s rules, and the first page's final content state held to what the inflate
  // proof published, which is the second seam of the attachment join.
  await run.step("the pages", pins.pages, async () => {
    if (!pdf) return skip("no PDF is attached")
    const document = parsePdfObjects(pdf)
    await expandObjectStreams(document)
    const pages = pdfPages(document)
    let chain = CAND_CHAIN_SEED
    let open: string[] = []
    let figures = 0
    let largest = 0n
    let firstPageContent: bigint | null = null
    let leafCount = 0
    let pagesDest: bigint[] = [0n, 0n, 0n, 0n, 0n, 0n]
    const started = Date.now()
    for (const [index, page] of pages.entries()) {
      const content = await pageContentBytes(document, page)
      if (content === null) {
        open.push(`page ${index} has no content stream the reader can inflate`)
        continue
      }
      const table = await buildFontTable(document, page)
      const leaves = planPageLeaves(scanPage(content, table), index, chain)
      run.say(
        `page ${index}`,
        `${content.length} content bytes, ${leaves.length} leaf(s), ${table.fonts.length} font(s)`,
      )
      let prev: PageLeafClaim | null = null
      for (const leaf of leaves) {
        const proof = await port.prove("pageFigures", pageLeafInputs(leaf, table))
        const verified = await port.verify("pageFigures", proof)
        const claim = pageClaim(proof.publicInputs)
        leafCount++
        run.note(
          `page ${index} leaf ${claim.leafIndex}: execute ${secs(proof.executeMs)} prove ${secs(
            proof.proveMs,
          )},` + ` ${claim.candCount} figure(s), ${claim.unmapped} unmapped`,
        )
        if (!verified) open.push(`page ${index} leaf ${claim.leafIndex} does not verify`)
        const failure = pageJoinFailure(prev, claim)
        if (failure) open.push(`page ${index} leaf ${claim.leafIndex}: ${failure}`)
        figures += claim.candCount
        if (claim.maxMinor > largest) largest = claim.maxMinor
        pagesDest = mergePackedDest(pagesDest, claim.dest)
        prev = claim
      }
      if (prev && !prev.last) open.push(`page ${index}'s leaves do not reach its last`)
      if (index === 0 && prev) firstPageContent = prev.contentStateOut
      if (prev) chain = prev.candChainOut
    }
    run.say("proving", `${leafCount} leaf proof(s) in ${secs(Date.now() - started)}`)
    if (leafCount > MAX_PAGE_LEAVES) {
      open.push(`${leafCount} page leaves; the escrow verifies ${MAX_PAGE_LEAVES}`)
    }
    run.say("figures", `${figures} candidate(s), largest ${decimal(largest)}`)
    if (figures > 0) {
      run.say(
        "amount",
        largest === invoice.cents
          ? `${decimal(largest)}, the figure the reader picked`
          : `${decimal(largest)}, NOT the ${decimal(invoice.cents)} the reader picked`,
      )
    }
    // The account the leaves read, reduced the way the escrow reduces it, beside the reader's.
    const pagesDestination = finalizeDestination({
      iban: `0x${pagesDest[0]!.toString(16)}`,
      ibanSplit: pagesDest[1] !== 0n,
      sort: `0x${pagesDest[2]!.toString(16)}`,
      sortSplit: pagesDest[3] !== 0n,
      account: `0x${pagesDest[4]!.toString(16)}`,
      accountSplit: pagesDest[5] !== 0n,
    })
    const readDestination = payoutDestinationHash(invoice.destination)
    run.say(
      "destination",
      pagesDestination.named
        ? `${pagesDestination.via} ${hex(pagesDestination.hash)}${
            pagesDestination.hash === readDestination
              ? ", the account the reader read"
              : `, NOT the reader's ${hex(readDestination)}`
          }`
        : pagesDestination.refusal,
    )
    const streamSeam =
      streamClaim !== null &&
      firstPageContent !== null &&
      BigInt(streamClaim.contentCommit) === firstPageContent
    run.say(
      "stream state",
      streamSeam
        ? "yes: the first page's last leaf leaves the sponge where the inflate proof left it"
        : "NO: the page leaves and the inflate proof disagree about the plaintext",
    )
    if (!streamSeam) open.push("first page did not read the stream")
    if (open.length > 0)
      return { outcome: "GAP" as const, detail: `open: ${open.join("; ")}`, value: null }
    return {
      outcome: "PASS" as const,
      detail:
        `${leafCount} page leaf proof(s) chain, and read ${figures} figure(s) out of the stream the` +
        " inflate proof bound; the objects proof is the join still owed",
      value: { figures, largest },
    }
  })

  // ---- 4: the transfer -------------------------------------------------------------------------
  const destination = invoice.destination
  const leg = await run.step("the transfer", pins.transfer, async () => {
    let opened: BridgeLeg
    try {
      opened = await openBridgeLeg(destination, {
        value: decimal(invoice.cents),
        currency: invoice.currency,
      })
      state.leg = opened
    } catch (error) {
      if (error instanceof BridgeUnavailable) return skip(error.message)
      throw error
    }
    run.say("mode", opened.mode)
    run.say("provenance", opened.provenance)
    run.say("sink", opened.sinkUrl)
    run.say("transfer", opened.transferId)
    run.say("intent", opened.intentId)
    if (opened.says.depositAddress) run.say("it says", `${opened.says.depositAddress} funds it`)

    try {
      const witness = await pollBridgeWebhook({
        sinkUrl: opened.sinkUrl,
        transferId: opened.transferId,
        publicKeyPem: opened.publicKeyPem,
        intentId: opened.intentId,
        destination,
        timeoutMs: opened.mode === "live" ? 180_000 : 15_000,
        intervalMs: opened.mode === "live" ? 3_000 : 250,
      })
      run.say(
        "delivery",
        `${witness.signed.preimage.length} signed bytes, RSA over the double SHA-256 verified here`,
      )
      run.say("deposit address", witness.publicInputs.depositAddress)
      run.say(
        "reference",
        `${hex(witness.publicInputs.commitment)}, opens to this intent and account`,
      )

      // The amount is the one thing on this side that no proof carries: it is a decimal in the
      // body that no uniqueness rule reads, and the circuit does not try. Checking it here is a
      // service check, and a transfer for the wrong figure is the demo not holding.
      const paid = statedAmount(witness.signed.preimage)
      run.say("it pays", `${paid.amount ?? "?"} ${paid.currency ?? "?"}, parsed and not proven`)
      if (
        paid.amount !== decimal(invoice.cents) ||
        paid.currency?.toUpperCase() !== invoice.currency
      ) {
        throw new Error(
          `the transfer pays ${paid.amount} ${paid.currency}, the invoice says` +
            ` ${decimal(invoice.cents)} ${invoice.currency}`,
        )
      }
      return {
        outcome: "PASS" as const,
        detail: `${opened.mode}: ${witness.publicInputs.depositAddress} funds ${opened.transferId}`,
        value: { leg: opened, witness },
      }
    } catch (error) {
      // Live, a delivery that has not arrived is the human's step still outstanding. Stand-in, the
      // harness posted the delivery itself, so a refusal is a real one.
      if (opened.mode === "live" && error instanceof BridgeRefused) return skip(error.message)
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
    const proof = await provePayout(leg.witness)
    run.say("circuit", "payoutAttest, RSA verified inside the proof")
    run.say("iban_hash", hex(proof.ibanHash))
    run.say("deposit hash", hex(proof.depositAddressHash))
    run.say("commitment", hex(proof.commitment))
    run.say("bridge_key_hash", hex(proof.bridgeKeyHash))
    run.say(
      "timing",
      `execute ${secs(proof.executeMs)} prove ${secs(proof.proveMs)} verify ${secs(
        proof.verifyMs,
      )}`,
    )
    const read = leg.witness.publicInputs
    if (
      proof.ibanHash !== read.ibanHash ||
      proof.commitment !== read.commitment ||
      proof.depositAddressHash !== read.depositAddressHash
    ) {
      throw new Error("the circuit and the browser reader read different values")
    }
    return {
      outcome: "PASS" as const,
      detail: `proved over the signed bytes: iban_hash ${hex(proof.ibanHash)}`,
      value: proof,
    }
  })
  if (!payout) {
    run.skipped("the join", "no payout proof to join to", pins.join)
    return finish(run)
  }

  // ---- 6: the join -----------------------------------------------------------------------------
  await run.step("the join", pins.join, async () => {
    const read = payoutDestinationHash(invoice.destination)
    const proven: Destination | undefined = tree?.destination
    run.say("payout, proven", hex(payout.ibanHash))
    run.say("invoice, read", `${hex(read)} (computed here, from the document)`)
    run.say(
      "invoice, proven",
      proven?.named ? hex(proven.hash) : proven?.refusal ?? "no tree was proved",
    )
    const expected = payoutCommitment(leg.leg.intentId, destination)
    run.say(
      "reference",
      payout.commitment === expected ? "opens to this intent and account" : "OPENS TO ANOTHER",
    )
    run.say("amount, currency", "not on the payout proof: it publishes neither")

    if (payout.commitment !== expected) {
      throw new Error("the payout proof carries a reference minted for another intent or account")
    }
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

/**
 * `invoice_destination::merge` over the packed state two leaves publish: a value the left did not
 * name is the right's, and two different values named for one field is a split.
 */
function mergePackedDest(left: bigint[], right: bigint[]): bigint[] {
  const out = [...left]
  for (const at of [0, 2, 4]) {
    const l = left[at]!
    const r = right[at]!
    out[at] = l === 0n ? r : l
    out[at + 1] = left[at + 1]! | right[at + 1]! | (l !== 0n && r !== 0n && l !== r ? 1n : 0n)
  }
  return out
}

function finish(run: Run): Run {
  run.summary()
  return run
}

/**
 * What the delivered event says it pays. Parsed, and never what the escrow matches on: the proof
 * carries the account, the deposit address and the reference, and this is the figure beside them.
 */
function statedAmount(preimage: string): { amount?: string; currency?: string } {
  try {
    const event = JSON.parse(preimage.slice(preimage.indexOf(".") + 1)) as {
      event_object?: { amount?: string; destination?: { currency?: string } }
    }
    return {
      ...(event.event_object?.amount ? { amount: event.event_object.amount } : {}),
      ...(event.event_object?.destination?.currency
        ? { currency: event.event_object.destination.currency }
        : {}),
    }
  } catch {
    return {}
  }
}

/**
 * The delivered header block, which is what the reader takes beside the signed body. The body is
 * never the delivered one: a relay may write to it after signing, and a figure read from what it
 * wrote is a figure nobody signed.
 */
function headerBlock(raw: Uint8Array): string {
  const text = Buffer.from(raw).toString("latin1")
  const split = /\r?\n\r?\n/.exec(text)
  return split ? text.slice(0, split.index) : text
}
