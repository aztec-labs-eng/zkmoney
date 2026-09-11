import { extractInvoiceEvidence } from "@obsidion/front-core/invoice-evidence"

// Author-defined, fictitious semantics. No corpus values or baseline predictions supply labels.
const PHRASES = {
  AMOUNT_DUE: ["Amount due", "Total payable", "Amount payable", "Total due"],
  BALANCE_DUE: ["Balance due", "Outstanding balance", "Remaining balance", "Balance outstanding"],
  INVOICE_TOTAL: ["Invoice total", "Grand total", "Gross total", "Total including tax"],
  SUBTOTAL: ["Subtotal", "Net total", "Total excluding tax", "Total before tax"],
  TAX: ["VAT", "Sales tax", "Tax", "Tax charged"],
  DISCOUNT: ["Discount", "Discount applied", "Trade discount", "Early payment discount"],
  CREDIT: ["Credit", "Credit applied", "Credit adjustment", "Credit issued"],
  AMOUNT_PAID: ["Amount paid", "Deposit received", "Payment received", "Paid to date"],
  SHIPPING: ["Shipping", "Delivery", "Freight", "Shipping charge"],
  FEE: ["Service fee", "Processing fee", "Surcharge", "Fees"],
  LINE_TOTAL: ["Line total", "Item total", "Extended price", "Line amount"],
  OTHER_AMOUNT: ["Unit price", "Price each", "Hourly rate", "Price per unit"],
  IRRELEVANT: ["Invoice number", "Customer number", "Order number", "Document number"],
}

const labels = Object.keys(PHRASES)
const amountKey = (value) => {
  const [whole, fraction = ""] = value.split(".")
  return `${whole.replace(/^0+(?=\d)/, "")}.${fraction.padEnd(2, "0")}`
}

/** Whole layout families, rather than candidate rows, are assigned to a split. */
export async function syntheticModelDataset(makePdf, { documentsPerFamily = 20 } = {}) {
  if (!Number.isInteger(documentsPerFamily) || documentsPerFamily < 1 || documentsPerFamily > 100)
    throw new Error("Invalid synthetic fixture count")
  const documents = []
  for (let family = 0; family < 12; family++) {
    for (let document = 0; document < documentsPerFamily; document++) {
      const serial = family * documentsPerFamily + document
      const lines = ["SYNTHETIC TRAINING EXAMPLE - NOT PAYABLE", "Fable Example Widgets Ltd"]
      for (let pad = 0; pad < serial % 7; pad++) lines.push("")
      const expected = []
      for (let row = 0; row < 6; row++) {
        const label = labels[(document * 5 + row * 7 + family) % labels.length]
        const phrase = PHRASES[label][(document + row + Math.floor(family / 3)) % 4]
        const minor = 11317 + serial * 997 + row * 137
        const number =
          label === "IRRELEVANT"
            ? String(700000 + minor)
            : `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`
        const value = label === "IRRELEVANT" ? number : `${serial % 3 ? "£" : "GBP "}${number}`
        const mode = family < 6 ? family % 3 : (family + row + document) % 3
        const bold = (serial + row) % 4 === 0
        const fontSize = [10, 11, 12, 14][(serial + row) % 4]
        const left = 35 + (family % 4) * 8
        const right = 315 + (document % 4) * 10
        if (mode === 0) {
          lines.push([
            { text: phrase, x: left, fontSize, bold },
            { text: value, x: right, fontSize, bold },
          ])
        } else if (mode === 1) {
          lines.push([
            { text: value, x: left, fontSize, bold },
            { text: phrase, x: right, fontSize, bold },
          ])
        } else {
          lines.push([{ text: phrase, x: left, fontSize, bold }])
          lines.push([{ text: value, x: family % 2 ? right : left, fontSize, bold }])
        }
        expected.push({ normalizedValue: amountKey(number), label })
      }
      lines.push("End of fictitious training example")
      const evidence = await extractInvoiceEvidence(makePdf(lines))
      if (evidence.issues.length) throw new Error("Synthetic training PDF has extraction issues")
      const annotations = []
      for (const expectedValue of expected) {
        const found = evidence.candidates.filter(
          (candidate) =>
            candidate.type === "money" &&
            amountKey(candidate.normalizedValue) === expectedValue.normalizedValue,
        )
        if (found.length !== 1)
          throw new Error("Synthetic annotated occurrence is missing or ambiguous")
        annotations.push({ candidateId: found[0].id, label: expectedValue.label })
      }
      documents.push({
        id: evidence.documentSha256,
        groupId: `synthetic-layout-${family}`,
        split: family < 8 ? "train" : family < 10 ? "validation" : "test",
        provenance: "synthetic",
        candidates: evidence.candidates,
        contexts: evidence.contexts,
        labels: annotations,
      })
    }
  }
  return { version: 1, documents }
}
