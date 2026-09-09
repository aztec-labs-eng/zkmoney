/**
 * What an invoice actually says, taken from its own EN 16931 XML.
 *
 * Where a document carries the XML, the answer is not a matter of opinion: BT-115 is the amount the
 * buyer still owes, BT-5 the currency it is owed in, BT-84 the account it is owed to. This module
 * reads those three and nothing else, and it reads them itself rather than through
 * `src/invoice/einvoice.ts`, because a harness that derived truth from the code under measurement
 * would only prove the code agrees with itself.
 *
 * The distinction the corpus turns on is BT-115 against BT-112. BT-112 is the grand total including
 * anything already paid; BT-115 is what is left. On an invoice with a prepayment they are different
 * numbers, and only one of them is what a payer owes.
 */

import { child, findFirst, nodeText, parseXml, type XmlNode } from "../../../src/invoice/xml"

export interface Truth {
  /** BT-115 DuePayableAmount / PayableAmount, as a decimal string in major units. */
  amount: string | null
  /** BT-112 grand total, for telling a prepayment miss apart from any other kind. */
  grandTotal: string | null
  /** BT-113 already paid, when the document states it. */
  prepaid: string | null
  /** BT-5, ISO 4217. */
  currency: string | null
  /** BT-84, the IBAN, upper case with spaces removed. */
  payee: string | null
  syntax: "cii" | "ubl"
}

const UBL_MARKER = "oasis:names:specification:ubl"

/** The EN 16931 document inside these bytes, or nothing. */
export function readTruth(xml: Uint8Array): Truth | null {
  const root = parseXml(xml)
  if (!root) return null
  if (root.name === "CrossIndustryInvoice" || root.name === "CrossIndustryDocument") return cii(root)
  if (root.name === "Invoice" || root.name === "CreditNote") {
    const identified =
      root.namespace.includes(UBL_MARKER) ||
      Boolean(child(root, "UBLVersionID") ?? child(root, "CustomizationID"))
    return identified ? ubl(root) : null
  }
  return null
}

function cii(root: XmlNode): Truth {
  const summation = findFirst(root, "SpecifiedTradeSettlementHeaderMonetarySummation")
  const fallback = findFirst(root, "SpecifiedTradeSettlementMonetarySummation")
  const totals = summation ?? fallback
  const settlement =
    findFirst(root, "ApplicableHeaderTradeSettlement") ??
    findFirst(root, "ApplicableSupplyChainTradeSettlement")
  const due = child(totals, "DuePayableAmount")

  return {
    amount: amount(nodeText(due)),
    grandTotal: amount(nodeText(child(totals, "GrandTotalAmount"))),
    prepaid: amount(nodeText(child(totals, "TotalPrepaidAmount"))),
    currency:
      currency(nodeText(findFirst(settlement ?? root, "InvoiceCurrencyCode"))) ??
      currency(due?.attrs.currencyID),
    payee: iban(
      findFirst(root, "PayeePartyCreditorFinancialAccount") ??
        findFirst(root, "SpecifiedTradeSettlementPaymentMeans"),
    ),
    syntax: "cii",
  }
}

function ubl(root: XmlNode): Truth {
  const totals = child(root, "LegalMonetaryTotal") ?? child(root, "RequestedMonetaryTotal")
  const due = child(totals, "PayableAmount")
  return {
    amount: amount(nodeText(due)),
    grandTotal: amount(nodeText(child(totals, "TaxInclusiveAmount"))),
    prepaid: amount(nodeText(child(totals, "PrepaidAmount"))),
    currency:
      currency(nodeText(child(root, "DocumentCurrencyCode"))) ?? currency(due?.attrs.currencyID),
    payee: iban(findFirst(root, "PayeeFinancialAccount")),
    syntax: "ubl",
  }
}

/**
 * The account identifier under a payment-means node.
 *
 * CII writes it as `IBANID`, UBL as a plain `ID` under `PayeeFinancialAccount`. Both are taken only
 * when the value looks like an IBAN, so a BIC or a domestic account number is reported as no IBAN
 * rather than as a wrong one.
 */
function iban(node: XmlNode | undefined): string | null {
  if (!node) return null
  const direct =
    nodeText(findFirst(node, "IBANID")) ??
    nodeText(findFirst(node, "IBAN")) ??
    nodeText(child(node, "ID"))
  const compact = direct?.replace(/\s+/g, "").toUpperCase()
  return compact && /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(compact) ? compact : null
}

function currency(value: string | null | undefined): string | null {
  const code = value?.trim().toUpperCase()
  return code && /^[A-Z]{3}$/.test(code) ? code : null
}

/** Money as written, normalised to a `.` separator. Never a float: these are exact decimal strings. */
function amount(value: string | null): string | null {
  if (!value) return null
  const compact = value.replace(/\s/g, "")
  if (/^-?\d+(\.\d+)?$/.test(compact)) return normalise(compact)
  if (/^-?\d+,\d+$/.test(compact)) return normalise(compact.replace(",", "."))
  return null
}

/** Two decimal places, so `18310.6` and `18310.60` compare equal. */
function normalise(decimalString: string): string {
  const negative = decimalString.startsWith("-")
  const bare = negative ? decimalString.slice(1) : decimalString
  const [whole = "0", fraction = ""] = bare.split(".")
  const cents = `${fraction}00`.slice(0, 2)
  return `${negative ? "-" : ""}${whole || "0"}.${cents}`
}

/** True when the document states a prepayment that makes BT-115 and BT-112 different numbers. */
export function hasPrepayment(truth: Truth): boolean {
  if (!truth.amount || !truth.grandTotal) return false
  return truth.amount !== truth.grandTotal
}
