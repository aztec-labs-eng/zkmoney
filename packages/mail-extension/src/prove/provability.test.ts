/**
 * One synthetic message per reason. Nothing here is signed: the triage takes the verdict's answers
 * as given and asks only whether the proofs behind them could close.
 */

import { generateKeyPairSync } from "node:crypto"
import { deflateSync } from "node:zlib"
import { describe, expect, it } from "vitest"

import { B64_CHUNK_BYTES, CHUNK_BYTES, MAX_CANDIDATES, MAX_INVOICE_LEAVES } from "./tree/constants"
import { SUPPORTED_RSA_BITS } from "./tree/dkim"
import { MAX_PAGE_ROOTS } from "./tree/witness"
import { PDF_PROOF_SLOTS, triageProvability, type Provability } from "./provability"

const TEXT_HEADERS =
  "From: billing@supplier.example\r\nTo: ap@buyer.example\r\nSubject: Invoice 42\r\n" +
  "Content-Type: text/plain; charset=us-ascii\r\nContent-Transfer-Encoding: 7bit"

const MIXED_HEADERS =
  "From: billing@supplier.example\r\nTo: ap@buyer.example\r\nSubject: Invoice 42\r\n" +
  'MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b"'

const triage = (headers: string, body: string | null, aligned = true): Promise<Provability> =>
  triageProvability({ aligned, headers, signedBody: body, canonicalization: "simple" })

/** The From address printed in the document, which the escrow requires of every invoice. */
const SENDER = "Queries: billing@supplier.example\r\n"

const text = (body: string) => triage(TEXT_HEADERS, body + SENDER)

const spkiOf = (modulusLength: number): Uint8Array =>
  new Uint8Array(
    generateKeyPairSync("rsa", { modulusLength }).publicKey.export({ type: "spki", format: "der" }),
  )

/**
 * A text part and a base64 PDF part, the way a mailer sends an invoice.
 *
 * The cover is padded so the planner's 64-byte cut lands inside the payload: the header's own
 * `base64` word is in the leaf's alphabet, and a cut inside `base64\r\n\r\n` gives the chunk a
 * head skip past `HEAD_SKIP_MAX`, which is the planner's refusal and not the one under test.
 */
function mixed(cover: string, pdf: Uint8Array, named = true): string {
  const lines = Buffer.from(pdf)
    .toString("base64")
    .match(/.{1,76}/g)!
    .join("\r\n")
  const part =
    `--b\r\nContent-Type: application/pdf; name="invoice.pdf"\r\n` +
    `Content-Disposition: attachment; filename="invoice.pdf"\r\n` +
    `Content-Transfer-Encoding: `
  const head =
    `--b\r\nContent-Type: text/plain; charset=us-ascii\r\nContent-Transfer-Encoding: 7bit\r\n\r\n` +
    `${cover}${named ? `\r\n${SENDER}` : ""}`
  const pad = " ".repeat((64 - ((head.length + 2 + part.length) % 64)) % 64)
  return `${head}${pad}\r\n${part}base64\r\n\r\n${lines}\r\n--b--\r\n`
}

interface PdfOptions {
  /** Content streams, one page each. */
  pages: string[]
  /** `/Differences` on the one font, code to glyph name. */
  differences?: Record<number, string>
  /**
   * Bytes of an unused stream after the pages, so the attachment is long enough for a base64 leaf
   * to hold its content stream. Zero leaves the PDF to the sweep leaf, which decodes nothing.
   */
  padding?: number
}

/** The smallest PDF both lanes read: a catalog, one Helvetica font, Flate content per page. */
function pdf({ pages, differences, padding = 8000 }: PdfOptions): Uint8Array {
  const objects: string[] = []
  const pageIds = pages.map((_, i) => 5 + 2 * i)
  objects.push("1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj")
  objects.push(
    `2 0 obj << /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${
      pages.length
    } >> endobj`,
  )
  const encoding = differences
    ? ` /Encoding << /Type /Encoding /Differences [${Object.entries(differences)
        .map(([code, name]) => `${code} /${name}`)
        .join(" ")}] >>`
    : ""
  objects.push(`4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica${encoding} >> endobj`)
  const chunks: Buffer[] = []
  pages.forEach((content, i) => {
    const id = pageIds[i]!
    objects.push(
      `${id} 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents ${
        id + 1
      } 0 R >> endobj`,
    )
    const flate = deflateSync(Buffer.from(content, "latin1"))
    chunks.push(
      Buffer.concat([
        Buffer.from(
          `${objects.join("\n")}\n${id + 1} 0 obj << /Length ${
            flate.length
          } /Filter /FlateDecode >> stream\n`,
          "latin1",
        ),
        flate,
        Buffer.from("\nendstream endobj\n", "latin1"),
      ]),
    )
    objects.length = 0
  })
  const pad =
    padding > 0
      ? `99 0 obj << /Length ${padding} >> stream\n${"x".repeat(padding)}\nendstream endobj\n`
      : ""
  const body = Buffer.concat([Buffer.from("%PDF-1.4\n", "latin1"), ...chunks, Buffer.from(pad, "latin1")])
  // The objects walk starts at `startxref`, so the fixture is a whole file: its rows are not read.
  const tail = `xref\n0 1\n0000000000 65535 f \ntrailer << /Size 100 /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`
  return new Uint8Array(Buffer.concat([body, Buffer.from(tail, "latin1")]))
}

/** One run per glyph, each positioned by its own advance, so the pen reads a word and the scanner does not. */
function perGlyph(line: string): string {
  const runs = [...line].map((ch) => `6 0 Td (${escape(ch)}) Tj`).join(" ")
  return `BT /F1 12 Tf 10 700 Td ${runs} ET`
}

const escape = (s: string): string =>
  s
    .replace(/[\\()]/g, (c) => `\\${c}`)
    .replace(/[\x80-\xff]/g, (c) => `\\${c.charCodeAt(0).toString(8)}`)

const line = (s: string): string => `BT /F1 12 Tf 10 700 Td (${escape(s)}) Tj ET`

describe("none: no proof is worth starting", () => {
  it("refuses a body no signature covers", async () => {
    expect(await triage(TEXT_HEADERS, null)).toEqual({
      level: "none",
      reasons: ["no signature covers the body, so there are no signed bytes to prove"],
    })
  })

  it("refuses a signature that is not the sender's own", async () => {
    const out = await triage(TEXT_HEADERS, "Total due \xa3744.00\r\n", false)
    expect(out.level).toBe("none")
    expect(out.reasons[0]).toMatch(/not the sender's own/)
  })

  it("refuses a key of a width the escrow does not verify", async () => {
    const out = await triageProvability({
      aligned: true,
      headers: TEXT_HEADERS,
      signedBody: "Total due \xa3744.00\r\n",
      canonicalization: "simple",
      signingKey: spkiOf(1536),
    })
    expect(out).toEqual({ level: "none", reasons: [expect.stringMatching(/1536-bit RSA/)] })
  })

  it("refuses a body over the leaf budget, before reading its attachment", async () => {
    const body = "an invoice line, with words the base64 leaf refuses\r\n".repeat(
      Math.ceil(((MAX_INVOICE_LEAVES + 1) * CHUNK_BYTES) / 52),
    )
    const out = await text(`Total due \xa3744.00\r\n${body}`)
    expect(out.level).toBe("none")
    expect(out.reasons).toEqual([
      expect.stringMatching(
        new RegExp(`needs \\d+ leaves; the escrow verifies ${MAX_INVOICE_LEAVES}$`),
      ),
    ])
  })

  it("refuses a message that names no total", async () => {
    expect(await text("Please find your invoice attached.\r\n")).toEqual({
      level: "none",
      reasons: ["the message names no payable total"],
    })
  })

  it("refuses a total the reader could not separate from a rival", async () => {
    // A label on one figure and the maximum on another: the two features nearly tie.
    const out = await text("Total \xa3100.00 \xa3150.00\r\n")
    expect(out.level).toBe("none")
    expect(out.reasons).toEqual(["the reader could not separate the total from a rival figure"])
  })

  it("refuses a chunk with more figures than a leaf admits", async () => {
    const figures = Array.from({ length: 17 }, (_, i) => `\xa3${i + 1}.00`).join(" ")
    const out = await text(`Amounts ${figures}\r\n`)
    expect(out.level).toBe("none")
    expect(out.reasons).toEqual([
      "a chunk of the body carries more currency figures than a leaf admits",
    ])
  })

  it("refuses a body with more figures than the escrow replays", async () => {
    // Twelve figures a chunk, spread so no one chunk is over the leaf's own limit.
    const filler = "item description and delivery terms, as printed\r\n".repeat(8)
    const body = Array.from(
      { length: MAX_CANDIDATES + 1 },
      (_, i) => `Line \xa3${i + 1}.00\r\n${filler}`,
    ).join("")
    const out = await text(body)
    expect(out.level).toBe("none")
    expect(out.reasons).toEqual([
      `the body carries more than ${MAX_CANDIDATES} currency figures, over the escrow's`,
    ])
  })

  it("refuses a PDF whose glyphs mostly did not map", async () => {
    // Every code maps to a glyph name the reader does not know.
    const differences = Object.fromEntries(Array.from({ length: 95 }, (_, i) => [32 + i, `g${i}`]))
    const attached = pdf({ pages: [line("Total due \xa3744.00")], differences })
    const out = await triage(MIXED_HEADERS, mixed("Your invoice is attached.", attached))
    expect(out.level).toBe("none")
    expect(out.reasons).toEqual([
      "the PDF's glyphs mostly did not map, so the reader could not follow its font",
    ])
  })
})

describe("the sender: the escrow holds the invoice to print its From domain", () => {
  it("refuses a body that does not print it", async () => {
    const out = await triage(TEXT_HEADERS, "Invoice 42\r\nTotal due \xa3744.00\r\n")
    expect(out.level).toBe("none")
    expect(out.reasons).toEqual([
      "the invoice does not print @supplier.example, which the escrow requires",
    ])
  })

  it("refuses a relayed invoice that names only another domain", async () => {
    const out = await triage(
      TEXT_HEADERS,
      "Invoice 42 from billing@nordwind.example\r\nTotal due \xa3744.00\r\n",
    )
    expect(out.level).toBe("none")
    expect(out.reasons).toEqual([
      "the invoice does not print @supplier.example, which the escrow requires",
    ])
  })

  it("takes a sender drawn only on the PDF", async () => {
    const attached = pdf({
      pages: [line("Total due \xa3744.00"), line("Queries: billing@supplier.example")],
    })
    expect(
      await triage(MIXED_HEADERS, mixed("Your invoice is attached.", attached, false)),
    ).toEqual({ level: "full", reasons: [] })
  })
})

describe("full: every proof can close", () => {
  it("a total with its own mark in the text", async () => {
    expect(
      await text("Invoice 42\r\nTotal due \xa3744.00\r\nIBAN GB29 NWBK 6016 1331 9268 19\r\n"),
    ).toEqual({
      level: "full",
      reasons: [],
    })
  })

  it.each(SUPPORTED_RSA_BITS)("the same, signed with a %i-bit key", async (bits) => {
    expect(
      await triageProvability({
        aligned: true,
        headers: TEXT_HEADERS,
        signedBody:
          "Invoice 42\r\nTotal due \xa3744.00\r\nIBAN GB29 NWBK 6016 1331 9268 19\r\n" + SENDER,
        canonicalization: "simple",
        signingKey: spkiOf(bits),
      }),
    ).toEqual({ level: "full", reasons: [] })
  })

  it("a total printed on an attached PDF the lanes can read", async () => {
    const attached = pdf({ pages: [line("Total due \xa3744.00")] })
    expect(await triage(MIXED_HEADERS, mixed("Your invoice is attached.", attached))).toEqual({
      level: "full",
      reasons: [],
    })
  })
})

describe("partial: the leaves prove the body, the reading stays a reading", () => {
  it("a figure printed without a currency mark of its own", async () => {
    const out = await text("Currency: GBP\r\nTotal due 744.00\r\n")
    expect(out).toEqual({
      level: "partial",
      reasons: ["the figure is printed without a currency mark the leaves can read"],
    })
  })

  it("figures the leaves read, but not the total the reader picked", async () => {
    const out = await text("Subtotal \xa3600.00\r\nVAT \xa3120.00\r\nTotal due 720.00\r\n")
    expect(out).toEqual({
      level: "partial",
      reasons: ["the leaves read 2 figures, but not the total the reader picked"],
    })
  })

  it("a PDF too short for a base64 leaf to hold its stream", async () => {
    const attached = pdf({ pages: [line("Total due \xa3744.00")], padding: 0 })
    const out = await triage(MIXED_HEADERS, mixed("Your invoice is attached.", attached))
    expect(out.level).toBe("partial")
    expect(out.reasons).toEqual([
      "no leaf can publish the PDF's content stream: no leaf decodes: the body has no base64 chunk",
    ])
  })

  it("a PDF with more pages than the escrow has roots for", async () => {
    const pages = Array.from({ length: MAX_PAGE_ROOTS + 1 }, (_, i) =>
      line(i === 0 ? "Total due \xa3744.00" : `Page ${i + 1} of terms`),
    )
    const out = await triage(MIXED_HEADERS, mixed("Your invoice is attached.", pdf({ pages })))
    expect(out.level).toBe("partial")
    expect(out.reasons).toEqual([
      `the objects proof cannot walk the PDF: node 2 has ${MAX_PAGE_ROOTS + 1} kids; the proof reads ${MAX_PAGE_ROOTS}`,
      `the PDF's ${MAX_PAGE_ROOTS + 1} pages need ${MAX_PAGE_ROOTS + 1} leaves, which fold to ` +
        `${MAX_PAGE_ROOTS + 1} roots; the escrow verifies ${MAX_PAGE_ROOTS}`,
    ])
  })

  it("an envelope whose body leaves leave no room for the PDF's own proofs", async () => {
    // Enough base64 leaves that, with the inflate, objects and root slots, the transaction is over.
    const over = MAX_INVOICE_LEAVES - PDF_PROOF_SLOTS + 1
    const attached = pdf({
      pages: [line("Total due \xa3744.00")],
      padding: Math.ceil((over * B64_CHUNK_BYTES * 3) / 4),
    })
    const out = await triage(MIXED_HEADERS, mixed("Your invoice is attached.", attached))
    expect(out.level).toBe("partial")
    expect(out.reasons).toEqual([
      expect.stringMatching(
        new RegExp(
          `^the message needs \\d+ body leaves; .* and the transaction holds ${MAX_INVOICE_LEAVES}$`,
        ),
      ),
    ])
  })

  it("a page drawing a glyph the font table cannot read", async () => {
    // One code past the reader's glyph names, drawn once on a page of readable text.
    const attached = pdf({
      pages: [line("Total due \xa3744.00 ref \x01")],
      differences: { 1: "g1" },
    })
    const out = await triage(MIXED_HEADERS, mixed("Your invoice is attached.", attached))
    expect(out.level).toBe("partial")
    expect(out.reasons).toEqual(["the page draws 1 glyphs the font table cannot read"])
  })

  it("a PDF drawing each glyph on its own", async () => {
    const attached = pdf({ pages: [perGlyph("Total due \xa3744.00")] })
    const out = await triage(MIXED_HEADERS, mixed("Your invoice is attached.", attached))
    expect(out.level).toBe("partial")
    expect(out.reasons).toEqual([
      "the PDF draws each glyph on its own, which the page proof cannot read",
    ])
  })

  it("an account printed only on a PDF the page proof cannot reach", async () => {
    const attached = pdf({ pages: [line("Pay to IBAN GB29 NWBK 6016 1331 9268 19")], padding: 0 })
    const out = await triage(MIXED_HEADERS, mixed("Total due \xa3744.00", attached))
    expect(out.level).toBe("partial")
    expect(out.reasons[0]).toMatch(/^no leaf can publish the PDF's content stream/)
    expect(out.reasons).toContain(
      "the page proof reads no currency figure, so the account stays read",
    )
  })
})
