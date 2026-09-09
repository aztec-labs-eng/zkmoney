/** Fixture builders: RFC 822 messages, EN 16931 XML, and PDFs carrying an EmbeddedFiles name tree. */

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

export function toBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff
  return out
}

export function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

/** One char per byte, so `toBytes` reproduces the exact bytes after string assembly. */
export function binaryString(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => String.fromCharCode(byte)).join("")
}

export function base64(bytes: Uint8Array, lineLength = 76): string {
  let out = ""
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] as number
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    const triple = (a << 16) | ((b ?? 0) << 8) | (c ?? 0)
    out += BASE64_ALPHABET[(triple >> 18) & 63]
    out += BASE64_ALPHABET[(triple >> 12) & 63]
    out += b === undefined ? "=" : BASE64_ALPHABET[(triple >> 6) & 63]
    out += c === undefined ? "=" : BASE64_ALPHABET[triple & 63]
  }
  return (out.match(new RegExp(`.{1,${lineLength}}`, "g")) ?? []).join("\r\n")
}

export interface MailPart {
  mediaType: string
  body: string | Uint8Array
  filename?: string
  disposition?: string
  charset?: string
  encoding?: "base64" | "7bit"
}

export interface MailOptions {
  subject?: string
  from?: string
  parts: MailPart[]
  boundary?: string
}

export function buildMail(options: MailOptions): Uint8Array {
  const boundary = options.boundary ?? "boundary-42"
  const top = [
    "MIME-Version: 1.0",
    `From: ${options.from ?? "Billing <billing@example.test>"}`,
    "To: wallet@example.test",
    `Subject: ${options.subject ?? "Hello"}`,
  ]

  if (options.parts.length === 1 && options.parts[0]) {
    const lines = [...top, ...renderPart(options.parts[0])]
    while (lines[lines.length - 1] === "") lines.pop()
    return toBytes(lines.join("\r\n"))
  }

  const body = options.parts.flatMap((part) => [`--${boundary}`, ...renderPart(part)])
  const lines = [
    ...top,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    "preamble, ignored",
    ...body,
    `--${boundary}--`,
    "",
  ]
  return toBytes(lines.join("\r\n"))
}

function renderPart(part: MailPart): string[] {
  const encoding = part.encoding ?? (typeof part.body === "string" ? "7bit" : "base64")
  const charset = part.charset ? `; charset="${part.charset}"` : ""
  const name = part.filename ? `; name="${part.filename}"` : ""
  const headers = [
    `Content-Type: ${part.mediaType}${charset}${name}`,
    `Content-Transfer-Encoding: ${encoding}`,
  ]
  if (part.filename) {
    headers.push(
      `Content-Disposition: ${part.disposition ?? "attachment"}; filename="${part.filename}"`,
    )
  }
  const bytes = typeof part.body === "string" ? utf8(part.body) : part.body
  const rendered = encoding === "base64" ? base64(bytes) : binaryString(bytes)
  return [...headers, "", rendered, ""]
}

export interface InvoiceFieldsFixture {
  reference?: string
  issuer?: string
  total?: string
  currency?: string
  issueDate?: string
  dueDate?: string
}

/** UN/CEFACT CII, the syntax ZUGFeRD and Factur-X carry. */
export function ciiXml(fields: InvoiceFieldsFixture = {}): string {
  const {
    reference = "RE-2026-0042",
    issuer = "Bäckerei Sonnenschein GmbH",
    total = "1190.00",
    currency = "EUR",
    issueDate = "20260901",
    dueDate = "20260930",
  } = fields
  return `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice
  xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
  xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
  xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocumentContext>
    <ram:GuidelineSpecifiedDocumentContextParameter>
      <ram:ID>urn:cen.eu:en16931:2017</ram:ID>
    </ram:GuidelineSpecifiedDocumentContextParameter>
  </rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument>
    <ram:ID>${reference}</ram:ID>
    <ram:TypeCode>380</ram:TypeCode>
    <ram:IssueDateTime><udt:DateTimeString format="102">${issueDate}</udt:DateTimeString></ram:IssueDateTime>
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
    <ram:ApplicableHeaderTradeAgreement>
      <ram:SellerTradeParty><ram:Name>${issuer}</ram:Name></ram:SellerTradeParty>
      <ram:BuyerTradeParty><ram:Name>Wallet Holder</ram:Name></ram:BuyerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeDelivery/>
    <ram:ApplicableHeaderTradeSettlement>
      <ram:InvoiceCurrencyCode>${currency}</ram:InvoiceCurrencyCode>
      <ram:SpecifiedTradePaymentTerms>
        <ram:DueDateDateTime><udt:DateTimeString format="102">${dueDate}</udt:DateTimeString></ram:DueDateDateTime>
      </ram:SpecifiedTradePaymentTerms>
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount>1000.00</ram:LineTotalAmount>
        <ram:TaxTotalAmount currencyID="${currency}">190.00</ram:TaxTotalAmount>
        <ram:GrandTotalAmount>${total}</ram:GrandTotalAmount>
        <ram:DuePayableAmount>${total}</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`
}

/** UBL 2.1 invoice as PEPPOL BIS Billing 3.0 sends it. */
export function ublXml(fields: InvoiceFieldsFixture = {}): string {
  const {
    reference = "INV-77",
    issuer = "Nordic Widgets AB",
    total = "2500.50",
    currency = "SEK",
    issueDate = "2026-08-14",
    dueDate = "2026-09-13",
  } = fields
  return `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
  xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
  xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2">
  <cbc:CustomizationID>urn:cen.eu:en16931:2017</cbc:CustomizationID>
  <cbc:ID>${reference}</cbc:ID>
  <cbc:IssueDate>${issueDate}</cbc:IssueDate>
  <cbc:DueDate>${dueDate}</cbc:DueDate>
  <cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>${currency}</cbc:DocumentCurrencyCode>
  <cac:AccountingSupplierParty>
    <cac:Party>
      <cac:PartyName><cbc:Name>${issuer}</cbc:Name></cac:PartyName>
      <cac:PartyLegalEntity><cbc:RegistrationName>${issuer} AB</cbc:RegistrationName></cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingSupplierParty>
  <cac:LegalMonetaryTotal>
    <cbc:TaxExclusiveAmount currencyID="${currency}">2000.40</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="${currency}">${total}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="${currency}">${total}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
</Invoice>`
}

export interface PdfAttachmentFixture {
  name: string
  content: string
  compress?: boolean
  subtype?: string
  relationship?: string
}

export interface PdfOptions {
  attachments: PdfAttachmentFixture[]
  /** Omit the catalog's `/Names /EmbeddedFiles` tree, forcing a fallback path. */
  nameTree?: boolean
  /** Include the catalog's `/AF` associated-files array. */
  associatedFiles?: boolean
  /** Move the catalog and file specifications into a compressed `/Type /ObjStm`. */
  objectStream?: boolean
}

export async function buildPdf(options: PdfOptions): Promise<Uint8Array> {
  const { attachments, nameTree = true, associatedFiles = true, objectStream = false } = options
  const specNumber = (index: number) => 10 + index * 2
  const streamNumber = (index: number) => 11 + index * 2

  const catalogEntries = ["/Type /Catalog", "/Pages 2 0 R"]
  if (nameTree) catalogEntries.push("/Names << /EmbeddedFiles 3 0 R >>")
  if (associatedFiles) {
    catalogEntries.push(`/AF [${attachments.map((_, i) => `${specNumber(i)} 0 R`).join(" ")}]`)
  }

  const plain: Array<{ num: number; body: string }> = [
    { num: 1, body: `<< ${catalogEntries.join(" ")} >>` },
    { num: 2, body: "<< /Type /Pages /Kids [4 0 R] /Count 1 >>" },
    {
      num: 3,
      body: `<< /Names [${attachments
        .map((file, i) => `(${file.name}) ${specNumber(i)} 0 R`)
        .join(" ")}] >>`,
    },
    { num: 4, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>" },
    ...attachments.map((file, i) => ({
      num: specNumber(i),
      body: `<< /Type /Filespec /F (${file.name}) /UF (${file.name}) /AFRelationship /${
        file.relationship ?? "Alternative"
      } /EF << /F ${streamNumber(i)} 0 R >> >>`,
    })),
  ]

  const objects: Array<{ num: number; bytes: Uint8Array }> = []
  for (const [index, file] of attachments.entries()) {
    const raw = utf8(file.content)
    const compressed = file.compress === false ? null : await deflate(raw)
    const body = compressed ?? raw
    const dict = [
      "/Type /EmbeddedFile",
      `/Subtype /${(file.subtype ?? "text/xml").replace("/", "#2F")}`,
      compressed ? "/Filter /FlateDecode" : "",
      `/Length ${body.length}`,
    ]
      .filter(Boolean)
      .join(" ")
    objects.push({
      num: streamNumber(index),
      bytes: concat([toBytes(`<< ${dict} >>\nstream\n`), body, toBytes("\nendstream")]),
    })
  }

  if (objectStream) {
    objects.push({ num: 99, bytes: await buildObjectStream(plain) })
  } else {
    for (const object of plain) objects.push({ num: object.num, bytes: toBytes(object.body) })
  }

  return assemblePdf(objects)
}

async function buildObjectStream(plain: Array<{ num: number; body: string }>): Promise<Uint8Array> {
  let offsets = ""
  let payload = ""
  for (const object of plain) {
    offsets += `${object.num} ${payload.length} `
    payload += object.body + " "
  }
  const inner = utf8(offsets + payload)
  const first = offsets.length
  const compressed = await deflate(inner)
  const dict = `<< /Type /ObjStm /N ${plain.length} /First ${first} /Filter /FlateDecode /Length ${compressed.length} >>`
  return concat([toBytes(`${dict}\nstream\n`), compressed, toBytes("\nendstream")])
}

function assemblePdf(objects: Array<{ num: number; bytes: Uint8Array }>): Uint8Array {
  const chunks: Uint8Array[] = [toBytes("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")]
  let offset = chunks[0]?.length ?? 0
  const offsets = new Map<number, number>()

  for (const object of objects) {
    const head = toBytes(`${object.num} 0 obj\n`)
    const tail = toBytes("\nendobj\n")
    offsets.set(object.num, offset)
    chunks.push(head, object.bytes, tail)
    offset += head.length + object.bytes.length + tail.length
  }

  const highest = Math.max(...offsets.keys())
  let table = `xref\n0 ${highest + 1}\n0000000000 65535 f \n`
  for (let num = 1; num <= highest; num++) {
    const at = offsets.get(num)
    table +=
      at === undefined ? "0000000000 65535 f \n" : `${String(at).padStart(10, "0")} 00000 n \n`
  }
  table += `trailer\n<< /Size ${highest + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`
  chunks.push(toBytes(table))
  return concat(chunks)
}

export async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream("deflate")
  const writer = stream.writable.getWriter()
  void writer.write(bytes)
  void writer.close()
  const reader = stream.readable.getReader()
  const chunks: Uint8Array[] = []
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    if (value) chunks.push(value)
  }
  return concat(chunks)
}

export function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}
