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
  triageProvability({
    aligned,
    headers,
    signedHeader: headers,
    signedBody: body,
    canonicalization: "simple",
  })

/** The From address printed in the document, which the escrow requires of every invoice. */
const SENDER = "Queries: billing@supplier.example\r\n"

const text = (body: string) => triage(TEXT_HEADERS, body + SENDER)

const spkiOf = (modulusLength: number): Uint8Array =>
  new Uint8Array(
    generateKeyPairSync("rsa", { modulusLength }).publicKey.export({ type: "spki", format: "der" }),
  )

/** A text part and a base64 PDF, preserving the actual cover. The PDF alone supplies invoice fields. */
function mixed(cover: string, pdf: Uint8Array): string {
  const lines = Buffer.from(pdf)
    .toString("base64")
    .match(/.{1,76}/g)!
    .join("\r\n")
  const text = Buffer.from(cover, "utf8").toString("latin1")
  return `--b\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 7bit\r\n\r\n${text}\r\n--b\r\nContent-Type: application/pdf; name="invoice.pdf"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="invoice.pdf"\r\n\r\n${lines}\r\n--b--\r\n`
}

interface PdfOptions {
  /** Content streams, one page each. */
  pages: string[]
  /** `/Differences` on the one font, code to glyph name. */
  differences?: Record<number, string>
  /** Bytes of an unused stream after the pages, to exercise decoding across leaf boundaries. */
  padding?: number
  /** Omit the synthetic supplier address to test PDF-only sender evidence. */
  sender?: boolean
}

/** The smallest PDF both lanes read: a catalog, one Helvetica font, Flate content per page. */
function pdf({ pages, differences, padding = 8000, sender = true }: PdfOptions): Uint8Array {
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
    const flate = deflateSync(
      Buffer.from(
        content +
          (sender && i === 0 ? "\nBT /F1 12 Tf (Queries: billing@supplier.example) Tj ET" : ""),
        "latin1",
      ),
    )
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
  const body = Buffer.concat([
    Buffer.from("%PDF-1.4\n", "latin1"),
    ...chunks,
    Buffer.from(pad, "latin1"),
  ])
  // Every active object is authenticated by its actual classic-xref offset.
  const rows = new Array<string>(100).fill("0000000000 00000 f \n")
  rows[0] = "0000000000 65535 f \n"
  const source = body.toString("latin1")
  for (const match of source.matchAll(/(?:^|\n)(\d+) 0 obj/g)) {
    const offset = match.index! + (match[0].startsWith("\n") ? 1 : 0)
    rows[Number(match[1])] = `${offset.toString().padStart(10, "0")} 00000 n \n`
  }
  const tail = `xref\n0 100\n${rows.join("")}trailer << /Size 100 /Root 1 0 R >>\nstartxref\n${
    body.length
  }\n%%EOF\n`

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
    const out = await triage(MIXED_HEADERS, mixed("", attached))
    expect(out.level).toBe("none")
    expect(out.reasons).toEqual([
      "the PDF's glyphs mostly did not map, so the reader could not follow its font",
    ])
  })
})

describe("PDF attachment scope inside ordinary MIME envelopes", () => {
  const attached = () => pdf({ pages: [line("Total due \xa3744.00")], padding: 0 })

  it.each([
    "Your invoice is attached.",
    "Total due USD 999.00",
    " \t",
    "Hello\r\nAccounts team\r\n",
  ])("preserves and supports the nonempty cover %j", async (cover) => {
    const body = mixed(cover, attached())
    expect(body).toContain(`\r\n\r\n${Buffer.from(cover, "utf8").toString("latin1")}\r\n--b`)
    expect(await triage(MIXED_HEADERS, body)).toEqual({ level: "full", reasons: [] })
  })

  it("supports an HTML cover, including competing amount and bank instructions", async () => {
    for (const cover of ["", "<p>Total due USD 999.00<br>IBAN DE89370400440532013000</p>"]) {
      const body = mixed(cover, attached()).replace(
        "Content-Type: text/plain; charset=utf-8",
        "Content-Type: text/html; charset=utf-8",
      )
      expect(await triage(MIXED_HEADERS, body)).toEqual({ level: "full", reasons: [] })
    }
  })

  it.each(["text/plain", "text/html"])(
    "supports an additional %s part after the PDF",
    async (mediaType) => {
      const body = mixed("", attached()).replace(
        "--b--\r\n",
        `--b\r\nContent-Type: ${mediaType}; charset=utf-8\r\nContent-Transfer-Encoding: 7bit\r\n\r\nExtra part\r\n--b--\r\n`,
      )
      expect(await triage(MIXED_HEADERS, body)).toEqual({ level: "full", reasons: [] })
    },
  )

  it("supports a preamble, nested plain/HTML alternatives and an epilogue", async () => {
    const body =
      mixed("", attached()).replace(
        "--b\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 7bit\r\n\r\n\r\n",
        "MIME cover\r\n--b\r\nContent-Type: multipart/alternative; boundary=alt\r\n\r\n" +
          "--alt\r\nContent-Type: text/plain\r\n\r\nTotal due USD 99.00\r\n" +
          "--alt\r\nContent-Type: text/html\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n" +
          "<p>Your invoice is attached.</p>\r\n--alt--\r\n",
      ) + "Additional cover terms\r\n"
    expect(await triage(MIXED_HEADERS, body)).toEqual({ level: "full", reasons: [] })
  })

  it("supports a cover spanning multiple MIME proof chunks", async () => {
    const body = mixed("Your invoice is attached.\r\n".repeat(150), attached())
    expect(await triage(MIXED_HEADERS, body)).toEqual({ level: "full", reasons: [] })
  })

  it("accepts reordered, folded and case-insensitive attachment headers", async () => {
    const body = mixed("Cover", attached()).replace(
      'Content-Type: application/pdf; name="invoice.pdf"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="invoice.pdf"',
      'content-disposition: attachment;\r\n filename="invoice.pdf"\r\ncOnTeNt-TrAnSfEr-EnCoDiNg: BASE64\r\ncontent-type: APPLICATION/PDF;\r\n name="invoice.pdf"',
    )
    expect(await triage(MIXED_HEADERS, body)).toEqual({ level: "full", reasons: [] })
  })

  it.each([
    undefined,
    "From: billing@supplier.example",
    `${MIXED_HEADERS}\r\nContent-Type: multipart/mixed; boundary=b`,
    MIXED_HEADERS.replace('boundary="b"', 'boundary="different"'),
  ])(
    "refuses an absent, unsigned, duplicate or substituted outer MIME anchor",
    async (signedHeader) => {
      const out = await triageProvability({
        aligned: true,
        headers: MIXED_HEADERS,
        signedHeader,
        signedBody: mixed("Invoice attached", attached()),
        canonicalization: "simple",
      })
      expect(out.level).toBe("none")
      expect(out.reasons).toHaveLength(1)
      expect(out.reasons[0]).toMatch(/MIME|header|boundary|Content-Type|signed/i)
    },
  )

  it("refuses multiple PDF attachments before choosing a total", async () => {
    const body = mixed("", attached())
    const part = body.slice(
      body.indexOf("--b\r\nContent-Type: application/pdf"),
      body.lastIndexOf("--b--"),
    )
    expect(await triage(MIXED_HEADERS, body.replace("--b--\r\n", `${part}--b--\r\n`))).toEqual({
      level: "none",
      reasons: ["MIME message carries multiple PDF parts"],
    })
  })

  it("refuses a PDF with an unsupported transfer encoding", async () => {
    const body = mixed("", attached()).replace(
      "Content-Transfer-Encoding: base64",
      "Content-Transfer-Encoding: 7bit",
    )
    expect(await triage(MIXED_HEADERS, body)).toEqual({
      level: "none",
      reasons: ["MIME PDF part is not base64 encoded"],
    })
  })

  it.each([
    (body: string) => body.replace("--b--\r\n", ""),
    (body: string) =>
      body.replace(
        "Content-Transfer-Encoding: base64",
        "Content-Transfer-Encoding: base64\r\nContent-Transfer-Encoding: 7bit",
      ),
    (body: string) =>
      body.replace(
        'Content-Type: application/pdf; name="invoice.pdf"',
        'Content-Type: application/pdf; name="invoice.pdf"\r\nContent-Type: text/plain',
      ),
  ])("refuses malformed or conflicting MIME before partial reading", async (mutate) => {
    const out = await triage(MIXED_HEADERS, mutate(mixed("", attached())))
    expect(out.level).toBe("none")
    expect(out.reasons).toHaveLength(1)
  })

  it("does not borrow a cover total when the PDF names only an account", async () => {
    const attachment = pdf({ pages: [line("Pay to IBAN GB29 NWBK 6016 1331 9268 19")], padding: 0 })
    const out = await triage(MIXED_HEADERS, mixed("Total due \xa3744.00", attachment))
    expect(out.level).toBe("none")
    expect(out.reasons).toEqual(["the PDF names no one currency"])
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

  it("does not borrow a sender address printed only in the PDF cover", async () => {
    const attached = pdf({ pages: [line("Total due GBP 10.00")], sender: false, padding: 0 })
    expect(await triage(MIXED_HEADERS, mixed(SENDER, attached))).toEqual({
      level: "none",
      reasons: ["the invoice does not print @supplier.example, which the escrow requires"],
    })
  })

  it("takes a sender drawn only on the PDF", async () => {
    const attached = pdf({
      pages: [line("Total due \xa3744.00"), line("Queries: billing@supplier.example")],
    })
    expect(await triage(MIXED_HEADERS, mixed("", attached))).toEqual({ level: "full", reasons: [] })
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
    expect(await triage(MIXED_HEADERS, mixed("", attached))).toEqual({
      level: "full",
      reasons: [],
    })
  })
})

describe("partial: the leaves prove the body, the reading stays a reading", () => {
  it("a bare total takes the one currency the document names", async () => {
    const out = await text("Currency: GBP\r\nTotal due 744.00\r\n")
    expect(out).toEqual({ level: "full", reasons: [] })
  })

  it("a bare total under marked figures takes their currency", async () => {
    const out = await text("Subtotal \xa3600.00\r\nVAT \xa3120.00\r\nTotal due 720.00\r\n")
    expect(out).toEqual({ level: "full", reasons: [] })
  })

  it("a bare total under two named currencies is no total at all", async () => {
    const out = await text("Prices in GBP or EUR\r\nTotal due 744.00\r\n")
    expect(out).toEqual({ level: "none", reasons: ["the message names no payable total"] })
  })

  it("a short PDF is fully decoded by the final bound leaf", async () => {
    const attached = pdf({ pages: [line("Total due \xa3744.00")], padding: 0 })
    expect(await triage(MIXED_HEADERS, mixed("", attached))).toEqual({ level: "full", reasons: [] })
  })

  it("a PDF with more pages than the escrow has roots for", async () => {
    const pages = Array.from({ length: MAX_PAGE_ROOTS + 1 }, (_, i) =>
      line(i === 0 ? "Total due \xa3744.00" : `Page ${i + 1} of terms`),
    )
    const out = await triage(MIXED_HEADERS, mixed("", pdf({ pages })))
    expect(out.level).toBe("partial")
    expect(out.reasons).toEqual([
      `the objects proof cannot walk the PDF: node 2 has ${
        MAX_PAGE_ROOTS + 1
      } kids; the proof reads ${MAX_PAGE_ROOTS}`,
      `the PDF's ${MAX_PAGE_ROOTS + 1} pages need ${MAX_PAGE_ROOTS + 1} leaves, which fold to ` +
        `${MAX_PAGE_ROOTS + 1} roots; the escrow verifies ${MAX_PAGE_ROOTS}`,
    ])
  })

  it("folds a larger body instead of spending all transaction slots on its leaves", async () => {
    const attached = pdf({ pages: [line("Total due \xa3744.00")], padding: 90000 })
    expect(await triage(MIXED_HEADERS, mixed("", attached))).toEqual({ level: "full", reasons: [] })
  })

  it("a page drawing a glyph the font table cannot read", async () => {
    // One code past the reader's glyph names, drawn once on a page of readable text.
    const attached = pdf({
      pages: [line("Total due \xa3744.00 ref \x01")],
      differences: { 1: "g1" },
    })
    const out = await triage(MIXED_HEADERS, mixed("", attached))
    expect(out.level).toBe("partial")
    expect(out.reasons).toEqual(["the page draws 1 glyphs the font table cannot read"])
  })

  it("a PDF drawing each glyph on its own proves", async () => {
    const attached = pdf({ pages: [perGlyph("Total due \xa3744.00")] })
    expect(await triage(MIXED_HEADERS, mixed("", attached))).toEqual({ level: "full", reasons: [] })
  })
})
