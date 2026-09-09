/**
 * EN 16931 field extraction from the two syntaxes the mandates settled on: UN/CEFACT CII (what
 * ZUGFeRD, Factur-X and XRechnung-CII carry) and OASIS UBL (what PEPPOL BIS Billing carries).
 *
 * Only the handful of fields a wallet needs to act on an invoice is read. Amounts stay decimal
 * strings: they are money, and a float would be a rounding bug waiting to happen.
 */

import { child, findFirst, nodeText, path, pathText, type XmlNode } from "./xml"

export type EInvoiceFormat = "cii" | "ubl"

export interface EInvoiceFields {
  format: EInvoiceFormat
  issuer: string | null
  reference: string | null
  totalAmount: string | null
  currency: string | null
  dueDate: string | null
  issueDate: string | null
  warnings: string[]
}

const UBL_NAMESPACE_MARKER = "oasis:names:specification:ubl"

export function detectEInvoiceFormat(root: XmlNode | null): EInvoiceFormat | null {
  if (!root) return null
  if (root.name === "CrossIndustryInvoice" || root.name === "CrossIndustryDocument") return "cii"
  if (root.name !== "Invoice" && root.name !== "CreditNote") return null
  // A bare <Invoice> from some in-house exporter is not UBL; require the syntax to identify itself.
  const identified =
    root.namespace.includes(UBL_NAMESPACE_MARKER) ||
    Boolean(child(root, "UBLVersionID") ?? child(root, "CustomizationID"))
  return identified ? "ubl" : null
}

export function readEInvoice(root: XmlNode | null): EInvoiceFields | null {
  const format = detectEInvoiceFormat(root)
  if (!format || !root) return null
  const fields = format === "cii" ? readCii(root) : readUbl(root)
  return { ...fields, warnings: [...fields.warnings, ...missingFieldWarnings(fields)] }
}

function readCii(root: XmlNode): EInvoiceFields {
  const warnings: string[] = []
  const header = child(root, "ExchangedDocument") ?? child(root, "HeaderExchangedDocument")
  const transaction =
    child(root, "SupplyChainTradeTransaction") ??
    child(root, "SpecifiedSupplyChainTradeTransaction")
  const agreement =
    child(transaction, "ApplicableHeaderTradeAgreement") ??
    child(transaction, "ApplicableSupplyChainTradeAgreement")
  const settlement =
    child(transaction, "ApplicableHeaderTradeSettlement") ??
    child(transaction, "ApplicableSupplyChainTradeSettlement")

  const seller = child(agreement, "SellerTradeParty")
  const summation =
    child(settlement, "SpecifiedTradeSettlementHeaderMonetarySummation") ??
    child(settlement, "SpecifiedTradeSettlementMonetarySummation")

  // BT-115 is what the buyer still owes; BT-112 is the gross total including anything prepaid.
  const amount = child(summation, "DuePayableAmount") ?? child(summation, "GrandTotalAmount")

  return {
    format: "cii",
    issuer:
      pathText(seller, "Name") ??
      pathText(seller, "SpecifiedLegalOrganization", "TradingBusinessName"),
    reference: pathText(header, "ID"),
    totalAmount: normalizeAmount(nodeText(amount), warnings),
    currency: normalizeCurrency(
      pathText(settlement, "InvoiceCurrencyCode") ?? amount?.attrs.currencyID,
    ),
    dueDate: readCiiDate(child(child(settlement, "SpecifiedTradePaymentTerms"), "DueDateDateTime")),
    issueDate: readCiiDate(child(header, "IssueDateTime")),
    warnings,
  }
}

function readUbl(root: XmlNode): EInvoiceFields {
  const warnings: string[] = []
  const supplier = path(root, "AccountingSupplierParty", "Party")
  const total = child(root, "LegalMonetaryTotal") ?? child(root, "RequestedMonetaryTotal")
  const amount = child(total, "PayableAmount") ?? child(total, "TaxInclusiveAmount")
  const dueDate = pathText(root, "DueDate") ?? nodeText(findFirst(root, "PaymentDueDate"))

  return {
    format: "ubl",
    issuer:
      pathText(supplier, "PartyName", "Name") ??
      pathText(supplier, "PartyLegalEntity", "RegistrationName"),
    reference: pathText(root, "ID"),
    totalAmount: normalizeAmount(nodeText(amount), warnings),
    currency: normalizeCurrency(pathText(root, "DocumentCurrencyCode") ?? amount?.attrs.currencyID),
    dueDate: normalizeIsoDate(dueDate),
    issueDate: normalizeIsoDate(pathText(root, "IssueDate")),
    warnings,
  }
}

/** CII dates are a `DateTimeString` whose `format` attribute is a UN/EDIFACT 2379 code; 102 is CCYYMMDD. */
function readCiiDate(node: XmlNode | undefined): string | null {
  const value =
    nodeText(child(node, "DateTimeString") ?? child(node, "DateString")) ?? nodeText(node)
  if (!value) return null
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(value)
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`
  return normalizeIsoDate(value)
}

function normalizeIsoDate(value: string | null): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value?.trim() ?? "")
  return match ? match[0] : null
}

function normalizeCurrency(value: string | null | undefined): string | null {
  const code = value?.trim().toUpperCase()
  return code && /^[A-Z]{3}$/.test(code) ? code : null
}

function normalizeAmount(value: string | null, warnings: string[]): string | null {
  if (!value) return null
  const compact = value.replace(/\s/g, "")
  if (/^-?\d+(\.\d+)?$/.test(compact)) return compact
  // Off-spec exporters emit a comma decimal separator; accept it rather than lose the amount.
  if (/^-?\d+,\d+$/.test(compact)) return compact.replace(",", ".")
  warnings.push(`amount not numeric: ${value}`)
  return null
}

function missingFieldWarnings(fields: EInvoiceFields): string[] {
  const missing: string[] = []
  if (!fields.reference) missing.push("missing invoice reference")
  if (!fields.totalAmount) missing.push("missing total amount")
  if (!fields.currency) missing.push("missing currency")
  if (!fields.issuer) missing.push("missing issuer")
  if (!fields.dueDate) missing.push("missing due date")
  return missing
}
