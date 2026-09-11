import type { CandidateType, ClassifiedInvoiceEvidence, SemanticLabel } from "@obsidion/core/types"

/** Explicitly fictitious examples. No PDFs, mail, or private corpus are read by these tests. */
export type PdfFixtureItem = { text: string; x?: number; fontSize?: number; bold?: boolean }
export type PdfFixtureLine = string | readonly PdfFixtureItem[]

/** Tiny born-digital PDF, assembled in memory with exact ASCII stream/xref byte lengths. */
export function makeSyntheticPdf(
  lines: readonly PdfFixtureLine[],
  options: { rotation?: number; extraBlankPage?: boolean } = {},
): Uint8Array {
  const literal = (text: string) => {
    let encoded = ""
    for (const char of text) {
      if (char === "£") encoded += "\\243"
      else if (char === "€") encoded += "\\200"
      else if ("\\()".includes(char)) encoded += `\\${char}`
      else if (char.charCodeAt(0) < 128) encoded += char
      else throw new Error(`Unsupported synthetic PDF character: ${char}`)
    }
    return encoded
  }
  const stream =
    lines
      .flatMap((line, index) => {
        const items = typeof line === "string" ? [{ text: line }] : line
        return items.map(
          (item) =>
            `BT /${item.bold ? "F2" : "F1"} ${item.fontSize ?? 12} Tf 1 0 0 1 ${item.x ?? 40} ${
              800 - index * 24
            } Tm (${literal(item.text)}) Tj ET`,
        )
      })
      .join("\n") + "\n"
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [3 0 R${options.extraBlankPage ? " 7 0 R" : ""}] /Count ${
      options.extraBlankPage ? 2 : 1
    } >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Rotate ${
      options.rotation ?? 0
    } /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ]
  if (options.extraBlankPage)
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << >> >>")
  let pdf = "%PDF-1.4\n"
  const offsets = [0]
  objects.forEach((object, index) => {
    offsets.push(pdf.length)
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  pdf += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("")
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(pdf)
}

export type LabelledCandidate = {
  type: CandidateType
  normalizedValue: string
  label: SemanticLabel
  lineIncludes?: string
}
export type SyntheticInvoice = {
  id: string
  description: string
  lines: readonly PdfFixtureLine[]
  expected: readonly LabelledCandidate[]
  /** Economic truth, independent of whether the existing circuit accepts the syntax. */
  payment: {
    amountMinor: bigint | null
    currency: string | null
    account: string | null
    reference: string | null
    ambiguous: boolean
  }
}

const label = (
  type: CandidateType,
  normalizedValue: string,
  semantic: SemanticLabel,
  lineIncludes?: string,
): LabelledCandidate => ({
  type,
  normalizedValue,
  label: semantic,
  ...(lineIncludes ? { lineIncludes } : {}),
})
const money = (value: string, semantic: SemanticLabel, lineIncludes?: string) =>
  label("money", value, semantic, lineIncludes)
const bank = "GB82WEST12345698765432"
const header = [
  "SYNTHETIC INVOICE - NOT PAYABLE",
  "Supplier: Example Fable Widgets Ltd",
  "Customer: Example Imaginary Buyer Ltd",
]
const bankLines = ["Payment details", "IBAN: GB82 WEST 1234 5698 7654 32"]
const bankLabel = label("iban", bank, "PAYMENT_IBAN")
const basePayment = {
  amountMinor: 8000000n,
  currency: "GBP",
  account: bank,
  reference: null,
  ambiguous: false,
}
const balanceExpected = [
  money("100000.00", "SUBTOTAL"),
  money("20000.00", "TAX"),
  money("120000.00", "INVOICE_TOTAL"),
  money("30000.00", "AMOUNT_PAID"),
  money("10000.00", "CREDIT"),
  money("80000.00", "BALANCE_DUE"),
  bankLabel,
]

export const syntheticInvoices: readonly SyntheticInvoice[] = [
  {
    id: "integer-balance",
    description:
      "All six integer amounts, including deposit and credit; integer syntax exceeds current proof money grammar.",
    lines: [
      ...header,
      "Subtotal £100,000",
      "VAT £20,000",
      "Invoice Total £120,000",
      "Deposit Received £30,000",
      "Credit £10,000",
      "BALANCE DUE £80,000",
      ...bankLines,
    ],
    expected: balanceExpected,
    payment: basePayment,
  },
  {
    id: "decimal-balance",
    description: "The decimal twin of integer-balance exercises the existing scorer.",
    lines: [
      ...header,
      "Subtotal £100,000.00",
      "VAT £20,000.00",
      "Invoice Total £120,000.00",
      "Deposit Received £30,000.00",
      "Credit £10,000.00",
      "BALANCE DUE £80,000.00",
      ...bankLines,
    ],
    expected: balanceExpected,
    payment: basePayment,
  },
  {
    id: "conflicting-dues",
    description: "Two distinct equally explicit balances must fail closed.",
    lines: [...header, "Balance Due £80.00", "Balance Due £90.00", ...bankLines],
    expected: [money("80.00", "BALANCE_DUE"), money("90.00", "BALANCE_DUE"), bankLabel],
    payment: { ...basePayment, amountMinor: null, ambiguous: true },
  },
  {
    id: "multiple-currencies",
    description: "Two currencies and equal due amounts; no implicit currency choice.",
    lines: [...header, "Balance Due GBP 80.00", "Balance Due EUR 80.00", ...bankLines],
    expected: [
      money("80.00", "BALANCE_DUE", "GBP"),
      money("80.00", "BALANCE_DUE", "EUR"),
      label("currency", "GBP", "INVOICE_CURRENCY"),
      label("currency", "EUR", "INVOICE_CURRENCY"),
      bankLabel,
    ],
    payment: { ...basePayment, amountMinor: null, currency: null, ambiguous: true },
  },
  {
    id: "negative-credit",
    description: "Minus and parenthesized credits must retain their sign.",
    lines: [
      ...header,
      "Invoice Total £120.00",
      "Credit -£10.00",
      "Credit (£20.00)",
      "Balance Due £90.00",
      ...bankLines,
    ],
    expected: [
      money("120.00", "INVOICE_TOTAL"),
      money("-10.00", "CREDIT"),
      money("-20.00", "CREDIT"),
      money("90.00", "BALANCE_DUE"),
      bankLabel,
    ],
    payment: { ...basePayment, amountMinor: 9000n },
  },
  {
    id: "split-money",
    description: "Currency and digits are separate positioned PDF text items.",
    lines: [
      ...header,
      [
        { text: "Balance Due", x: 40 },
        { text: "£", x: 290 },
        { text: "7,000.00", x: 310 },
      ],
      ...bankLines,
    ],
    expected: [
      money("7000.00", "BALANCE_DUE"),
      label("currency", "GBP", "INVOICE_CURRENCY"),
      bankLabel,
    ],
    payment: { ...basePayment, amountMinor: 700000n },
  },
  {
    id: "dates-references-parties",
    description: "English and ISO dates, invoice and payment references, supplier and customer.",
    lines: [
      ...header,
      "Invoice Number: INV-SYN-2042",
      "Payment Reference: PAY-SYN-2042",
      "Invoice Date: 11 September 2026",
      "Due Date: 2026-10-11",
      "Amount Due £42.50",
      ...bankLines,
    ],
    expected: [
      label("name", "Example Fable Widgets Ltd", "SUPPLIER_NAME"),
      label("name", "Example Imaginary Buyer Ltd", "CUSTOMER_NAME"),
      label("reference", "INV-SYN-2042", "INVOICE_NUMBER"),
      label("reference", "PAY-SYN-2042", "PAYMENT_REFERENCE"),
      label("date", "2026-09-11", "INVOICE_DATE"),
      label("date", "2026-10-11", "DUE_DATE"),
      money("42.50", "AMOUNT_DUE"),
      bankLabel,
    ],
    payment: { ...basePayment, amountMinor: 4250n, reference: "PAY-SYN-2042" },
  },
  {
    id: "ambiguous-date",
    description: "Day/month ambiguity is retained; dates must not be silently assigned a locale.",
    lines: [
      ...header,
      "Invoice Date: 03/04/2026",
      "Due Date: 05/06/2026",
      "Amount Due £42.50",
      ...bankLines,
    ],
    expected: [
      label("date", "03/04/2026", "INVOICE_DATE"),
      label("date", "05/06/2026", "DUE_DATE"),
      money("42.50", "AMOUNT_DUE"),
      bankLabel,
    ],
    payment: { ...basePayment, amountMinor: 4250n },
  },
  {
    id: "uk-bank",
    description: "A sort code and account number are evidence, with no invented IBAN.",
    lines: [
      ...header,
      "Invoice No: SYN-UK-0042",
      "Payment details",
      "Sort Code: 12-34-56",
      "Account Number: 87654321",
      "Payment Reference: EXAMPLE-PAY-0042",
      "Amount Due GBP 125.00",
    ],
    expected: [
      label("sort_code", "123456", "PAYMENT_SORT_CODE"),
      label("account_number", "87654321", "PAYMENT_ACCOUNT_NUMBER"),
      label("reference", "SYN-UK-0042", "INVOICE_NUMBER"),
      label("reference", "EXAMPLE-PAY-0042", "PAYMENT_REFERENCE"),
      label("currency", "GBP", "INVOICE_CURRENCY"),
      money("125.00", "AMOUNT_DUE"),
    ],
    payment: {
      amountMinor: 12500n,
      currency: "GBP",
      account: "12345687654321",
      reference: "EXAMPLE-PAY-0042",
      ambiguous: false,
    },
  },
]

/** Match annotated occurrences once each; duplicate syntactic matches cannot inflate recall. */
export function measureLabelledEvidence(
  fixture: SyntheticInvoice,
  classified: ClassifiedInvoiceEvidence,
) {
  const claimed = new Set<number>()
  const missed: string[] = []
  const misclassified: string[] = []
  let found = 0
  let correct = 0
  for (const expected of fixture.expected) {
    const candidate = classified.evidence.candidates.find(
      (value) =>
        !claimed.has(value.id) &&
        value.type === expected.type &&
        value.normalizedValue === expected.normalizedValue &&
        (!expected.lineIncludes ||
          classified.evidence.contexts
            .find((context) => context.candidateId === value.id)
            ?.sameLine.includes(expected.lineIncludes)),
    )
    const description = `${fixture.id}: ${expected.type} ${expected.normalizedValue}${
      expected.lineIncludes ? ` (${expected.lineIncludes})` : ""
    }`
    if (!candidate) {
      missed.push(description)
      continue
    }
    claimed.add(candidate.id)
    found++
    const prediction = classified.classifications.find(
      (value) => value.candidateId === candidate.id,
    )
    if (prediction?.label === expected.label && !prediction.abstained) correct++
    else
      misclassified.push(
        `${description}: expected ${expected.label}, got ${prediction?.label ?? "missing"}${
          prediction?.abstained ? " (abstained)" : ""
        }`,
      )
  }
  return { expected: fixture.expected.length, found, correct, missed, misclassified }
}
